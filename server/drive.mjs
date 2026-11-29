import {digest} from './auth.mjs';
import {emptyLibrary,canonical,libraryFiles,mergeLibraries} from '../shared/sync.mjs';
import {validateLibraryManifest} from '../shared/library-validation.mjs';

export const fileNamePattern=/^[a-f0-9-]{36}\.(pdf|webm|ogg|mp4|wav|mp3|m4a)$/;
const marker='quiet-margin-v2';
export function createDrive(auth,{fetchImpl=fetch}={}) {
  const locks=new Map();
  // All library commits for a Google account pass through this lock. Deploy
  // exactly one application process; multiple replicas require a distributed lock.
  async function locked(id,fn) {
    const previous=locks.get(id)||Promise.resolve();
    const task=previous.catch(()=>{}).then(fn);locks.set(id,task);
    try{return await task;}finally{if(locks.get(id)===task)locks.delete(id);}
  }
  async function request(id,route,options={},retry=true) {
    const {allowIncomplete,...fetchOptions}=options;
    const token=await auth.accessToken(id);
    const response=await fetchImpl('https://www.googleapis.com'+route,{...fetchOptions,headers:{...options.headers,Authorization:'Bearer '+token},redirect:allowIncomplete?'manual':'error',signal:AbortSignal.timeout(120000)});
    if(response.status===401&&retry){await auth.accessToken(id,true);return request(id,route,options,false);}
    if(!response.ok&&!(allowIncomplete&&response.status===308)){const code=response.status;await response.body?.cancel();throw Object.assign(new Error(code===403?'Google Drive denied access or has no free space. Check Drive and reconnect if needed.':code===404?'A Quiet Margin file was removed from Google Drive. Restore it from Drive trash, then retry.':code===429?'Google Drive is busy. Sync will retry.':'Google Drive is unavailable. Your local changes remain saved.'),{status:code===401?401:code===429?429:502});}
    return response;
  }
  async function list(id,q) {
    const files=[];let next;
    do{const params=new URLSearchParams({q:q+` and trashed=false and appProperties has { key='app' and value='${marker}' }`,fields:'files(id,name,size,mimeType,appProperties),nextPageToken',pageSize:'1000',...(next?{pageToken:next}:{})});
      const data=await(await request(id,'/drive/v3/files?'+params)).json();files.push(...data.files);next=data.nextPageToken;
    }while(next);return files;
  }
  async function folder(id) {
    let a=auth.account(id);if(a.folder)return a.folder;
    const existing=await list(id,`mimeType='application/vnd.google-apps.folder'`);
    let folderId=existing[0]?.id;
    if(!folderId){const r=await request(id,'/drive/v3/files?fields=id',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Quiet Margin',mimeType:'application/vnd.google-apps.folder',appProperties:{app:marker}})});folderId=(await r.json()).id;}
    a=auth.account(id);a.folder=folderId;auth.saveAccount(a);return folderId;
  }
  async function files(id) {const parent=await folder(id);return list(id,`'${parent}' in parents`);}
  async function upload(id,name,bytes,type,existing) {
    const parent=await folder(id),boundary='qm_'+digest(name+Date.now()+Math.random());
    const meta={name,...(!existing?{parents:[parent]}:{}),appProperties:{app:marker}};
    if(bytes.byteLength>5*1024*1024){
      const start=await request(id,'/upload/drive/v3/files'+(existing?'/'+encodeURIComponent(existing):'')+'?uploadType=resumable&fields=id',{method:existing?'PATCH':'POST',headers:{'Content-Type':'application/json','X-Upload-Content-Type':type,'X-Upload-Content-Length':String(bytes.byteLength)},body:JSON.stringify(meta)});
      const location=new URL(start.headers.get('location'));
      if(location.origin!=='https://www.googleapis.com'||!location.pathname.startsWith('/upload/drive/v3/files'))throw new Error('Google returned an invalid upload address.');
      const size=8*1024*1024;
      for(let offset=0;offset<bytes.byteLength;offset+=size){
        const end=Math.min(offset+size,bytes.byteLength),r=await request(id,location.pathname+location.search,{method:'PUT',headers:{'Content-Type':type,'Content-Range':`bytes ${offset}-${end-1}/${bytes.byteLength}`},body:bytes.subarray(offset,end),allowIncomplete:true});
        if(end===bytes.byteLength){if(r.status===308)throw new Error('Drive upload is incomplete. Sync will retry.');return (await r.json()).id;}
        if(r.status!==308)throw new Error('Google returned an unexpected upload response.');
      }
    }
    const body=new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,JSON.stringify(meta),`\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`,bytes,`\r\n--${boundary}--\r\n`]);
    const r=await request(id,'/upload/drive/v3/files'+(existing?'/'+encodeURIComponent(existing):'')+'?uploadType=multipart&fields=id',{method:existing?'PATCH':'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body});
    return (await r.json()).id;
  }
  async function read(id) {
    const rows=await files(id),manifestFile=rows.find(f=>f.name==='library.json');
    if(!manifestFile)return {manifest:emptyLibrary(),files:rows};
    const r=await request(id,'/drive/v3/files/'+encodeURIComponent(manifestFile.id)+'?alt=media');
    const chunks=[];let total=0;
    for await(const chunk of r.body){total+=chunk.length;if(total>20*1024*1024)throw new Error('The Drive library index is too large for this version.');chunks.push(chunk);}
    const text=Buffer.concat(chunks).toString();
    const manifest=JSON.parse(text);validateLibraryManifest(manifest);
    return {manifest,files:rows};
  }
  const publicFiles = rows => rows.filter(f=>fileNamePattern.test(f.name)).map(f=>({name:f.name,size:Number(f.size)}));
  return {
    locked,
    read: id=>locked(id,async()=>{const r=await read(id);return {manifest:r.manifest,files:publicFiles(r.files)};}),
    putFile: (id,name,bytes,type)=>locked(id,async()=>{
      if(!fileNamePattern.test(name))throw Object.assign(new Error('Invalid file name.'),{status:400});
      const existing=(await files(id)).find(f=>f.name===name);
      // Filenames are UUIDs and are immutable. Retrying a file upload is safe.
      if(existing){if(Number(existing.size)!==bytes.byteLength)throw Object.assign(new Error('A cloud file has conflicting bytes. Import this file again.'),{status:409});return {ok:true};}
      await upload(id,name,bytes,type);return {ok:true};
    }),
    getFile: (id,name)=>locked(id,async()=>{
      if(!fileNamePattern.test(name))throw Object.assign(new Error('Invalid file name.'),{status:400});
      const row=(await files(id)).find(f=>f.name===name);if(!row)throw Object.assign(new Error('This file is missing from Google Drive.'),{status:404});
      if(Number(row.size)>(name.endsWith('.pdf')?100:25)*1024*1024)throw Object.assign(new Error('This Drive file exceeds the supported size.'),{status:413});
      return request(id,'/drive/v3/files/'+encodeURIComponent(row.id)+'?alt=media');
    }),
    commit: (id,base,local)=>locked(id,async()=>{
      validateLibraryManifest(base);validateLibraryManifest(local);
      const current=await read(id),merged=await mergeLibraries(base,local,current.manifest);validateLibraryManifest(merged);
      const names=new Set(current.files.map(f=>f.name));
      if(libraryFiles(merged).some(n=>!names.has(n)))throw Object.assign(new Error('Some files have not finished uploading. Sync will retry.'),{status:409});
      const encoded=canonical(merged);if(Buffer.byteLength(encoded)>20*1024*1024)throw Object.assign(new Error('The library index exceeds the 20 MB sync limit.'),{status:413});
      if(encoded!==canonical(current.manifest))await upload(id,'library.json',encoded,'application/json',current.files.find(f=>f.name==='library.json')?.id);
      return {manifest:merged,files:publicFiles(current.files),syncedAt:new Date().toISOString()};
    }),
  };
}
