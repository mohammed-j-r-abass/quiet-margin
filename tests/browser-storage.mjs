// Optional real-browser integration suite. Install Playwright separately, or set
// PLAYWRIGHT_MODULE to its index.mjs. No Google credentials are required.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {emptyLibrary,mergeLibraries} from '../shared/sync.mjs';
import {copy,docId,noteId} from './fixtures/library.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=fileURLToPath(new URL('../',import.meta.url)),heads=new Map(),cloudFiles=new Map();let user='123';
const json=(res,b,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(b));};
const server=http.createServer(async(req,res)=>{
  try{
    const route=new URL(req.url,'http://test').pathname;
    if(route==='/api/session')return json(res,{user:{id:user,name:'Reader',email:user+'@example.test'},csrf:'test',googleEnabled:true,aiEnabled:false});
    if(route.startsWith('/api/')){
      if(req.headers['x-account-id']!==user)return json(res,{error:'Wrong account'},409);
      if(!heads.has(user))heads.set(user,emptyLibrary());if(!cloudFiles.has(user))cloudFiles.set(user,new Map());
      const files=cloudFiles.get(user),fileRows=()=>[...files].map(([name,blob])=>({name,size:blob.length}));
      if(route==='/api/drive/library'&&req.method==='GET')return json(res,{manifest:heads.get(user),files:fileRows()});
      const chunks=[];for await(const c of req)chunks.push(c);const bytes=Buffer.concat(chunks);
      if(route==='/api/drive/library'){
        const {base,local}=JSON.parse(bytes),merged=await mergeLibraries(base,local,heads.get(user));heads.set(user,merged);return json(res,{manifest:merged,files:fileRows(),syncedAt:new Date().toISOString()});
      }
      if(route.startsWith('/api/drive/files/')){
        const name=decodeURIComponent(route.split('/').at(-1));if(req.method==='PUT'){files.set(name,bytes);return json(res,{ok:true});}
        if(!files.has(name))return json(res,{error:'Missing cloud file'},404);res.end(files.get(name));return;
      }
    }
    if(route==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Quiet Margin storage test</title>');return;}
    const filename=path.resolve(root,'.'+decodeURIComponent(route));if(!filename.startsWith(root)||!fs.existsSync(filename)){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type','text/javascript');res.end(fs.readFileSync(filename));
  }catch(e){json(res,{error:e.message},500);}
});server.listen(0,'127.0.0.1');await once(server,'listening');
const browser=await chromium.launch({headless:true,...(process.env.BROWSER_EXECUTABLE?{executablePath:process.env.BROWSER_EXECUTABLE}:{}),args:['--no-sandbox']});
async function device(){const context=await browser.newContext(),page=await context.newPage();await page.goto('http://127.0.0.1:'+server.address().port);await page.evaluate(async()=>{
  const account=await import('/src/hosted.mjs');await account.initializeAccount();
  const storage=await import('/src/browser/database.mjs'),sync=await import('/src/browser/sync.mjs');window.qm={db:storage.database(),sync,account};
});return {context,page};}
try{
  const a=await device();await a.page.evaluate(async manifest=>{await qm.db.replace(manifest,[{name:manifest.documents[0].file,blob:new Blob(['%PDF- test'],{type:'application/pdf'})}]);await qm.sync.syncNow();},copy());
  assert.equal(heads.get('123').annotations.length,1);console.log('PASS: local records and PDF sync to the cloud');
  const b=await device();const restored=await b.page.evaluate(async()=>{await qm.sync.syncNow();const s=await qm.db.snapshot(true);return {notes:s.annotations,bytes:await s.files[0].blob.text()};});
  assert.equal(restored.notes[0].pageLabel,'101');assert.equal(restored.bytes,'%PDF- test');console.log('PASS: a separate device restores notes, source pages, and PDF bytes');
  await a.context.setOffline(true);await a.page.evaluate(async id=>{const n=await qm.db.get('annotations',id);n.comment='Offline A';await qm.db.put('annotations',n);await qm.sync.syncNow();},noteId);
  assert.equal(await a.page.evaluate(()=>qm.sync.syncStatus().state),'offline');
  await b.page.evaluate(async id=>{const n=await qm.db.get('annotations',id);n.comment='Online B';await qm.db.put('annotations',n);await qm.sync.syncNow();},noteId);
  await a.context.setOffline(false);await a.page.evaluate(()=>qm.sync.syncNow());
  const conflicts=await a.page.evaluate(()=>qm.db.all('annotations'));assert.equal(conflicts.length,2);assert.deepEqual(conflicts.map(n=>n.comment).sort(),['Offline A','Online B']);console.log('PASS: offline edits and concurrent edits preserve both thoughts');
  await b.page.evaluate(()=>qm.sync.syncNow());assert.equal((await b.page.evaluate(()=>qm.db.all('annotations'))).length,2);
  await b.page.evaluate(async()=>{await qm.db.transaction(['documents','annotations','pages','files'],'readwrite',tx=>{for(const name of ['documents','annotations','pages','files'])tx.objectStore(name).clear();});await qm.sync.syncNow();});
  await a.page.evaluate(()=>qm.sync.syncNow());assert.equal((await a.page.evaluate(()=>qm.db.all('documents'))).length,0);console.log('PASS: deletions propagate without resurrecting stale records');
  user='456';await assert.rejects(a.page.evaluate(()=>qm.sync.syncNow()),/Sign in/);const c=await device();await c.page.evaluate(()=>qm.sync.syncNow());assert.equal((await c.page.evaluate(()=>qm.db.all('annotations'))).length,0);assert.equal(heads.get('456').documents.length,0);console.log('PASS: account switching refuses cross-account uploads');
  // Verify transactional rollback and persistent reopen in native IndexedDB.
  await c.page.evaluate(async manifest=>{await qm.db.replace(manifest,[{name:manifest.documents[0].file,blob:new Blob(['%PDF- persisted'])}]);const broken=structuredClone(manifest);delete broken.documents[0].id;try{await qm.db.replace(broken,[]);throw new Error('Expected rollback');}catch(e){if(e.message==='Expected rollback')throw e;}await qm.db.close();},copy());
  const survived=await c.page.evaluate(async id=>({doc:await qm.db.get('documents',id),file:await(await qm.db.get('files',id+'.pdf')).blob.text()}),docId);assert.equal(survived.doc.title,'Synthetic reading');assert.equal(survived.file,'%PDF- persisted');console.log('PASS: failed restore rolls back, and files survive reopening the database');
}finally{await browser.close();await new Promise(r=>server.close(r));}
