import {DatabaseSync} from 'node:sqlite'
import worker from './worker/index.js'
import assert from 'node:assert/strict'
const sqlite=new DatabaseSync(':memory:')
const DB={prepare(sql){const stmt=sqlite.prepare(sql);return {args:[],bind(...args){this.args=args;return this},run(){return {meta:stmt.run(...this.args)}},all(){return{results:stmt.all(...this.args)}}}},batch(q){sqlite.exec('BEGIN');try{const result=q.map(x=>x.run());sqlite.exec('COMMIT');return result}catch(e){sqlite.exec('ROLLBACK');throw e}}}
async function req(path,token='',body,status=200){
 const r=await worker.fetch(new Request('https://gate.test/api/'+path,{headers:{'Content-Type':'application/json','X-Gate-Session':token?'Bearer '+token:''},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined}),{DB})
 const out=await r.json();assert.equal(r.status,status,path+' '+JSON.stringify(out).slice(0,100));return out
}
const pass=crypto.randomUUID()
await req('instance')
await req('portal/state','',null,401)
const {token:a}=await req('auth/bootstrap','',{adminPasscode:crypto.randomUUID(),supervisorPasscode:pass})
const {token:b}=await req('auth/login','',{role:'GATE_SUPERVISOR',passcode:pass})
await req('admin/backup',b,null,403)
assert.equal((await req('portal/state',a)).movements.length,0)
const employeeCode='CHECK'
await req('admin/employees/sync-from-sheet',a,{append:true,employees:[{employeeCode,name:'Check',inductionStatus:'VALID',credentialStatus:'VALID',credentialExpiryDate:'2099-01-01',inductionExpiryDate:'2099-01-01'}]})
const transactions=['ENTRY','EXIT'].map((x,i)=>({local_tx_id:'TX-'+i,movement_type:'EMPLOYEE_'+x,device_id:'test',original_event_time:new Date().toISOString(),payload:i?{employeeCode,movementId:'TX-0'}:{employeeCode}}))
const results=await req('sync',b,{transactions})
assert.deepEqual(results.results.map(x=>x.sync_status),['SYNCED','SYNCED'])
assert.deepEqual(await req('sync',b,{transactions}),results)
const movements=(await req('portal/state',a)).movements
assert.equal(movements.length,1);assert.equal(movements[0].status,'CLOSED')
const vehicle={vehicleNumber:'MH12ZZ9988',driverName:'Test',driverMobile:'9000000000',vehicleType:'Truck',transporter:'Test',purpose:'Test',evidencePhotoDataUrl:'data:image/jpeg;base64,'+'A'.repeat(240000)}
await Promise.all([req('movements/vehicle/entry',b,vehicle),req('movements/vehicle/entry',a,{...vehicle,vehicleNumber:'MH12ZZ9989'})])
assert.equal((await req('portal/state',a)).movements.length,3)
console.log('Two roles, central state, concurrency, attachments, offline replay and access checks passed')
