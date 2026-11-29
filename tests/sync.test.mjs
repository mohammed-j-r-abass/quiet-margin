import test from 'node:test';
import assert from 'node:assert/strict';
import {canonical,emptyLibrary,libraryFiles,mergeLibraries} from '../shared/sync.mjs';
import {validateLibraryManifest} from '../shared/library-validation.mjs';
import {copy,docId,noteId} from './fixtures/library.mjs';

test('a new device restores the cloud library without resurrecting removed records',async()=>{
  const remote=copy();assert.deepEqual(await mergeLibraries(emptyLibrary(),emptyLibrary(),remote),remote);
  const base=copy(),local=copy();remote.annotations=[];
  assert.deepEqual((await mergeLibraries(base,local,remote)).annotations,[]);
  local.annotations=[];assert.deepEqual((await mergeLibraries(base,local,copy())).annotations,[]);
});
test('independent changes on offline devices combine without overwriting either',async()=>{
  const base=copy(),local=copy(),remote=copy();local.annotations[0].comment='Offline thought';remote.documents[0].title='New title';
  const merged=await mergeLibraries(base,local,remote);assert.equal(merged.documents[0].title,'New title');assert.equal(merged.annotations[0].comment,'Offline thought');validateLibraryManifest(merged);
});
test('simultaneous thought edits preserve a stable conflict copy and its passage/audio',async()=>{
  const base=copy(),local=copy(),remote=copy();local.annotations[0].comment='Device A';remote.annotations[0].comment='Device B';
  local.annotations[0].audioFile='33333333-3333-4333-8333-333333333333.webm';local.annotations[0].audioMime='audio/webm';
  const first=await mergeLibraries(base,local,remote),retry=await mergeLibraries(base,local,remote);
  assert.equal(first.annotations.length,2);assert.equal(canonical(first),canonical(retry));
  const conflict=first.annotations.find(n=>n.conflictOf===noteId);assert.equal(conflict.comment,'Device A');assert.equal(conflict.pageLabel,'101');assert.equal(conflict.quote,base.annotations[0].quote);assert.ok(conflict.audioFile);validateLibraryManifest(first);
  const repeated=await mergeLibraries(base,local,first);assert.equal(repeated.annotations.length,2);
});
test('an edit made during sync survives applying the server response',async()=>{
  const sent=copy(),current=copy(),server=copy();current.annotations[0].comment='Typed during upload';server.documents[0].title='Changed elsewhere';
  const final=await mergeLibraries(sent,current,server);assert.equal(final.annotations[0].comment,'Typed during upload');assert.equal(final.documents[0].title,'Changed elsewhere');
});
test('concurrent deletion preserves an edited thought, while ordinary document deletion propagates',async()=>{
  const base=copy(),local=emptyLibrary(),remote=copy();remote.annotations[0].comment='Do not lose this offline edit';
  const preserved=await mergeLibraries(base,local,remote);assert.equal(preserved.annotations[0].comment,remote.annotations[0].comment);assert.equal(preserved.documents[0].id,docId);validateLibraryManifest(preserved);
  const deleted=await mergeLibraries(base,emptyLibrary(),copy());assert.equal(deleted.documents.length,0);assert.equal(deleted.annotations.length,0);assert.equal(deleted.pages.length,0);
});
test('offline new thoughts restore their deleted source document and page',async()=>{
  const base=copy(),local=copy();local.annotations.push({...local.annotations[0],id:'44444444-4444-4444-8444-444444444444',comment:'New thought'});
  const merged=await mergeLibraries(base,local,emptyLibrary());assert.equal(merged.annotations.length,1);assert.equal(merged.documents.length,1);assert.equal(merged.pages[0].doc_id,docId);validateLibraryManifest(merged);
});
test('conflicting document metadata is retained in the conflict report and shared files deduplicate',async()=>{
  const base=copy(),local=copy(),remote=copy();local.documents[0].title='Local title';remote.documents[0].title='Remote title';
  const merged=await mergeLibraries(base,local,remote);assert.equal(merged.documents[0].title,'Remote title');assert.equal(merged.documents[0].syncConflicts[0].title,'Local title');
  merged.annotations.push({...merged.annotations[0],id:'44444444-4444-4444-8444-444444444444'});assert.deepEqual(libraryFiles(merged),[base.documents[0].file]);
});
