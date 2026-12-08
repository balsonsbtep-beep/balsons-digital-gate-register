import {router,createInitialDatabase} from './cloud'
import assets from './assets.generated.json'
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}})
async function api(req,db,path){
 if(path==='/api/ping')return json({ok:true,ts:Date.now()})
 if(path==='/api/health')return json({ok:true,time:new Date().toISOString()})
 const auth=req.headers.get('X-Gate-Session')||''
 if(!auth && !['/api/instance','/api/auth/login','/api/auth/bootstrap','/api/auth/status'].includes(path))return json({error:'Sign in required.'},401)
 if(req.headers.get('Origin') && new URL(req.url).origin!==req.headers.get('Origin'))return json({error:'Invalid origin'},403)
 let body={}
 if(req.method!=='GET'){
  if(!req.headers.get('content-type')?.includes('application/json'))return json({error:'JSON required'},415)
  const raw=await req.text()
  if(raw.length>16*1024*1024)return json({error:'Batch too large. Reduce attachment sizes.'},413)
  try{body=JSON.parse(raw)}catch{return json({error:'Invalid JSON'},400)}
 }
 await db.prepare('CREATE TABLE IF NOT EXISTS gate_state (part INTEGER PRIMARY KEY, rev TEXT NOT NULL, payload TEXT NOT NULL)').run()
 for(let retry=0;retry<4;retry++){
  const rows=(await db.prepare('SELECT rev,payload FROM gate_state ORDER BY part').all()).results
  const state=rows.length?JSON.parse(rows.map(r=>r.payload).join('')):{db:createInitialDatabase(),attempts:[],sessions:[]}
  const ret=await router(state)(req.method,path,body,auth)
  if(ret.dirty||!rows.length){
   const blob=JSON.stringify(state),chunks=blob.match(/[\s\S]{1,180000}/gu)
   const rev=crypto.randomUUID()
   const batch=[rows.length?db.prepare('UPDATE gate_state SET rev=?,payload=? WHERE part=0 AND rev=?').bind(rev,chunks[0],rows[0].rev):db.prepare('INSERT OR IGNORE INTO gate_state VALUES(0,?,?)').bind(rev,chunks[0])]
   batch.push(db.prepare('DELETE FROM gate_state WHERE part>0 AND EXISTS(SELECT 1 FROM gate_state WHERE part=0 AND rev=?)').bind(rev))
   for(let n=1;n<chunks.length;n++)batch.push(db.prepare('INSERT INTO gate_state SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM gate_state WHERE part=0 AND rev=?)').bind(n,rev,chunks[n],rev))
   const saved=await db.batch(batch)
   if(!saved[0].meta.changes)continue
  }
  return json(ret.result,ret.status)
 }
 return json({error:'Another device updated the register. Please retry.'},409)
}
export default {async fetch(req,env){
 const path=new URL(req.url).pathname
 if(path.startsWith('/api/')){
  try{return await api(req,env.DB,path)}
  catch(e){console.error('Gate request failed',e.name,String(e.message).slice(0,120));return json({error:'Could not complete gate request. Verify the register before retrying.'},503)}
 }
 const file=Object.hasOwn(assets,path)?assets[path]:null
 if(!file)return new Response('Not found',{status:404})
 return new Response(file[2]?Uint8Array.from(atob(file[1]),c=>c.charCodeAt(0)):file[1],{headers:{'Content-Type':file[0],'Cache-Control':'private, no-cache','X-Content-Type-Options':'nosniff'}})
}}
