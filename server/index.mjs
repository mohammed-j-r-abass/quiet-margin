import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createAuth,randomToken} from './auth.mjs';
import {createDrive,fileNamePattern} from './drive.mjs';
import {request as providerRequest} from './provider.mjs';
import {normalizeEndpoint} from './provider-config.mjs';
import {chatLibrary} from '../shared/retrieval.mjs';

try{process.loadEnvFile();}catch(e){if(e.code!=='ENOENT')throw e;}
const root=fileURLToPath(new URL('../',import.meta.url));
export function configuration(env=process.env) {
  const port=Number(env.PORT||4317),origin=env.APP_ORIGIN||`http://localhost:${port}`,url=new URL(origin);
  if(url.origin!==origin||!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('APP_ORIGIN must be an origin such as https://quietmargin.example.com, without a trailing slash.');
  if(env.NODE_ENV==='production'&&url.protocol!=='https:')throw new Error('Production requires an HTTPS APP_ORIGIN.');
  const directory=path.resolve(env.DATA_DIR||path.join(root,'data'));fs.mkdirSync(directory,{recursive:true,mode:0o700});
  let secret=env.SESSION_SECRET;
  if(!secret){if(env.NODE_ENV==='production')throw new Error('Set SESSION_SECRET to a permanent random secret of at least 32 characters.');const f=path.join(directory,'development-secret');if(!fs.existsSync(f))fs.writeFileSync(f,randomToken(),{mode:0o600});secret=fs.readFileSync(f,'utf8');}
  if(secret.length<32)throw new Error('SESSION_SECRET must contain at least 32 characters.');
  const connection={endpoint:env.AI_BASE_URL?normalizeEndpoint(env.AI_BASE_URL):'',apiKey:env.AI_API_KEY||'',chatModel:env.AI_CHAT_MODEL||'',embeddingModel:env.AI_EMBEDDING_MODEL||''};
  const transcription={endpoint:env.TRANSCRIPTION_BASE_URL?normalizeEndpoint(env.TRANSCRIPTION_BASE_URL):connection.endpoint,apiKey:env.TRANSCRIPTION_API_KEY||connection.apiKey,model:env.TRANSCRIPTION_MODEL||''};
  const positive=(value,fallback,max)=>Math.min(max,Math.max(1,Number.parseInt(value,10)||fallback));
  return {port,host:env.HOST||'127.0.0.1',origin,directory,secret,clientId:env.GOOGLE_CLIENT_ID||'',clientSecret:env.GOOGLE_CLIENT_SECRET||'',connection,transcription,
    aiHourlyLimit:positive(env.AI_REQUESTS_PER_USER_HOUR,20,1000),aiItems:positive(env.AI_MAX_EVIDENCE_ITEMS,80,400),aiChars:positive(env.AI_MAX_SOURCE_CHARACTERS,200000,1000000),
    aiConcurrency:positive(env.AI_GLOBAL_CONCURRENCY,2,20),allowedEmails:(env.ALLOWED_EMAILS||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean)};
}
export function httpError(status,message){return Object.assign(new Error(message),{status});}
export async function readBody(req,limit) {
  if(Number(req.headers['content-length']||0)>limit)throw httpError(413,'This request is too large.');
  const chunks=[];let total=0;
  for await(const chunk of req){total+=chunk.length;if(total>limit)throw httpError(413,'This request is too large.');chunks.push(chunk);}
  return Buffer.concat(chunks);
}
export function checkMutation(req,session,origin) {
  if(req.headers.origin!==origin||!session||req.headers['x-csrf-token']!==session.csrf)throw httpError(403,'Refresh the app before trying again.');
}
const json=(res,value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2','.wasm':'application/wasm','.txt':'text/plain','.bcmap':'application/octet-stream','.ttf':'font/ttf','.pfb':'application/octet-stream'};

export function createApp(config,{auth=createAuth(config),drive=createDrive(auth)}={}) {
  const activeAI=new Set();let aiInFlight=0;
  const aiEnabled=!!(config.connection.endpoint&&config.connection.apiKey&&config.connection.chatModel);
  const transcriptionEnabled=!!(config.transcription.endpoint&&config.transcription.apiKey&&config.transcription.model);
  const publicConfig={aiEnabled,transcriptionEnabled};
  async function handle(req,res) {
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');res.setHeader('Cache-Control','no-store');
    res.setHeader('Permissions-Policy','microphone=(self), camera=(), geolocation=()');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
    const url=new URL(req.url,config.origin),route=url.pathname;
    if(req.headers.host!==new URL(config.origin).host)throw httpError(403,'Unexpected host. Open the configured app address.');
    if(route==='/auth/google/callback'){
      try{await auth.callback(req,res,url);res.writeHead(303,{Location:'/'});res.end();}
      catch(e){res.writeHead(303,{Location:'/?auth_error='+encodeURIComponent(e.status===400?e.message:'Google sign-in failed. Check the Google setup and try again.')});res.end();}
      return;
    }
    if(route==='/api/session') {
      if(req.method!=='GET')throw httpError(405,'Method not allowed.');
      const s=auth.session(req,res),a=s.user?auth.account(s.user):null;
      return json(res,{user:a?{id:a.id,...a.profile}:null,csrf:s.csrf,googleEnabled:!!(config.clientId&&config.clientSecret),...publicConfig});
    }
    if(route.startsWith('/api/')) {
      const s=auth.session(req,res,false);
      if(!['GET','HEAD'].includes(req.method))checkMutation(req,s,config.origin);
      if(route==='/api/auth/google'&&req.method==='POST')return json(res,{url:await auth.start(s)});
      if(route==='/api/auth/logout'&&req.method==='POST'){auth.logout(s,res);return json(res,{ok:true});}
      if(!s?.user)throw httpError(401,'Sign in with Google to use Drive sync and AI.');
      if(req.headers['x-account-id']!==s.user)throw httpError(409,'The signed-in account changed. Reload before continuing.');
      const a=auth.account(s.user);if(!a)throw httpError(401,'Reconnect your Google account.');
      if(config.allowedEmails.length&&!config.allowedEmails.includes(a.profile.email.toLowerCase()))throw httpError(403,'This account is not on the app owner’s access list.');
      const bodyJSON=async(limit=42*1024*1024)=>{try{return JSON.parse((await readBody(req,limit)).toString());}catch(e){if(e.status)throw e;throw httpError(400,'Invalid JSON request.');}};
      if(route==='/api/drive/library'&&req.method==='GET')return json(res,await drive.read(s.user));
      if(route==='/api/drive/library'&&req.method==='POST'){const b=await bodyJSON();return json(res,await drive.commit(s.user,b.base,b.local));}
      if(route.startsWith('/api/drive/files/')) {
        const name=decodeURIComponent(route.slice('/api/drive/files/'.length));if(!fileNamePattern.test(name))throw httpError(400,'Invalid file name.');
        if(req.method==='PUT'){
          const pdf=name.endsWith('.pdf'),bytes=await readBody(req,(pdf?100:25)*1024*1024);
          if(!bytes.length||(pdf&&bytes.subarray(0,5).toString()!=='%PDF-'))throw httpError(400,'Invalid file.');
          return json(res,await drive.putFile(s.user,name,bytes,pdf?'application/pdf':'application/octet-stream'));
        }
        if(req.method==='GET'){
          const response=await drive.getFile(s.user,name);res.writeHead(200,{'Content-Type':response.headers.get('content-type')||'application/octet-stream'});
          for await(const chunk of response.body){if(res.destroyed)break;if(!res.write(chunk))await new Promise(resolve=>res.once('drain',resolve));}res.end();return;
        }
      }
      if((route==='/api/chat'||route==='/api/transcribe')&&req.method==='POST') {
        if(activeAI.has(s.user)||aiInFlight>=config.aiConcurrency)throw httpError(429,'AI is busy. Please try again shortly.');
        if(route==='/api/chat'&&!aiEnabled||route==='/api/transcribe'&&!transcriptionEnabled)throw httpError(503,'This AI feature has not been configured by the app owner yet.');
        auth.consume(s.user,config.aiHourlyLimit);activeAI.add(s.user);aiInFlight++;
        try{
          if(route==='/api/chat'){
            const b=await bodyJSON(4*1024*1024),snapshot=b.snapshot,input=b.input;
            if(!snapshot||!Array.isArray(snapshot.documents)||!Array.isArray(snapshot.annotations)||!Array.isArray(snapshot.pages)||input?.providerConsent!==true)throw httpError(400,'Allow AI to process selected library material first.');
            if(typeof input.query!=='string'||input.query.length>2000||!input.query.trim())throw httpError(400,'Enter a question up to 2,000 characters.');
            if(snapshot.annotations.length+snapshot.pages.reduce((n,p)=>n+Math.ceil(String(p.text||'').length/1400),0)>config.aiItems||JSON.stringify(snapshot).length>config.aiChars)throw httpError(413,'Select fewer documents or turn off full-text search. This search exceeds the service’s AI limit.');
            return json(res,await chatLibrary(snapshot,input,config.connection,providerRequest));
          }
          const type=String(req.headers['content-type']||'').split(';')[0];
          if(!['audio/webm','video/webm','audio/ogg','audio/mp4','audio/wav','audio/mpeg','audio/x-wav'].includes(type))throw httpError(400,'Unsupported recording format.');
          const bytes=await readBody(req,25*1024*1024);if(!bytes.length)throw httpError(400,'The recording is empty.');
          const t=config.transcription,form=new FormData();form.append('file',new Blob([bytes],{type}),'thought.'+({'audio/mp4':'mp4','audio/ogg':'ogg','audio/wav':'wav','audio/x-wav':'wav','audio/mpeg':'mp3'}[type]||'webm'));form.append('model',t.model);form.append('response_format','json');
          const result=await providerRequest(t.endpoint,t.apiKey,'/audio/transcriptions',form);
          if(typeof result.text!=='string'||result.text.length>100000)throw httpError(502,'The transcription service returned an invalid result.');
          return json(res,{text:result.text});
        }finally{activeAI.delete(s.user);aiInFlight--;}
      }
      throw httpError(404,'This API route does not exist.');
    }
    if(!['GET','HEAD'].includes(req.method))throw httpError(405,'Method not allowed.');
    let pathname;try{pathname=decodeURIComponent(route);}catch{throw httpError(400,'Invalid path.');}
    const dist=path.join(root,'dist'),filename=path.resolve(dist,'.'+pathname+(pathname.endsWith('/')?'index.html':''));
    if(!filename.startsWith(dist+path.sep))throw httpError(403,'Invalid path.');
    if(!fs.existsSync(filename)||!fs.statSync(filename).isFile()){
      if(pathname==='/')return json(res,{error:'Build the reader first: npm install, then npm run build.'},503);
      throw httpError(404,'File not found.');
    }
    res.writeHead(200,{'Content-Type':mime[path.extname(filename)]||'application/octet-stream'});
    if(req.method==='HEAD')res.end();else fs.createReadStream(filename).pipe(res);
  }
  const server=http.createServer((req,res)=>handle(req,res).catch(e=>{
    if(res.headersSent){res.destroy();return;}
    const status=e.status|| (e.code==='SQLITE_BUSY'?503:e.providerStatus?502:500);
    const message=e.providerStatus?'The AI service is unavailable. Try later or contact the app owner.':e.status?e.message:'The request could not be completed. Your local library is safe.';
    if(status>=500)console.error('Request failed:',e.name,e.providerStatus,e.status||e.code||'internal');
    json(res,{error:message},status);
  }));
  server.requestTimeout=180000;server.headersTimeout=15000;
  return {server,close:()=>new Promise(resolve=>server.close(()=>{auth.close();resolve();}))};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const c=configuration(),{server}=createApp(c);server.listen(c.port,c.host,()=>console.log('Quiet Margin is available at '+c.origin));
}
