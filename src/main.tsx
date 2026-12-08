import {createRoot} from 'react-dom/client';

import './index.css';

const root=createRoot(document.getElementById('root')!);
async function start(){
 const response=await fetch('/api/instance',{cache:'no-store'});
 const {id}=await response.json();
 if(!response.ok || !/^[0-9a-f-]{36}$/i.test(id))throw Error('Invalid database');
 document.documentElement.dataset.gate=id;
 const {default:App}=await import('./App.tsx');
 root.render(<App/>);
}
start().catch(()=>root.render(<div className="p-8">Cannot open the live workspace. Reconnect and sign in to the private gate site. <button onClick={()=>location.reload()}>Retry</button></div>));
