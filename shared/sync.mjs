// Three-way sync: unchanged records follow the other device; simultaneous edits
// preserve both thoughts. PDF bytes never change after import.
export const emptyLibrary = () => ({version:1,documents:[],annotations:[],pages:[],workspace:{tabs:[],positions:{},theme:'dark'}});
export function canonical(value) {
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  if (value && typeof value === 'object') return '{'+Object.keys(value).filter(k=>value[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
  return JSON.stringify(value ?? null);
}
const same = (a,b) => canonical(a)===canonical(b);
async function conflictId(id,value) {
  const hex=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(id+canonical(value))))).map(b=>b.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
export async function mergeLibraries(base=emptyLibrary(),local=emptyLibrary(),remote=emptyLibrary()) {
  const output=emptyLibrary();
  for (const kind of ['documents','annotations']) {
    const maps=[base,local,remote].map(m=>new Map(m[kind].map(r=>[r.id,r])));
    const merged=new Map();
    for (const id of new Set(maps.flatMap(m=>[...m.keys()]))) {
      const [b,l,r]=maps.map(m=>m.get(id));
      let value;
      if (same(l,r)) value=l;
      else if (same(l,b)) value=r;
      else if (same(r,b)) value=l;
      else if (!l || !r) value={...(l||r),syncConflict:'An edit made on another device was kept after a concurrent deletion.'};
      else if (kind==='annotations') {
        value=r;
        const copy={...l,id:await conflictId(id,l),conflictOf:id,syncConflict:'A simultaneous edit was preserved as a separate thought.'};
        merged.set(copy.id,copy);
      } else {
        const versions=[...(r.syncConflicts||[]),{...l,syncConflicts:undefined}];
        value={...r,syncConflicts:[...new Map(versions.map(v=>[canonical(v),v])).values()]};
      }
      if (value) merged.set(id,structuredClone(value));
    }
    output[kind]=[...merged.values()].sort((a,b)=>a.id.localeCompare(b.id));
  }
  // An offline thought added to a deleted paper must keep its paper and source.
  const docs=new Map(output.documents.map(d=>[d.id,d]));
  for (const n of output.annotations) if (!docs.has(n.docId)) {
    const doc=[local,remote,base].flatMap(m=>m.documents).find(d=>d.id===n.docId);
    if (doc) docs.set(doc.id,{...doc,syncConflict:'Paper restored to preserve a thought edited on another device.'});
  }
  output.documents=[...docs.values()].sort((a,b)=>a.id.localeCompare(b.id));
  const pages=new Map();
  for (const source of [base,remote,local]) for (const p of source.pages) if(docs.has(p.doc_id)) pages.set(p.doc_id+':'+p.number,p);
  output.pages=[...pages.values()].sort((a,b)=>a.doc_id.localeCompare(b.doc_id)||a.number-b.number);
  output.workspace=structuredClone(same(local.workspace,base.workspace)?remote.workspace:local.workspace);
  return output;
}
export const libraryFiles = m => [...new Set([...m.documents.map(d=>d.file),...m.annotations.map(n=>n.audioFile).filter(Boolean)])];
export function manifestFrom(snapshot) {
  return {version:1,documents:snapshot.documents,annotations:snapshot.annotations,pages:snapshot.pages,
    workspace:snapshot.state?.find(s=>s.key==='workspace')?.value || snapshot.workspace || emptyLibrary().workspace};
}
