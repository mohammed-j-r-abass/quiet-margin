import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createAuth} from '../server/auth.mjs';
const response=value=>new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'}});
function setup(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'qm-auth-')),origin='https://reader.example',secret='synthetic-secret-for-test-only-0123456789';let time=1000000,refreshes=0;
  const config={directory,secret,origin,clientId:'test-client',clientSecret:'test-client-secret',clock:()=>time,fetchImpl:async(url,options)=>{
    if(url.endsWith('/token')){
      const body=new URLSearchParams(options.body);
      if(body.get('grant_type')==='refresh_token'){refreshes++;await new Promise(r=>setTimeout(r,5));return response({access_token:'refreshed-secret-token',expires_in:3600});}
      assert.equal(body.get('grant_type'),'authorization_code');assert.equal(body.get('code_verifier').length,43);return response({access_token:'synthetic-access-token',refresh_token:'synthetic-refresh-token',expires_in:3600,scope:'openid email profile https://www.googleapis.com/auth/drive.file'});
    }
    assert.equal(url,'https://openidconnect.googleapis.com/v1/userinfo');assert.equal(options.headers.Authorization,'Bearer synthetic-access-token');return response({sub:'12345678',email_verified:true,email:'reader@example.test',name:'Reader'});
  }};
  const auth=createAuth(config);t.after(()=>{auth.close();fs.rmSync(directory,{recursive:true,force:true});});
  const res={headers:{},setHeader(k,v){this.headers[k]=v;}};
  const session=auth.session({headers:{}},res),cookie=res.headers['Set-Cookie'].split(';')[0],req={headers:{cookie}};
  return {auth,req,res,session,directory,advance:ms=>time+=ms,refreshes:()=>refreshes};
}
test('Google sign-in uses state, PKCE, restricted scope, secure cookies, and rotates sessions',async t=>{
  const x=setup(t),url=new URL(await x.auth.start(x.session));assert.equal(url.searchParams.get('code_challenge_method'),'S256');assert.ok(url.searchParams.get('scope').includes('drive.file'));assert.ok(!url.searchParams.get('scope').endsWith('/auth/drive'));assert.match(x.res.headers['Set-Cookie'],/HttpOnly; SameSite=Lax/);assert.match(x.res.headers['Set-Cookie'],/Secure/);
  const callback=new URL('https://reader.example/auth/google/callback');callback.search=new URLSearchParams({state:url.searchParams.get('state'),code:'test-code'});
  await x.auth.callback(x.req,x.res,callback);const cookie=x.res.headers['Set-Cookie'].split(';')[0];assert.notEqual(cookie,x.req.headers.cookie);
  const signed=x.auth.session({headers:{cookie}},x.res,false);assert.equal(signed.user,'12345678');assert.equal(x.auth.session(x.req,x.res,false),null);
  assert.equal(x.auth.account(signed.user).profile.email,'reader@example.test');
  await assert.rejects(x.auth.callback({headers:{cookie}},x.res,callback),/expired/);
  const disk=Buffer.concat(fs.readdirSync(x.directory).map(f=>fs.readFileSync(path.join(x.directory,f)))).toString();assert.ok(!disk.includes('synthetic-refresh-token'));assert.ok(!disk.includes('synthetic-access-token'));
});
test('OAuth states are bound to their initiating session and expire',async t=>{
  const x=setup(t),url=new URL(await x.auth.start(x.session)),callback=new URL('https://reader.example/auth/google/callback?state='+url.searchParams.get('state')+'&code=test');
  await assert.rejects(x.auth.callback({headers:{}},x.res,callback),/expired/);x.advance(601000);await assert.rejects(x.auth.callback(x.req,x.res,callback),/expired/);
});
test('refresh tokens are reused and concurrent refreshes are coalesced',async t=>{
  const x=setup(t);x.auth.saveAccount({id:'123',profile:{email:'x@example.test'},tokens:{refresh_token:'synthetic-refresh-token',access_token:'old',expires:0}});
  assert.deepEqual(await Promise.all([x.auth.accessToken('123'),x.auth.accessToken('123')]),['refreshed-secret-token','refreshed-secret-token']);assert.equal(x.refreshes(),1);assert.equal(x.auth.account('123').tokens.refresh_token,'synthetic-refresh-token');
});
test('AI quotas persist and are isolated per account; sign-out invalidates the session',t=>{
  const x=setup(t);x.auth.consume('one',2);x.auth.consume('one',2);assert.throws(()=>x.auth.consume('one',2),/allowance/);x.auth.consume('two',2);x.advance(3600000);x.auth.consume('one',2);
  x.auth.logout(x.session,x.res);assert.equal(x.auth.session(x.req,x.res,false),null);assert.match(x.res.headers['Set-Cookie'],/Max-Age=0/);
});
