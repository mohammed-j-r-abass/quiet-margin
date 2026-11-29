import {initializeAccount} from './hosted.mjs';
export const browserStorage = true;
const local = () => import('./browser/api.mjs');
const initialized = initializeAccount();
export async function api(path, options = {}) { await initialized; return (await local()).localApi(path,options); }
export function persistWorkspace(workspace) { return api('/workspace',{method:'PUT',body:workspace}); }

export async function documentSource(id) {
  if (!browserStorage) return {url:'/api/documents/'+id+'/file'};
  const file = await api('/documents/'+id+'/file');
  return {data:new Uint8Array(await file.arrayBuffer())};
}

export async function audioSource(id) {
  if (!browserStorage) return '/api/annotations/'+id+'/audio';
  return URL.createObjectURL(await api('/annotations/'+id+'/audio'));
}

export async function downloadResource(path,{chooseFile=true}={}) {
  if (!browserStorage) { location.href = '/api' + path; return; }
  const name = path.includes('backup')?'quiet-margin-backup.zip':'quiet-margin-notes.md';
  let handle;
  try {
    if (chooseFile && window.showSaveFilePicker) handle = await window.showSaveFilePicker({suggestedName:name,types:[{description:path.includes('backup')?'Library backup':'Reading notes',accept:path.includes('backup')?{'application/zip':['.zip']}:{'text/markdown':['.md']}}]});
    const blob = await api(path);
    if (handle) {
      const writable = await handle.createWritable();
      try { await writable.write(blob); await writable.close(); }
      catch(error) { await writable.abort().catch(()=>{}); throw error; }
    } else {
      const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;link.click();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
    }
    return handle?'saved':'downloaded';
  } catch(error) { if(error.name!=='AbortError')throw error;return null; }
}
