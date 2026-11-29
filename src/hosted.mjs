let session={user:null,googleEnabled:false,aiEnabled:false,transcriptionEnabled:false},account='guest';
export const currentSession=()=>session;
export const activeAccount=()=>account;
export const hosted=import.meta.env?.VITE_HOSTED!=='false';
export function setSession(value){session=value;window.dispatchEvent(new CustomEvent('qm-session',{detail:value}));}
export async function refreshSession() {
  const r=await fetch('/api/session',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(8000)});
  if(!r.ok)throw new Error('The account service is unavailable. Your local library can still be used.');
  const value=await r.json();setSession(value);return value;
}
export async function initializeAccount() {
  let remembered;try{remembered=JSON.parse(localStorage.getItem('qm-account')||'null');}catch{}
  if(hosted){
    try{const s=await refreshSession();account=s.user?.id||'guest';localStorage.setItem('qm-account',JSON.stringify({id:account,user:s.user}));}
    catch{account=remembered?.id||'guest';session={...session,user:remembered?.user||null,offline:true};}
  }
  window.addEventListener('storage',e=>{if(e.key==='qm-account')location.reload();});
  const message=new URL(location.href).searchParams.get('auth_error');
  if(message){setTimeout(()=>window.dispatchEvent(new CustomEvent('qm-account-error',{detail:message.slice(0,250)})),100);history.replaceState(null,'',location.pathname);}
  return account;
}
export async function hostedRequest(path,{method='GET',body,blob=false,retry=true}={}) {
  if(!hosted)throw new Error('Google sync and shared AI require the hosted version of Quiet Margin.');
  const binary=body instanceof Blob||body instanceof ArrayBuffer;
  let r;
  try{r=await fetch('/api'+path,{method,credentials:'same-origin',cache:'no-store',headers:{'X-CSRF-Token':session.csrf||'','X-Account-ID':account,
    ...(body!==undefined?{'Content-Type':binary?(body.type||'application/octet-stream'):'application/json'}:{})},body:body===undefined?undefined:binary?body:JSON.stringify(body),signal:AbortSignal.timeout(180000)});}
  catch{throw new Error('Could not reach Quiet Margin. Your local changes are saved; sync will retry.');}
  if(r.status===403&&retry){await refreshSession();return hostedRequest(path,{method,body,blob,retry:false});}
  if(!r.ok){const error=await r.json().catch(()=>({}));throw Object.assign(new Error(error.error||'The request failed. Please retry.'),{status:r.status});}
  return blob?r.blob():r.json();
}
export async function signIn(){const r=await hostedRequest('/auth/google',{method:'POST'});location.assign(r.url);}
export async function signOut(){await hostedRequest('/auth/logout',{method:'POST'});localStorage.setItem('qm-account',JSON.stringify({id:'guest',user:null}));location.reload();}
