export const docId='11111111-1111-4111-8111-111111111111',noteId='22222222-2222-4222-8222-222222222222';
const timestamp='2026-01-01T00:00:00.000Z';
export const doc={id:docId,file:docId+'.pdf',title:'Synthetic reading',author:'Example, Alex',year:'2026',pageCount:1,tags:[],scannedPages:[],createdAt:timestamp,updatedAt:timestamp};
export const note={id:noteId,docId,quote:'The sample was small.',comment:'I questioned the sample size.',transcript:'',tags:[],rects:[],page:1,pageLabel:'101',color:'amber',highlight:false,anchor:{},createdAt:timestamp,updatedAt:timestamp};
export const manifest={version:1,documents:[doc],annotations:[note],pages:[{doc_id:docId,number:1,label:'101',text:'The sample was small.'}],workspace:{tabs:[docId],activeId:docId,positions:{},theme:'dark'}};
export const copy=()=>structuredClone(manifest);
