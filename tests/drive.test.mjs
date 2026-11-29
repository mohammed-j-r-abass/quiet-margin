import test from 'node:test';
import assert from 'node:assert/strict';
import {createDrive} from '../server/drive.mjs';
import {emptyLibrary} from '../shared/sync.mjs';
import {copy,docId} from './fixtures/library.mjs';
const json=value=>new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'}});
function setup(){
  const accounts=new Map(),data=new Map(),uploads=new Map(),calls=[];let count=0,deny=false,expireOnce=false,refreshes=0;
  const auth={account(id){return structuredClone(accounts.get(id)||{id,folder:null});},saveAccount(a){accounts.set(a.id,structuredClone(a));},async accessToken(id,force){if(force)refreshes++;return id;}};
  const fetchImpl=async(raw,options)=>{
    const url=new URL(raw),id=options.headers.Authorization.slice(7),rows=data.get(id)||new Map();data.set(id,rows);const method=options.method||'GET';calls.push({id,method,path:url.pathname,search:url.search});
    if(expireOnce){expireOnce=false;return new Response('',{status:401});}
    if(deny)return new Response('',{status:403});
    if(url.pathname==='/drive/v3/files'&&method==='GET'){
      const q=url.searchParams.get('q'),folder=q.match(/'([^']+)' in parents/)?.[1],folders=q.includes("mimeType='application/vnd.google-apps.folder'");
      return json({files:[...rows.values()].filter(r=>r.appProperties?.app==='quiet-margin-v2'&&(!folder||r.parents?.includes(folder))&&(!folders||r.mimeType==='application/vnd.google-apps.folder')).map(({bytes,...r})=>r)});
    }
    if(url.pathname==='/drive/v3/files'&&method==='POST'){
      const row={...JSON.parse(options.body),id:'file-'+(++count),size:'0'};rows.set(row.id,row);return json({id:row.id});
    }
    if(url.searchParams.get('uploadType')==='resumable'&&method==='POST'){
      const key='upload-'+(++count);uploads.set(key,{meta:JSON.parse(options.body),chunks:[]});return new Response(null,{status:200,headers:{Location:'https://www.googleapis.com/upload/drive/v3/files?upload_id='+key}});
    }
    if(url.searchParams.has('upload_id')){
      const u=uploads.get(url.searchParams.get('upload_id'));u.chunks.push(Buffer.from(options.body));const range=options.headers['Content-Range'].match(/bytes (\d+)-(\d+)\/(\d+)/);assert.equal(u.chunks.slice(0,-1).reduce((n,b)=>n+b.length,0),Number(range[1]));
      if(Number(range[2])+1<Number(range[3]))return new Response(null,{status:308});
      const bytes=Buffer.concat(u.chunks),row={...u.meta,id:'file-'+(++count),size:String(bytes.length),bytes};rows.set(row.id,row);return json({id:row.id});
    }
    if(url.searchParams.get('uploadType')==='multipart'){
      const boundary=options.headers['Content-Type'].split('boundary=')[1],parts=(await options.body.text()).split('--'+boundary),meta=JSON.parse(parts[1].split('\r\n\r\n')[1].trim()),bytes=Buffer.from(parts[2].slice(parts[2].indexOf('\r\n\r\n')+4,-2));
      const existing=method==='PATCH'?url.pathname.split('/').at(-1):null,row={...(existing?rows.get(existing):{}),...meta,id:existing||'file-'+(++count),size:String(bytes.length),bytes};rows.set(row.id,row);return json({id:row.id});
    }
    if(url.searchParams.get('alt')==='media'){
      const row=rows.get(url.pathname.split('/').at(-1));return row?new Response(row.bytes):new Response('',{status:404});
    }
    throw new Error('Unexpected mock Drive route '+raw);
  };
  return {drive:createDrive(auth,{fetchImpl}),data,calls,setDeny:v=>deny=v,expire:()=>expireOnce=true,refreshes:()=>refreshes};
}
test('Drive sync creates an app folder, uploads a PDF once, and updates only metadata afterward',async()=>{
  const x=setup(),name=docId+'.pdf',pdf=Buffer.from('%PDF- synthetic');
  await x.drive.putFile('one',name,pdf,'application/pdf');await x.drive.putFile('one',name,pdf,'application/pdf');
  const first=await x.drive.commit('one',emptyLibrary(),copy());assert.equal(first.manifest.annotations.length,1);
  const changed=copy();changed.annotations[0].comment='Revised thought';await x.drive.commit('one',copy(),changed);
  const restored=await x.drive.read('one');assert.equal(restored.manifest.annotations[0].comment,'Revised thought');
  assert.equal(await(await x.drive.getFile('one',name)).text(),pdf.toString());
  const rows=[...x.data.get('one').values()];assert.equal(rows.filter(r=>r.name===name).length,1);assert.equal(rows.filter(r=>r.name==='library.json').length,1);assert.equal(rows.filter(r=>r.name==='Quiet Margin').length,1);
});
test('concurrent devices merge against the latest Drive index; account files stay separate',async()=>{
  const x=setup(),pdf=Buffer.from('%PDF- synthetic');await x.drive.putFile('one',docId+'.pdf',pdf,'application/pdf');await x.drive.commit('one',emptyLibrary(),copy());
  const a=copy(),b=copy();a.annotations[0].comment='A';b.annotations[0].comment='B';await Promise.all([x.drive.commit('one',copy(),a),x.drive.commit('one',copy(),b)]);
  assert.equal((await x.drive.read('one')).manifest.annotations.length,2);assert.equal((await x.drive.read('two')).manifest.annotations.length,0);
  await assert.rejects(x.drive.getFile('two',docId+'.pdf'),e=>e.status===404);
});
test('missing uploads, unsafe names, and Drive errors cannot commit a broken library',async()=>{
  const x=setup();await assert.rejects(x.drive.commit('one',emptyLibrary(),copy()),e=>e.status===409);
  await assert.rejects(x.drive.putFile('one','../secret.pdf',Buffer.from('bad'),'application/pdf'),e=>e.status===400);
  await x.drive.putFile('one',docId+'.pdf',Buffer.from('%PDF- synthetic'),'application/pdf');await x.drive.commit('one',emptyLibrary(),copy());x.setDeny(true);
  await assert.rejects(x.drive.commit('one',copy(),emptyLibrary()),/denied/);x.setDeny(false);assert.equal((await x.drive.read('one')).manifest.documents.length,1);
});
test('Drive retries expired access tokens and uses chunked resumable uploads for large PDFs',async()=>{
  const x=setup();x.expire();await x.drive.read('one');assert.equal(x.refreshes(),1);
  const bytes=Buffer.alloc(17*1024*1024,65);Buffer.from('%PDF-').copy(bytes);await x.drive.putFile('one',docId+'.pdf',bytes,'application/pdf');
  const row=[...x.data.get('one').values()].find(r=>r.name===docId+'.pdf');assert.equal(row.bytes.length,bytes.length);assert.deepEqual(row.bytes.subarray(0,5),Buffer.from('%PDF-'));assert.equal(x.calls.filter(c=>c.method==='PUT').length,3);
});
