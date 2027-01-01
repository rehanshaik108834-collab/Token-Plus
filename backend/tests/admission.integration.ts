import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createServer,type ServerResponse} from 'node:http'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {createClient} from 'redis'
import {gateway} from '../src/app.ts'
import {startMetrics} from '../src/telemetry.ts'
import {runtimeConnection} from '../src/local-logins.ts'
import {AdmissionQueue} from '../src/access/admission.ts'
import {issue} from '../src/access/keys.ts'
import {scoped} from '../src/access/tenant.ts'
import {chatLimit,counterKey} from '../src/access/traffic.ts'

async function until(check:()=>boolean|Promise<boolean>){
  for(let i=0;i<200;i++){
    if(await check()) return
    await wait(25)
  }
  assert.fail('Expected queue or balance state never reached')
}

test('overload isolates tenants and rejects work before spending', {timeout:60000},async t=>{
  const pool=new pg.Pool(runtimeConnection(process.env.DATABASE_URL!))
  const redis=createClient({url:process.env.REDIS_URL,disableOfflineQueue:true})
  await redis.connect()
  const project=randomUUID()
  const orgs=[randomUUID(),randomUUID()]
  const gates={
    keys:new AdmissionQueue({active:1,waiting:1,tenantActive:1,tenantWaiting:1}),
    requests:new AdmissionQueue({active:2,waiting:2,tenantActive:1,tenantWaiting:1}),
    waitMs:5000
  }
  let calls=0,held:ServerResponse|undefined
  const answer='data: {"provider":"Mock A","text":"Answer"}\n\ndata: [DONE]\n\n'
  const mock=createServer((req,res)=>{
    req.resume()
    res.setHeader('x-attempt-id',String(req.headers['x-attempt-id']))
    res.setHeader('x-simulated-charge','30000')
    if(++calls===1) held=res
    else res.end(answer)
  }).listen(0,'127.0.0.1')
  await once(mock,'listening')
  const addr=mock.address()
  assert.ok(addr&&typeof addr!=='string')
  const url='http://127.0.0.1:'+addr.port
  const stopMetrics=startMetrics()
  t.after(()=>stopMetrics())
  const server=gateway([url,url],40000,async()=>true,
    {pool,redis,allowChat:chatLimit(redis)},gates).listen(0,'127.0.0.1')
  t.after(async()=>{
    for(const s of [server,mock]){s.close();s.closeAllConnections()}
    redis.destroy()
    for(const org of orgs) await scoped(pool,org,c=>c.query('DELETE FROM organizations WHERE org_id=$1',[org]))
    await pool.end()
  })
  await once(server,'listening')
  const address=server.address()
  assert.ok(address&&typeof address!=='string')
  const base='http://127.0.0.1:'+address.port
  const [a,b]=await Promise.all(orgs.map(org=>scoped(pool,org,async db=>{
    await db.query("INSERT INTO organizations VALUES ($1,'Admission')",[org])
    await db.query("INSERT INTO projects VALUES ($1,$2,'Burst')",[org,project])
    await db.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,500000)',[org,project])
    return {chat:(await issue(db,org,project))!,meal:(await issue(db,org,project,'meals'))!}
  })))
  const send=(key:string,meal=false,signal?:AbortSignal)=>fetch(base+(meal?'/v1/meals/drafts':'/v1/chat/completions'),{
    method:'POST',signal,headers:{authorization:'Bearer '+key,'content-type':'application/json','cache-control':'no-store'},
    body:JSON.stringify(meal?{description:'rice'}:{model:'support',stream:true,messages:[{role:'user',content:'Hello'}]})
  })
  const denied=async(response:Response,status:number,reason:string)=>{
    assert.equal(response.status,status)
    assert.equal(response.headers.get('retry-after'),'1')
    const body=await response.json()
    assert.equal(body.error,reason)
    assert.equal(body.id,response.headers.get('x-request-id'))
  }
  const ledger=(org:string)=>scoped(pool,org,async db=>(await db.query(
    'SELECT spent,held,(SELECT count(*)::int FROM attempts) AS attempts FROM budgets')).rows[0])

  const first=send(a.chat.key)
  await until(()=>!!held)
  const queued=send(a.meal.key,true)
  await until(()=>gates.requests.size.waiting===1)
  await denied(await send(a.chat.key),429,'tenant_queue_full')
  assert.equal((await fetch(base+'/ready')).status,200)
  assert.equal(await (await send(b.chat.key)).text(),answer)
  assert.equal(calls,2)
  assert.deepEqual(await ledger(orgs[0]),{spent:0,held:80000,attempts:1})
  // A key revoked while waiting must never reach Redis or the provider.
  await scoped(pool,orgs[0],db=>db.query('UPDATE virtual_keys SET revoked_at=now() WHERE id=$1',[a.meal.id]))
  held!.end(answer)
  assert.equal(await (await first).text(),answer)
  assert.equal((await queued).status,401)
  await until(()=>gates.requests.size.active===0)

  // Pin the one verification slot to test the global bound independently.
  const block=await gates.keys.enter('anonymous',Date.now()+5000,new AbortController().signal)
  assert.ok(typeof block==='object')
  const ctrl=new AbortController()
  const disconnected=send(a.chat.key,false,ctrl.signal)
  await until(()=>gates.keys.size.waiting===1)
  await denied(await send(b.chat.key),503,'gateway_busy')
  ctrl.abort()
  await assert.rejects(disconnected,{name:'AbortError'})
  await until(()=>gates.keys.size.waiting===0)
  gates.waitMs=75
  await denied(await send(a.chat.key),503,'admission_timeout')
  block.release()
  assert.equal(calls,2)
  for(const org of orgs){
    await until(async()=> (await ledger(org)).held===0)
    assert.deepEqual(await ledger(org),{spent:30000,held:0,attempts:1})
    assert.equal(await redis.get(counterKey({org,projectId:project})),'1')
  }
  gates.waitMs=5000
  assert.equal(await (await send(a.chat.key)).text(),answer)
  await until(async()=> (await ledger(orgs[0])).spent===60000)
  assert.equal(calls,3)
  // Hold verification so we can observe the real middleware's queue grouping.
  gates.keys=new AdmissionQueue({active:1,waiting:5,tenantActive:1,tenantWaiting:5})
  const pinned=await gates.keys.enter('anonymous',Date.now()+5000,new AbortController().signal)
  assert.ok(typeof pinned==='object')
  const cancel=new AbortController()
  const queuedKeys=[a.chat.key,a.chat.key,b.chat.key,'invalid-a','invalid-b']
  const pending=queuedKeys.map(key=>assert.rejects(send(key,false,cancel.signal),{name:'AbortError'}))
  try{
    await until(()=>gates.keys.size.waiting===5)
    assert.equal(gates.keys.size.lines,3,'Two known organizations and one unknown line')
  }finally{
    cancel.abort()
    await Promise.all(pending)
    await until(()=>gates.keys.size.waiting===0)
    pinned.release()
  }
  // A recent scheduling hint must never authorize a revoked key.
  await scoped(pool,orgs[1],db=>db.query('UPDATE virtual_keys SET revoked_at=now() WHERE id=$1',[b.chat.id]))
  assert.equal((await send(b.chat.key)).status,401)
  assert.deepEqual(await ledger(orgs[1]),{spent:30000,held:0,attempts:1})
  assert.equal(calls,3)
  for(const gate of [gates.keys,gates.requests]) assert.deepEqual(gate.size,{active:0,waiting:0,lines:0})
  const metrics=await (await fetch('http://127.0.0.1:9464/metrics')).text()
  const rejected=metrics.split('\n').filter(line=>line.startsWith('tp_admission_rejections'))
  assert.equal(rejected.length,3)
  for(const reason of ['tenant_queue_full','gateway_busy','admission_timeout']){
    assert.ok(rejected.some(line=>line.includes('reason="'+reason+'"')&&line.endsWith(' 1')))
  }
  for(const org of orgs) assert.ok(!metrics.includes(org))
})
