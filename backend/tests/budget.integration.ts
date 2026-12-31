import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {createServer,type ServerResponse} from 'node:http'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {runtimeConnection} from '../src/local-logins.ts'
import {scoped} from '../src/access/tenant.ts'
import {issue} from '../src/access/keys.ts'
import {admit} from '../src/meter.ts'

async function until(check:()=>Promise<boolean>){
  for(let i=0;i<160;i++){
    if(await check()) return
    await wait(75)
  }
  assert.fail('Expected state never reached')
}

test('two gateway processes share one budget and reserve each fallback independently',{timeout:100000},async t=>{
  const pool=new pg.Pool(runtimeConnection(process.env.DATABASE_URL!))
  const org=randomUUID()
  const partial='data: {"provider":"Mock A","text":"partial"}\n\n'
  const complete=partial+'data: [DONE]\n\n'
  const held:ServerResponse[]=[]
  let mode='barrier', primary=0,backup=0
  const mock=createServer((req,res)=>{
    req.resume()
    const second=req.url==='/b/chat'
    if(second) backup++
    else primary++
    res.setHeader('x-attempt-id',req.headers['x-attempt-id'] as string)
    if(mode==='barrier'){held.push(res);return}
    if(mode==='timeout'&&!second) return
    if(mode==='outage'){res.writeHead(503).end();return}
    if(mode==='interrupt'){res.end(partial);return}
    res.setHeader('x-simulated-charge','30000')
    res.end(complete)
  }).listen(0,'127.0.0.1')
  t.after(async()=>{
    mock.close();mock.closeAllConnections()
    await scoped(pool,org,c=>c.query('DELETE FROM organizations WHERE org_id=$1',[org]))
    await pool.end()
  })
  await once(mock,'listening')
  const addr=mock.address()
  assert.ok(addr&&typeof addr!=='string')
  const url='http://127.0.0.1:'+addr.port
  async function start(deadline:number,limits='default'){
    const child=fork('backend/tests/gateway.fixture.ts',[],{execArgv:['--import','tsx'],
      env:{...process.env,TEST_TRAFFIC:limits,MOCK_A:url+'/a',MOCK_B:url+'/b',DEADLINE_MS:String(deadline)}})
    t.after(()=>{child.kill()})
    return (await once(child,'message',{signal:AbortSignal.timeout(20000)}))[0] as string
  }
  const endpoints=await Promise.all([start(40000),start(40000)])
  await scoped(pool,org,async c=>{
    await c.query("INSERT INTO organizations VALUES ($1,'race')",[org])
    await c.query("INSERT INTO memberships VALUES ($1,'exercise','tester','owner')",[org])
  })
  async function setup(cap:number){
    const project=randomUUID()
    const key=await scoped(pool,org,async c=>{
      await c.query("INSERT INTO projects VALUES ($1,$2,'race')",[org,project])
      await c.query("INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,$3)",[org,project,cap])
      return (await issue(c,org,project))!.key
    })
    const path='/organizations/'+org+'/projects/'+project+'/budget'
    const budget=async()=> (await fetch(endpoints[0]+path,{headers:{authorization:'Bearer tester'}})).json()
    const send=(host:string,content='Hello')=>fetch(host+'/chat/completions',{method:'POST',headers:{
      authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content}]})})
    return {budget,send,path,project}
  }
  const race=await setup(500000)
  let denied=0
  const requests=Array.from({length:20},(_,i)=>race.send(endpoints[i%2]).then(r=>{
    if(r.status===402) denied++
    return r.status
  }))
  await until(async()=>held.length+denied===20)
  assert.equal(primary,6)
  assert.equal(backup,0)
  assert.equal(denied,14)
  assert.deepEqual(await race.budget(),{cap:500000,held:480000,spent:0,available:20000,unitsPerINR:10000,pending:[]})
  for(const r of held) r.setHeader('x-simulated-charge','30000').end(complete)
  assert.equal((await Promise.all(requests)).filter(s=>s===200).length,6)
  await until(async()=> (await race.budget()).spent===180000)
  assert.equal((await race.budget()).held,0)
  console.log('20 requests, 6 calls, 14 denied, INR 48 held before release, INR 18 settled')

  // Two more gateway processes with tiny limits share the same Redis bucket.
  const [left,right]=await Promise.all([start(40000,'small'),start(40000,'small')])
  const limited=await setup(500000)
  const first=limited.send(left)
  await until(async()=>held.length===7)
  const limitReason=async(host:string)=>{
    const denied=await limited.send(host)
    assert.equal(denied.status,429)
    return (await denied.json()).error
  }
  assert.equal(await limitReason(right),'project_concurrency_limit')
  // A public FAQ producer also counts toward the shared upstream limit.
  const unrestrictedTokens=await start(40000,'one')
  const capped=await setup(500000)
  const locked=capped.send(left)
  await until(async()=>held.length===8)
  const blocked=await capped.send(unrestrictedTokens,'What is your return policy?')
  assert.equal(blocked.status,429)
  assert.equal((await blocked.json()).error,'project_concurrency_limit')
  held[7].setHeader('x-simulated-charge','30000').end(complete)
  await (await locked).text()
  held[6].setHeader('x-simulated-charge','30000').end(complete)
  await (await first).text()
  mode='normal'
  await wait(100)
  const next=await limited.send(right)
  assert.equal(next.status,200)
  await next.text()
  await wait(100)
  assert.equal(await limitReason(left),'project_token_limit')
  assert.equal(await limitReason(right),'project_request_limit')
  assert.equal(primary,9)

  mode='timeout'
  // Reuse one bounded-lock fixture for the sequential failure cases.
  const fast=await start(1800,'lock')
  const retry=await setup(150000)
  const response=await retry.send(fast)
  assert.equal(response.headers.get('x-attempts'),'2')
  assert.equal(await response.text(),complete)
  await until(async()=> (await retry.budget()).spent===30000)
  const state=await retry.budget()
  assert.equal(state.held,80000)
  assert.equal(state.available,40000)
  const tight=await setup(100000)
  assert.equal((await tight.send(fast)).status,402)
  assert.equal(backup,1)
  assert.equal((await tight.budget()).held,80000)
  mode='interrupt'
  const broken=await setup(150000)
  assert.equal(await (await broken.send(fast)).text(),partial)
  assert.equal(backup,1)
  assert.equal((await broken.budget()).held,80000)
  mode='outage'
  const outage=await setup(150000)
  assert.equal((await outage.send(fast)).status,503)
  assert.equal(backup,2)
  assert.equal((await outage.budget()).held,130000)
  await until(async()=> (await retry.budget()).pending.length===1)
  const [pending]=(await retry.budget()).pending
  assert.equal(pending.provider,'mock-a')
  const reconcile=(actual:number)=>fetch(endpoints[1]+retry.path+'/attempts/'+pending.id+'/resolve',{
    method:'POST',headers:{authorization:'Bearer tester','content-type':'application/json'},
    body:JSON.stringify({actual,evidence:'receipt-42'})})
  for(const amount of [20000,20000,10000]){
    assert.equal((await reconcile(amount)).status,amount===20000?200:409)
  }
  await until(async()=> (await retry.budget()).spent===50000)
  assert.equal((await retry.budget()).available,100000)
  assert.equal((await tight.budget()).held,80000)

  // A lock timeout must reject before dispatch and never leak a hold.
  mode='normal'
  const stalled=await setup(150000)
  const beforeCalls=primary+backup
  await scoped(pool,org,async db=>{
    await db.query('SELECT project FROM budgets WHERE project=$1 FOR UPDATE',[stalled.project])
    const rejected=await stalled.send(fast)
    assert.equal(rejected.status,503)
    assert.equal((await rejected.json()).error,'reservation_unavailable')
  })
  assert.equal(primary+backup,beforeCalls)
  assert.equal((await stalled.budget()).held,0)
  const recovered=await stalled.send(fast)
  assert.equal(recovered.status,200)
  assert.match(await recovered.text(),/\[DONE\]/)
  await until(async()=> (await stalled.budget()).spent===30000)
  assert.equal(primary+backup,beforeCalls+1)
  assert.equal((await stalled.budget()).held,0)

  // Force a real PostgreSQL lock timeout on the first receipt write. Release
  // the blocker when that transaction rolls back and let the retry succeed.
  const writer=new pg.Pool({...runtimeConnection(process.env.DATABASE_URL!),lock_timeout:500})
  t.after(()=>writer.end())
  const scope={org,projectId:stalled.project}
  const attempt=await admit(writer,scope,randomUUID(),0,5000)
  assert.ok(attempt)
  const headers=new Headers({'x-attempt-id':attempt.id,'x-simulated-charge':'20000'})
  let saved!:Promise<void>
  await scoped(pool,org,async db=>{
    await db.query('SELECT id FROM attempts WHERE id=$1 FOR UPDATE',[attempt.id])
    const released=once(writer,'release',{signal:AbortSignal.timeout(5000)})
    saved=attempt.confirm(headers)
    void saved.catch(()=>{}) // Observe rejection below after the lock is released.
    await released
    assert.equal((await db.query('SELECT actual FROM attempts WHERE id=$1',[attempt.id])).rows[0].actual,null)
  })
  await saved
  await attempt.confirm(headers)
  await until(async()=> (await stalled.budget()).spent===50000)
  assert.equal((await stalled.budget()).held,0)
})
