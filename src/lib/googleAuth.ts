const defaultWebClient = '62648797552-5e4urfueuiqp2n7veq7nsbjmom2coknt.apps.googleusercontent.com';

export const WORKSPACE_SCOPES = ['https://www.googleapis.com/auth/spreadsheets','https://www.googleapis.com/auth/drive.file'];
type User = {email:string;displayName:string};
type Reply = {access_token?:string; expires_in:number; scope:string; error?:string};
type OAuth = {initTokenClient(opts:{client_id:string;scope:string;callback:(r:Reply)=>void;error_callback:(e:{type:string})=>void}):{requestAccessToken(opts:{prompt:string}):void}};
const sdk=()=> (window as Window & {google?:{accounts?:{oauth2?:OAuth}}}).google?.accounts?.oauth2;
const key=document.documentElement.dataset.gate+':balsons.google.live.webClient';
export const clientId=()=>localStorage.getItem(key)||defaultWebClient;
export function setClientId(value:string){
 if(value && !/^\d+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(value)) throw Error('Enter the Web application client ID ending in .apps.googleusercontent.com. Never enter a client secret.');
 if(value) localStorage.setItem(key,value); else localStorage.removeItem(key);
 void signOutGoogleWorkspace();
}
let pending:Promise<void>|undefined;
export function prepareGoogle(){
 if(sdk())return Promise.resolve();
 if(pending)return pending;
 pending=new Promise<void>((resolve,reject)=>{
  const script=document.createElement('script');
  const fail=()=>{clearTimeout(timer);script.remove();pending=undefined;reject(Error('Google could not load. Check internet access and allow accounts.google.com, then retry.'))};
  const timer=setTimeout(fail,15000);
  script.async=true;script.src='https://accounts.google.com/gsi/client';
  script.onload=()=>{clearTimeout(timer);if(sdk())resolve();else fail()};
  script.onerror=fail;document.head.appendChild(script);
 });
 return pending;
}
let session:{user:User;accessToken:string;until:number}|null=null;
let epoch=0,expiry=0;
const listeners=new Set<()=>void>();
export function initGoogleWorkspaceAuth(ok:(u:User,t:string)=>void,fail:()=>void){
 const update=()=>session && session.until>Date.now()?ok(session.user,session.accessToken):fail();
 listeners.add(update);update();
 if(navigator.onLine) void prepareGoogle().catch(()=>{});
 return ()=>{listeners.delete(update)};
}
export function getGoogleWorkspaceAccessToken(){return session && session.until>Date.now()?session.accessToken:null}
export async function signOutGoogleWorkspace(){
 epoch++; clearTimeout(expiry);session=null;listeners.forEach(fn=>fn());
}
export async function signInWithGoogleWorkspace(){
 if(!sdk()){await prepareGoogle();throw Error('Google is ready. Click Sign in with Google again to open the account picker.')}
 const current=++epoch;
 const reply=await new Promise<Reply>((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('Google timed out. Check the popup and authorized origin '+location.origin)),120000);
  try{
   sdk()!.initTokenClient({client_id:clientId(),scope:['openid','email',...WORKSPACE_SCOPES].join(' '),
    callback:r=>{clearTimeout(timer);resolve(r)},
    error_callback:e=>{clearTimeout(timer);reject(Error(e.type==='popup_failed_to_open'?'Allow popups for '+location.origin+' and retry.':'Google window closed. If Google showed an origin error, authorize '+location.origin+' for this Web client.'))}
   }).requestAccessToken({prompt:'select_account'});
  }catch(e){clearTimeout(timer);reject(e)}
 });
 if(!reply.access_token || reply.error)throw Error('Google authorization failed ('+(reply.error||'no token')+'). Check the Web client, consent settings and '+location.origin);
 if(!WORKSPACE_SCOPES.every(s=>reply.scope?.split(' ').includes(s)))throw Error('Both Sheets and Drive file permissions are required. Sign in again and allow both.');
 const response=await fetch('https://www.googleapis.com/oauth2/v3/userinfo',{headers:{Authorization:'Bearer '+reply.access_token},signal:AbortSignal.timeout(15000)});
 if(!response.ok)throw Error('Google account verification failed. Allow email access and retry.');
 const {email}=await response.json();
 if(current!==epoch || !email)throw Error('Google session unavailable. Sign in again.');
 const ttl=Math.max(1,(Number(reply.expires_in)||3600)-60)*1000;
 session={accessToken:reply.access_token,user:{email,displayName:email},until:Date.now()+ttl};
 clearTimeout(expiry);expiry=window.setTimeout(()=>void signOutGoogleWorkspace(),ttl);
 listeners.forEach(fn=>fn());return session;
}
