import React,{useEffect,useState} from 'react';
import {Cloud,CloudOff,RefreshCw,LogOut,ShieldCheck,Download,HardDrive} from 'lucide-react';
import {activeAccount,currentSession,hosted,signIn,signOut} from './hosted.mjs';
import {syncStatus,syncNow} from './browser/sync.mjs';
import {database} from './browser/database.mjs';
import {downloadResource} from './api.mjs';
import './account-storage.css';
export function useAccount(){
  const [session,setSession]=useState(currentSession),[sync,setSync]=useState(syncStatus);
  useEffect(()=>{const a=e=>setSession(e.detail),b=e=>setSync(e.detail);window.addEventListener('qm-session',a);window.addEventListener('qm-sync',b);return()=>{window.removeEventListener('qm-session',a);window.removeEventListener('qm-sync',b);};},[]);
  return {session,sync};
}
export function CloudStatus({onClick}) {
  const {session,sync}=useAccount();
  return <button type="button" className={'cloud-status '+sync.state} onClick={onClick} title={sync.message}>
    {['error','offline'].includes(sync.state)?<CloudOff size={16}/>:<Cloud size={16}/>}
    <span>{activeAccount()==='guest'?'Sign in to sync':sync.state==='synced'?'Drive synced':sync.state==='syncing'?'Syncing…':sync.state==='pending'?'Sync pending':'Check sync'}</span>
    <span className="sr-only">{session.user?.email||''}</span>
  </button>;
}
export function AIStatus(){const {session}=useAccount();return <p className="ai-service-status">{session.aiEnabled&&activeAccount()!=='guest'?'AI search is ready. No API key is needed.':'Keyword search is available. '+(activeAccount()==='guest'?'Sign in for AI search.':'The app owner has not enabled AI search yet.')}</p>;}
export default function AccountStorage(){
  const {session,sync}=useAccount(),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[persistent,setPersistent]=useState(false),[last,setLast]=useState('');
  const signedIn=activeAccount()!=='guest';
  useEffect(()=>{navigator.storage?.persisted?.().then(setPersistent).catch(()=>{});database().get('state','last-sync').then(v=>setLast(v?.value||'')).catch(()=>{});},[sync.syncedAt]);
  async function perform(fn){setBusy(true);setMessage('');try{await fn();}catch(e){setMessage(e.message);}finally{setBusy(false);}}
  return <section className="account-storage settings-section">
    <h3><Cloud size={19}/>Account & Google Drive</h3>
    <p>Save a thought immediately on this device, then automatically sync your PDFs, passages, written notes, recordings, transcripts, and reading workspace to your Google Drive.</p>
    <div className="account-card">
      <div><strong>{signedIn?session.user?.name||'Your Google library':'Your local reading space'}</strong><p>{signedIn?session.user?.email:'Sign in to open your Google library on this and other devices.'}</p></div>
      {signedIn?<button className="secondary" disabled={busy} onClick={()=>perform(async()=>{if(sync.state!=='synced'&&!confirm('Some changes may only be on this device. Sign out anyway? They will remain in this browser’s account cache.'))return;await signOut();})}><LogOut size={15}/>Sign out</button>:<button className="primary" disabled={busy||!hosted||!session.googleEnabled} onClick={()=>perform(signIn)}>Sign in with Google</button>}
    </div>
    {!hosted&&<p className="inline-warning">This is the local-only static build. Run the full app server to enable Google sign-in, Drive sync, and shared AI.</p>}
    {hosted&&!session.googleEnabled&&<p className="inline-warning">The app owner still needs to configure Google sign-in.</p>}
    <p className={'sync-detail '+sync.state} role="status">{sync.state==='syncing'?<RefreshCw className="spin" size={15}/>:<ShieldCheck size={15}/>}{sync.message}</p>
    {(sync.syncedAt||last)&&<small>Last completed sync: {new Date(sync.syncedAt||last).toLocaleString()}</small>}
    {signedIn&&<div className="account-actions"><button type="button" className="secondary" disabled={busy||sync.state==='syncing'} onClick={()=>perform(syncNow)}><RefreshCw size={15}/>Sync now</button><button type="button" className="text-button" disabled={busy||!session.googleEnabled} onClick={()=>perform(signIn)}>Reconnect Google</button><a href="https://drive.google.com/drive/my-drive" target="_blank" rel="noreferrer">Open Google Drive</a></div>}
    <p className="muted">Quiet Margin creates its own folder in Drive and requests access only to files it creates or you explicitly share with it. Each Google account has its own library. Signing in opens that account’s library; it does not move the separate guest library.</p>
    <p className="muted">Automatic sync runs while Quiet Margin is open and online. Offline changes sync when you reconnect. Keep the app open until it says “Drive synced” before switching devices. Simultaneous edits are preserved as conflict copies; document metadata versions are included in the conflict report. Deleted papers leave older binary files in the Drive folder for recovery.</p>
    <button type="button" className="text-button" onClick={()=>perform(async()=>{
      const s=await database().snapshot(),conflicts={documents:s.documents.filter(d=>d.syncConflict||d.syncConflicts?.length),thoughts:s.annotations.filter(n=>n.syncConflict)};
      if(!conflicts.documents.length&&!conflicts.thoughts.length){setMessage('No sync conflicts to review.');return;}
      const url=URL.createObjectURL(new Blob([JSON.stringify(conflicts,null,2)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='quiet-margin-sync-conflicts.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    })}>Download sync conflict report</button>
    <h3><HardDrive size={18}/>Device storage & backup</h3>
    <p>Reading and annotation work locally without AI. This browser keeps a cached copy, including after sign-out. Use your own browser profile. Unsynced changes can be lost if site data is cleared or the device is lost.</p>
    <div className="account-actions"><button type="button" className="secondary" disabled={persistent} onClick={()=>perform(async()=>{const granted=await navigator.storage?.persist?.();setPersistent(!!granted);setMessage(granted?'Persistent browser storage granted.':'Your browser did not grant persistence. Drive sync and backups are still available.');})}>{persistent?'Browser storage protected':'Protect browser storage'}</button><button className="secondary" type="button" onClick={()=>perform(()=>downloadResource('/backup'))}><Download size={15}/>Save library backup</button></div>
    <button type="button" className="text-button" onClick={()=>perform(()=>downloadResource('/recovery-backup'))}>Save the previous library after a backup restore</button>
    <h3>AI & audio</h3><AIStatus/>
    <p>AI search sends your question and the selected quotations, thoughts, and transcripts to the app’s configured AI service after your consent. Full paper text is included only if you enable it. Transcription sends only the recording you choose. Your original audio is preserved. {session.transcriptionEnabled?'Transcription is available.':'Audio recording works; the app owner has not enabled transcription yet.'}</p>
    {message&&<p className="inline-warning" role="status">{message}</p>}
  </section>;
}
