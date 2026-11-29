import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

export const randomToken = () => crypto.randomBytes(32).toString('base64url');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
export const digest = hash;
export function createAuth({directory,secret,origin,clientId,clientSecret,fetchImpl=fetch,clock=Date.now}) {
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const filename=path.join(directory,'accounts.sqlite'),db=new DatabaseSync(filename);
  fs.chmodSync(filename,0o600);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user TEXT, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS oauth (state TEXT PRIMARY KEY, session TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, profile TEXT NOT NULL, tokens TEXT NOT NULL, folder TEXT);
    CREATE TABLE IF NOT EXISTS usage (id TEXT NOT NULL, bucket INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(id,bucket));`);
  const encryptionKey=crypto.createHash('sha256').update(secret).digest();
  function encrypt(value) {const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',encryptionKey,iv);return Buffer.concat([iv,cipher.update(JSON.stringify(value)),cipher.final(),cipher.getAuthTag()]).toString('base64');}
  function decrypt(value) {const b=Buffer.from(value,'base64'),decipher=crypto.createDecipheriv('aes-256-gcm',encryptionKey,b.subarray(0,12));decipher.setAuthTag(b.subarray(-16));return JSON.parse(Buffer.concat([decipher.update(b.subarray(12,-16)),decipher.final()]));}
  const secure=origin.startsWith('https:'),cookieName=secure?'__Host-qm_session':'qm_session';
  function cookie(res,value,maxAge=7*86400) {res.setHeader('Set-Cookie',`${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure?'; Secure':''}`);}
  function newSession(res,user=null) {
    const token=randomToken(),session={id:hash(token),user,csrf:randomToken(),expires:clock()+7*86400000};
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(session.id,user,session.csrf,session.expires);cookie(res,token);return session;
  }
  function session(req,res,create=true) {
    const cookies=String(req.headers.cookie||'').split(';').map(c=>c.trim().split('='));
    const token=cookies.find(([k])=>k===cookieName)?.[1];
    let s=token&&db.prepare('SELECT * FROM sessions WHERE id=? AND expires>?').get(hash(token),clock());
    if(!s&&create)s=newSession(res);
    return s||null;
  }
  const account = id => {
    const row=db.prepare('SELECT * FROM accounts WHERE id=?').get(id);if(!row)return null;
    let tokens;try{tokens=decrypt(row.tokens);}catch{tokens={};}
    // A rotated/lost secret requires a fresh Google grant; it must not make
    // reconnection itself impossible by failing while reading the old account.
    return {...row,profile:JSON.parse(row.profile),tokens};
  };
  function saveAccount(a) {db.prepare('INSERT INTO accounts VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET profile=excluded.profile,tokens=excluded.tokens,folder=excluded.folder').run(a.id,JSON.stringify(a.profile),encrypt(a.tokens),a.folder||null);}
  async function google(url,options) {
    const r=await fetchImpl(url,{...options,redirect:'error',signal:AbortSignal.timeout(30000)});
    const data=await r.json().catch(()=>null);
    if(!r.ok||!data)throw Object.assign(new Error('Google could not complete the request. Reconnect your Google account if this continues.'),{status:r.status===400||r.status===401?401:502});
    return data;
  }
  const redirectUri=origin+'/auth/google/callback';
  async function start(s) {
    if(!clientId||!clientSecret)throw Object.assign(new Error('Google sign-in has not been configured by the app owner yet.'),{status:503});
    const state=randomToken(),verifier=randomToken();
    db.prepare('DELETE FROM oauth WHERE expires<?').run(clock());
    db.prepare('INSERT INTO oauth VALUES(?,?,?,?)').run(hash(state),s.id,encrypt(verifier),clock()+600000);
    const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search=new URLSearchParams({client_id:clientId,redirect_uri:redirectUri,response_type:'code',
      scope:'openid email profile https://www.googleapis.com/auth/drive.file',access_type:'offline',prompt:'consent',
      state,code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
    return url.toString();
  }
  async function callback(req,res,url) {
    const s=session(req,res,false),state=url.searchParams.get('state');
    const flow=state&&db.prepare('SELECT * FROM oauth WHERE state=?').get(hash(state));
    if(!flow||!s||flow.session!==s.id||flow.expires<clock())throw Object.assign(new Error('Sign-in expired. Please start again.'),{status:400});
    db.prepare('DELETE FROM oauth WHERE state=?').run(hash(state));
    if(url.searchParams.has('error'))throw Object.assign(new Error('Google sign-in was canceled or Drive permission was not granted.'),{status:400});
    const code=url.searchParams.get('code');if(!code||code.length>4096)throw Object.assign(new Error('Invalid sign-in response.'),{status:400});
    const tokens=await google('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({code,client_id:clientId,client_secret:clientSecret,redirect_uri:redirectUri,grant_type:'authorization_code',code_verifier:decrypt(flow.verifier)})});
    if(!tokens.access_token||!String(tokens.scope||'').split(' ').includes('https://www.googleapis.com/auth/drive.file'))throw Object.assign(new Error('Allow Quiet Margin to save its files to Drive, then try again.'),{status:400});
    // Fetch identity from Google's authenticated userinfo endpoint. No unverified
    // JWT claims or browser-supplied email addresses establish account identity.
    const p=await google('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+tokens.access_token}});
    if(typeof p.sub!=='string'||!/^\d{1,255}$/.test(p.sub)||!p.email_verified)throw new Error('Google could not verify this account.');
    const previous=account(p.sub);
    if(!tokens.refresh_token&&!previous?.tokens.refresh_token)throw new Error('Google did not provide offline access. Reconnect and grant access.');
    saveAccount({id:p.sub,profile:{name:String(p.name||p.email).slice(0,200),email:String(p.email).slice(0,320)},folder:previous?.folder,
      tokens:{refresh_token:tokens.refresh_token||previous.tokens.refresh_token,access_token:tokens.access_token,expires:clock()+Number(tokens.expires_in||3600)*1000}});
    // Rotate the login session to prevent session fixation.
    db.prepare('DELETE FROM sessions WHERE id=?').run(s.id);newSession(res,p.sub);
  }
  const refreshing=new Map();
  async function accessToken(id,force=false) {
    if(refreshing.has(id))return refreshing.get(id);
    const a=account(id);if(!a)throw Object.assign(new Error('Reconnect your Google account.'),{status:401});
    if(!a.tokens.refresh_token)throw Object.assign(new Error('Reconnect your Google account.'),{status:401});
    if(!force&&a.tokens.expires>clock()+60000)return a.tokens.access_token;
    const task=(async()=>{const t=await google('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({grant_type:'refresh_token',refresh_token:a.tokens.refresh_token,client_id:clientId,client_secret:clientSecret})});
      if(!t.access_token)throw new Error('Reconnect your Google account.');
      // Re-read so a concurrent folder update is not overwritten by refresh.
      const latest=account(id);latest.tokens={...latest.tokens,access_token:t.access_token,refresh_token:t.refresh_token||latest.tokens.refresh_token,expires:clock()+Number(t.expires_in||3600)*1000};saveAccount(latest);return t.access_token;})();
    refreshing.set(id,task);try{return await task;}finally{refreshing.delete(id);}
  }
  function logout(s,res) {if(s)db.prepare('DELETE FROM sessions WHERE id=?').run(s.id);cookie(res,'',0);}
  function consume(id,limit=20) {
    const bucket=Math.floor(clock()/3600000);
    db.prepare('DELETE FROM usage WHERE bucket<?').run(bucket-24);
    const count=db.prepare('SELECT count FROM usage WHERE id=? AND bucket=?').get(id,bucket)?.count||0;
    if(count>=limit)throw Object.assign(new Error('Your hourly AI allowance has been reached. Try again later.'),{status:429});
    db.prepare('INSERT INTO usage VALUES(?,?,1) ON CONFLICT(id,bucket) DO UPDATE SET count=count+1').run(id,bucket);
  }
  const cleanup=setInterval(()=>{db.prepare('DELETE FROM sessions WHERE expires<?').run(clock());db.prepare('DELETE FROM oauth WHERE expires<?').run(clock());},3600000);cleanup.unref();
  return {session,start,callback,account,saveAccount,accessToken,logout,consume,close(){clearInterval(cleanup);db.close();}};
}
