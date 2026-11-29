import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createDrive} from '../server/drive.mjs';
const filename='11111111-1111-4111-8111-111111111111.pdf';

async function setup(t,{uploadStatus=308,listRedirect=false}={}){
  let received=0,parts=0,followed=0;
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://test');
    if(url.pathname==='/do-not-follow'){followed++;req.resume();res.end('not allowed');return;}
    const reply=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));};
    if(url.pathname==='/drive/v3/files'){
      if(listRedirect){res.writeHead(302,{Location:'/do-not-follow'});res.end();return;}
      reply({files:[]});return;
    }
    if(url.searchParams.get('uploadType')==='resumable'){
      req.resume();res.writeHead(200,{Location:'https://www.googleapis.com/upload/drive/v3/files?upload_id=synthetic'});res.end();return;
    }
    if(req.method==='PUT'){
      let size=0;for await(const chunk of req)size+=chunk.length;
      const [,start,end,total]=req.headers['content-range'].match(/bytes (\d+)-(\d+)\/(\d+)/).map(Number);
      assert.equal(start,received);assert.equal(size,end-start+1);received+=size;parts++;
      if(uploadStatus!==308){res.writeHead(uploadStatus,{Location:'/do-not-follow'});res.end();return;}
      if(received<total){res.writeHead(308,{Range:'bytes=0-'+(received-1)});res.end();return;}
      reply({id:'uploaded'});return;
    }
    res.writeHead(404);res.end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
  const auth={accessToken:async()=>'synthetic-token',account:()=>({folder:'folder'}),saveAccount:()=>{}};
  const base='http://127.0.0.1:'+server.address().port;
  // Preserve Node's real Fetch redirect semantics; only route the request to
  // this local fixture instead of Google. A Response mock missed this bug.
  const drive=createDrive(auth,{fetchImpl:(url,options)=>{const parsed=new URL(url);return fetch(base+parsed.pathname+parsed.search,options);}});
  return {drive,counts:()=>({received,parts,followed})};
}
test('native Fetch accepts Drive 308 Resume Incomplete and completes all upload chunks',async t=>{
  const x=await setup(t),bytes=Buffer.alloc(17*1024*1024,65);bytes.write('%PDF-');
  assert.deepEqual(await x.drive.putFile('account',filename,bytes,'application/pdf'),{ok:true});
  assert.deepEqual(x.counts(),{received:bytes.length,parts:3,followed:0});
});
test('upload requests reject other redirects without following them or forwarding credentials',async t=>{
  const x=await setup(t,{uploadStatus:307}),bytes=Buffer.alloc(9*1024*1024);bytes.write('%PDF-');
  await assert.rejects(x.drive.putFile('account',filename,bytes,'application/pdf'),error=>error.status===502);
  assert.equal(x.counts().followed,0);
});
test('ordinary Drive requests continue to reject redirects',async t=>{
  const x=await setup(t,{listRedirect:true});
  await assert.rejects(x.drive.read('account'),error=>error instanceof TypeError&&error.cause?.message==='unexpected redirect');
  assert.equal(x.counts().followed,0);
});
