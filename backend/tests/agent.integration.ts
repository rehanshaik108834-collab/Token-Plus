import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import pg from 'pg'
import {orders} from '../../services/orders/src/app.ts'
import {gateway} from '../src/app.ts'
import {chatLimit} from '../src/access/traffic.ts'
import {processRefund} from '../src/agent/jobs.ts'
import type {Tool} from '../src/agent/client.ts'

// Run in the migration container on a disposable Compose stack with the default worker stopped.
test('authorized MCP, approval, restart recovery and bounded retries',{timeout:90000},async t=>{
  const connectionString=process.env.DATABASE_URL!
  const pool=(role:string)=>new pg.Pool({connectionString,options:'-c role='+role})
  const db=pool('demo'),store=pool('tp_orders'),worker=pool('tp_worker'),access=pool('tp_gateway')
  const org=randomUUID(),project=randomUUID()
  let failures=0
  const service=orders(store,{gateway:'reader',worker:'worker'},()=>failures-->0).listen(0,'127.0.0.1')
  await once(service,'listening')
  const url=(s:typeof service)=>'http://127.0.0.1:'+(s.address() as {port:number}).port
  const rpc=async(host:string,user:string,name:string,args:any)=>{
    const r=await fetch(host+'/mcp',{method:'POST',headers:{authorization:'Bearer '+user,'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})})
    const msg=await r.json()
    return msg.result?.structuredContent??{status:r.status,error:msg.error}
  }
  const app=gateway(['',''],5000,async()=>true,{pool:access,allowChat:chatLimit(null),
    verify:async subject=>({issuer:'test',subject}),orders:(n,a)=>rpc(url(service),'reader',n,a)}).listen(0,'127.0.0.1')
  t.after(async()=>{
    for(const s of [service,app]){s.close();s.closeAllConnections()}
    await db.query('DELETE FROM store.receipts WHERE order_id IN (SELECT id FROM store.orders WHERE org=$1)',[org])
    await db.query('DELETE FROM store.orders WHERE org=$1',[org])
    await db.query('DELETE FROM organizations WHERE org_id=$1',[org])
    await Promise.all([db,store,worker,access].map(p=>p.end()))
  })
  await once(app,'listening')
  await db.query("INSERT INTO organizations VALUES ($1,'sandbox')",[org])
  await db.query("INSERT INTO projects VALUES ($1,$2,'orders')",[org,project])
  for(const role of ['owner','auditor','reviewer','developer'])
    await db.query("INSERT INTO memberships VALUES ($1,'test',$2,$2)",[org,role])
  const invoke=(name:string,args={},user='owner')=>rpc(url(app),user,name,{org,project,...args})
  const start=async()=> (await invoke('start_run')).run
  assert.equal((await invoke('start_run',{},'developer')).status,403)
  assert.equal((await invoke('start_run',{org:randomUUID()})).status,403)
  assert.equal((await invoke('apply_refund')).error.code,-32602)
  assert.equal((await rpc(url(service),'reader','apply_refund',{})).error.code,-32602)
  const meta=async(method:string)=>await (await fetch(url(app)+'/mcp',{method:'POST',
    headers:{authorization:'Bearer owner','content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:2,method})})).json()
  assert.equal((await meta('initialize')).result.protocolVersion,'2025-06-18')
  assert.deepEqual((await meta('tools/list')).result.tools.map((t:{name:string})=>t.name),
    ['start_run','read_order','request_refund','refund_status'])
  const run=await start()
  const {id:order}=await invoke('read_order',{run})
  assert.ok(order)
  for(let i=0;i<10;i++) await invoke('read_order',{run})
  assert.equal((await invoke('read_order',{run})).stopped,'call_limit')
  const expired=await start()
  await db.query('UPDATE agent_runs SET expires=now() WHERE id=$1',[expired])
  assert.equal((await invoke('read_order',{run:expired})).stopped,'time_limit')
  for(const same of [true,false]){
    const id=await start(),wrong=randomUUID()
    let response
    for(let i=0;i<(same?5:7);i++)
      response=await invoke('request_refund',{run:id,order:same?wrong:randomUUID(),reason:'damaged',amount:75000})
    assert.equal(response.stopped,same?'repeat_limit':'spend_limit')
  }
  const runs=await (await fetch(url(app)+'/v1/organizations/'+org+'/projects/'+project+'/runs',
    {headers:{authorization:'Bearer auditor'}})).json()
  assert.deepEqual(runs.map((r:{state:string})=>r.state).sort(),['call_limit','repeat_limit','spend_limit','time_limit'])
  const decide=(op:string,user='reviewer',extra={},decision='approved')=>fetch(url(app)+'/v1/organizations/'+org+'/projects/'+project+'/refunds/'+op,{
    method:'POST',headers:{authorization:'Bearer '+user,'content-type':'application/json'},body:JSON.stringify({decision,...extra})})
  const request=async()=>{
    const run=await start()
    const {operation}=await invoke('request_refund',{run,order,amount:75000,reason:'damaged'})
    assert.ok(operation)
    assert.equal((await invoke('refund_status',{run,operation})).state,'pending')
    return operation
  }
  const denied=await request()
  assert.equal((await decide(denied,'owner')).status,409)
  assert.equal((await decide(denied,'auditor')).status,403)
  assert.equal((await decide(denied,'reviewer',{amount:100})).status,400)
  assert.equal((await decide(denied,'reviewer',{},'rejected')).status,200)
  assert.equal((await decide(denied)).status,409)
  const approve=async()=>{
    const op=await request()
    assert.deepEqual((await Promise.all([decide(op),decide(op)])).map(r=>r.status).sort(),[200,409])
    return op
  }
  const call:Tool=(n,a)=>rpc(url(service),'worker',n,a)
  const tick=(tool=call)=>processRefund(worker,tool,org)
  const due=async(op:string)=>{await db.query('UPDATE refunds SET due=now() WHERE operation=$1',[op])}
  const verify=async(op:string,state:string,attempt:number,balance=75000)=>{
    const result=await db.query('SELECT state,attempt,balance FROM refunds JOIN store.orders ON order_id=id WHERE operation=$1',[op])
    assert.deepEqual(result.rows,[{state,attempt,balance}])
  }
  const crash=async()=>{
    const child=fork('backend/tests/crash.fixture.ts',[],{execArgv:['--import','tsx'],
      env:{...process.env,TEST_ORG:org,TEST_MCP:url(service)+'/mcp'}})
    assert.equal((await once(child,'exit'))[0],73)
  }
  const stale=await approve()
  await db.query('UPDATE refunds SET expires=now() WHERE operation=$1',[stale])
  await tick()
  await verify(stale,'expired',0)
  const unknown=await approve()
  await tick(async()=>{throw Error('No response')})
  for(let i=0;i<3;i++){await due(unknown);await tick()}
  await verify(unknown,'review',1)
  const revoked=await approve()
  failures=1
  await tick()
  await db.query("DELETE FROM memberships WHERE org_id=$1 AND subject='reviewer'",[org])
  await due(revoked);await tick()
  await verify(revoked,'revoked',1)
  await db.query("INSERT INTO memberships VALUES ($1,'test','reviewer','reviewer')",[org])
  const failed=await approve()
  failures=2
  await crash()
  await due(failed);await tick()
  await verify(failed,'retry',1)
  await due(failed)
  assert.equal((await Promise.all([tick(),tick()])).filter(Boolean).length,1)
  await verify(failed,'failed',2)
  assert.equal(await tick(),false)
  const paid=await approve()
  failures=1
  await tick()
  await due(paid)
  await crash()
  await verify(paid,'checking',2,0)
  await due(paid);await tick()
  await verify(paid,'paid',2,0)
  assert.equal(await tick(),false)
  const args=(await db.query('SELECT org_id AS org,project,customer,order_id AS "order",amount,reason,operation,attempt FROM refunds WHERE operation=$1',[paid])).rows[0]
  args.expires=Date.now()+5000
  assert.equal((await call('apply_refund',args)).result,'paid')
  assert.equal((await call('apply_refund',{...args,amount:1})).result,'denied')
  assert.equal((await db.query("SELECT * FROM store.receipts WHERE order_id=$1 AND result='paid'",[order])).rowCount,1)
  await verify(paid,'paid',2,0)
  console.log('One INR 750 refund after retry, worker crash, lookup and duplicate delivery')
})
