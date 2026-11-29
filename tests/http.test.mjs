import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import http from 'node:http';
import {createApp,checkMutation,readBody} from '../server/index.mjs';
import {chatLibrary} from '../shared/retrieval.mjs';
import {Readable} from 'node:stream';
import {copy,noteId} from './fixtures/library.mjs';

async function serve(t){
  let consumed=0;
  const ai=http.createServer(async(req,res)=>{
    assert.equal(req.headers.authorization,'Bearer synthetic-owner-key');
    const b=JSON.parse((await readBody(req,1000000)).toString());assert.equal(b.model,'owner-model');
    const answer=b.messages[0].content.startsWith('Select saved')?{matches:[{id:noteId,score:.9}]}:{statements:[{text:'You questioned the sample size.',source_ids:[noteId]},{text:'Invented',source_ids:['fabricated']}]};
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}));
  });ai.listen(0,'127.0.0.1');await once(ai,'listening');
  const config={origin:'http://127.0.0.1',connection:{endpoint:`http://127.0.0.1:${ai.address().port}`,apiKey:'synthetic-owner-key',chatModel:'owner-model'},transcription:{},clientId:'client',clientSecret:'secret',allowedEmails:[],aiHourlyLimit:2,aiItems:10,aiChars:10000,aiConcurrency:2};
  const auth={session(req,res,create){return req.headers.cookie==='valid' || create?{user:req.headers.cookie==='valid'?'123':null,csrf:'token'}:null;},account(id){return {id,profile:{name:'Reader',email:'reader@example.test'}};},consume(){if(++consumed>2)throw Object.assign(new Error('AI allowance reached'),{status:429});},close(){},start(){return 'https://accounts.google.com/test';},logout(){}};
  const app=createApp(config,{auth,drive:{read:async()=>({manifest:copy(),files:[]})}});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');config.origin=`http://127.0.0.1:${app.server.address().port}`;
  t.after(async()=>{await app.close();await new Promise(r=>ai.close(r));});
  const headers={Cookie:'valid',Origin:config.origin,'X-CSRF-Token':'token','X-Account-ID':'123','Content-Type':'application/json'};
  return {url:config.origin,headers,config};
}
test('mutating requests need both a same-origin request and the correct session CSRF token',()=>{
  const s={csrf:'secret'};assert.throws(()=>checkMutation({headers:{origin:'https://evil.test','x-csrf-token':'secret'}},s,'https://reader.test'),/Refresh/);
  assert.throws(()=>checkMutation({headers:{origin:'https://reader.test'}},s,'https://reader.test'),/Refresh/);
  checkMutation({headers:{origin:'https://reader.test','x-csrf-token':'secret'}},s,'https://reader.test');
});
test('unauthenticated and mismatched-account requests cannot read a Google library',async t=>{
  const x=await serve(t);let r=await fetch(x.url+'/api/drive/library');assert.equal(r.status,401);
  r=await fetch(x.url+'/api/drive/library',{headers:{...x.headers,'X-Account-ID':'another'}});assert.equal(r.status,409);
  r=await fetch(x.url+'/api/drive/library',{headers:x.headers});assert.equal(r.status,200);assert.equal((await r.json()).manifest.annotations[0].pageLabel,'101');
});
test('session metadata exposes readiness flags and CSRF but never owner keys, models, or tokens',async t=>{
  const x=await serve(t),r=await fetch(x.url+'/api/session',{headers:{Cookie:'valid'}}),text=await r.text();assert.equal(r.status,200);assert.ok(!text.includes('synthetic-owner-key'));assert.ok(!text.includes('owner-model'));assert.ok(!text.includes('clientSecret'));assert.equal(JSON.parse(text).aiEnabled,true);
});
test('shared AI uses only owner settings, enforces consent and quota, and rejects unsupported evidence IDs',async t=>{
  const x=await serve(t),snapshot=copy();snapshot.pages=[];
  const body={snapshot,input:{query:'sample size',providerConsent:true},endpoint:'https://evil.test',apiKey:'visitor-key',chatModel:'visitor-model'};
  let r=await fetch(x.url+'/api/chat',{method:'POST',headers:{...x.headers,Origin:'https://evil.test'},body:JSON.stringify(body)});assert.equal(r.status,403);
  r=await fetch(x.url+'/api/chat',{method:'POST',headers:x.headers,body:JSON.stringify({...body,input:{query:'sample size'}})});assert.equal(r.status,400);
  r=await fetch(x.url+'/api/chat',{method:'POST',headers:x.headers,body:JSON.stringify(body)});assert.equal(r.status,200);const answer=await r.json();assert.equal(answer.statements.length,1);assert.equal(answer.evidence[0].page,1);assert.equal(answer.evidence[0].label,'101');assert.ok(!JSON.stringify(answer).includes('synthetic-owner-key'));
  r=await fetch(x.url+'/api/chat',{method:'POST',headers:x.headers,body:JSON.stringify(body)});assert.equal(r.status,429);
});
test('oversized bodies fail before processing and keyword retrieval needs no AI connection',async()=>{
  const body=Readable.from([Buffer.alloc(10)]);body.headers={};await assert.rejects(readBody(body,5),e=>e.status===413);
  const answer=await chatLibrary(copy(),{query:'sample size'},{});assert.equal(answer.mode,'keyword');assert.equal(answer.evidence[0].id,noteId);
});
