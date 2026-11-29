import {database} from './database.mjs';
import {activeAccount,currentSession,hosted,hostedRequest,refreshSession} from '../hosted.mjs';
import {canonical,emptyLibrary,libraryFiles,manifestFrom,mergeLibraries} from '../../shared/sync.mjs';
let status={state:'local',message:'Saved on this device'},timer,running,started=false;
export const syncStatus=()=>status;
function report(state,message,extra={}){status={state,message,...extra};window.dispatchEvent(new CustomEvent('qm-sync',{detail:status}));}
let queue=Promise.resolve();
export function libraryLock(fn) {
  const name='quiet-margin-library:'+activeAccount();
  if(navigator.locks)return navigator.locks.request(name,fn);
  const task=queue.catch(()=>{}).then(fn);queue=task;return task;
}
export function libraryChanged(){
  report(activeAccount()==='guest'?'local':'pending',activeAccount()==='guest'?'Saved on this device':'Saved locally · waiting to sync');
  clearTimeout(timer);timer=setTimeout(()=>syncNow().catch(()=>{}),2000);
}
async function sync() {
  if(activeAccount()==='guest'||!hosted)return report('local','Saved on this device · sign in to sync');
  if(!navigator.onLine)return report('offline','Offline · changes saved on this device');
  report('syncing','Syncing with Google Drive…');
  const session=await refreshSession();
  if(session.user?.id!==activeAccount())throw new Error('Sign in to this Google account again to sync its library.');
  const cloud=await hostedRequest('/drive/library'),db=database();
  const snapshot=await libraryLock(()=>db.snapshot(true)),sent=manifestFrom(snapshot),base=snapshot.state.find(s=>s.key==='sync-base')?.value||emptyLibrary();
  const combined=await mergeLibraries(base,sent,cloud.manifest);
  const cloudNames=new Set(cloud.files.map(f=>f.name)),localFiles=new Map(snapshot.files.map(f=>[f.name,f]));
  for(const name of libraryFiles(combined))if(!cloudNames.has(name)){
    const file=localFiles.get(name);if(!file)throw new Error('A library file is missing on this device and in Drive. Restore a backup before syncing.');
    await hostedRequest('/drive/files/'+encodeURIComponent(name),{method:'PUT',body:file.blob});
  }
  const result=await hostedRequest('/drive/library',{method:'POST',body:{base:cloud.manifest,local:combined}}),downloaded=[];
  for(const name of libraryFiles(result.manifest))if(!localFiles.has(name)){
    const blob=await hostedRequest('/drive/files/'+encodeURIComponent(name),{blob:true});
    if(blob.size>(name.endsWith('.pdf')?100:25)*1024*1024)throw new Error('A Drive file exceeds the supported size.');
    const type=name.endsWith('.pdf')?'application/pdf':result.manifest.annotations.find(n=>n.audioFile===name)?.audioMime||'application/octet-stream';
    downloaded.push({name,blob:blob.slice(0,blob.size,type)});
  }
  let pending=false;
  await libraryLock(async()=>{
    const latest=manifestFrom(await db.snapshot()),final=await mergeLibraries(sent,latest,result.manifest);
    pending=canonical(final)!==canonical(result.manifest);
    // Changes typed while uploads ran are merged rather than overwritten.
    const changed=canonical(latest)!==canonical(final);
    const available=new Set([...(await db.all('files')).map(f=>f.name),...downloaded.map(f=>f.name)]);
    for(const name of libraryFiles(final))if(!available.has(name)){
      const blob=await hostedRequest('/drive/files/'+encodeURIComponent(name),{blob:true});
      const type=name.endsWith('.pdf')?'application/pdf':final.annotations.find(n=>n.audioFile===name)?.audioMime||'application/octet-stream';
      downloaded.push({name,blob:blob.slice(0,blob.size,type)});
    }
    await db.transaction(['documents','annotations','pages','files','state'],'readwrite',tx=>{
      for(const name of ['documents','annotations','pages']){tx.objectStore(name).clear();for(const row of final[name])tx.objectStore(name).put(row);}
      for(const file of downloaded)tx.objectStore('files').put(file);
      tx.objectStore('state').put({key:'workspace',value:final.workspace});
      tx.objectStore('state').put({key:'sync-base',value:result.manifest});
      tx.objectStore('state').put({key:'last-sync',value:result.syncedAt});
    });
    if(changed)window.dispatchEvent(new CustomEvent('qm-library-updated',{detail:final}));
  });
  if(pending){report('pending','New changes saved locally · syncing again');clearTimeout(timer);timer=setTimeout(()=>syncNow().catch(()=>{}),2000);}
  else report('synced','Synced with Google Drive',{syncedAt:result.syncedAt});
}
export function syncNow(){
  if(running)return running;
  const run=()=>sync().catch(e=>{report(navigator.onLine?'error':'offline',e.message);throw e;});
  running=(navigator.locks?navigator.locks.request('quiet-margin-sync:'+activeAccount(),run):run()).finally(()=>{running=null;});return running;
}
export function startSync(){
  if(started)return;started=true;
  syncNow().catch(()=>{});
  const retry=()=>{if(document.visibilityState==='visible')syncNow().catch(()=>{});};
  window.addEventListener('online',retry);window.addEventListener('offline',()=>report('offline','Offline · changes saved on this device'));
  document.addEventListener('visibilitychange',retry);setInterval(retry,30000);
}
