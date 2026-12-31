import {createClient} from 'redis'
import {permit} from '../src/routing/circuit.ts'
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

async function until(check:()=>Promise<boolean>){
  for(let i=0;i<150;i++){
    if(await check()) return
    await wait(50)
  }
  assert.fail('Expected state never reached')
}

test('two gateways share circuit state and settle late receipts without mixing streams',{timeout:90000},async t=>{
  const pool=new pg.Pool(runtimeConnection(process.env.DATABASE_URL!))
  const organizations=[randomUUID(),randomUUID()]
  const project=randomUUID()
  const answer=(name:string)=>'data: '+JSON.stringify({provider:name,text:name})+'\n\ndata: [DONE]\n\n'
  let mode='busy',primary=0,backup=0
  const held:ServerResponse[]=[]
  const mock=createServer((req,res)=>{
    req.resume()
    res.setHeader('x-attempt-id',req.headers['x-attempt-id'] as string)
    res.setHeader('x-simulated-charge','0')
    if(req.url==='/b/chat'){
      backup++
      res.setHeader('x-simulated-charge','30000')
      res.end(answer('B'))
      return
    }
    primary++
    if(mode==='busy'){res.writeHead(429,{'retry-after':'1'}).end();return}
    if(mode==='hold'){held.push(res);return}
    if(mode==='bad'){res.writeHead(400).end();return}
    if(mode==='down'){res.writeHead(503).end();return}
    if(mode==='partial'){res.end(answer('A').split('data: [DONE]')[0]);return}
    if(mode==='late'){
      res.setHeader('x-simulated-charge','20000')
      held.push(res)
      return
    }
    res.end(answer('A'))

  }).listen(0,'127.0.0.1')
  t.after(async()=>{
    mock.close();mock.closeAllConnections()
    for(const org of organizations) await scoped(pool,org,c=>c.query('DELETE FROM organizations WHERE org_id=$1',[org]))
    await pool.end()
  })
  await once(mock,'listening')
  const addr=mock.address()
  assert.ok(addr&&typeof addr!=='string')
  const url='http://127.0.0.1:'+addr.port
  async function gateway(){
    const child=fork('backend/tests/gateway.fixture.ts',[],{execArgv:['--import','tsx'],
      env:{...process.env,MOCK_A:url+'/a',MOCK_B:url+'/b',DEADLINE_MS:'4000'}})
    t.after(()=>{child.kill()})
    return (await once(child,'message',{signal:AbortSignal.timeout(30000)}))[0] as string
  }
  const hosts=await Promise.all([gateway(),gateway()])
  const [a,b]=await Promise.all(organizations.map(org=>scoped(pool,org,async c=>{
    await c.query("INSERT INTO organizations VALUES ($1,'faq')",[org])
    await c.query("INSERT INTO memberships VALUES ($1,'exercise','owner','owner')",[org])
    await c.query("INSERT INTO projects VALUES ($1,$2,'faq')",[org,project])
    await c.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,5000000)',[org,project])
    return (await issue(c,org,project))!.key
  })))
  const send=async(i=0,key=a)=>{
    const r=await fetch(hosts[i]+'/chat/completions',{method:'POST',headers:{
      authorization:'Bearer '+key,'content-type':'application/json'},
      body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'Hello'}]})})
    return {text:await r.text(),attempts:r.headers.get('x-attempts'),status:r.status}
  }
  assert.deepEqual(await send(),{text:answer('B'),attempts:'2',status:200})
  mode='normal'
  assert.deepEqual(await send(1),{text:answer('B'),attempts:'1',status:200})
  assert.equal(primary,1)
  assert.equal((await send(1,b)).text,answer('A'))
  await wait(1100)
  mode='hold'
  const probe=send()
  await until(async()=>held.length===1)
  assert.equal((await send(1)).text,answer('B'))
  assert.equal(primary,3)
  held[0].end(answer('A'))
  assert.equal((await probe).text,answer('A'))
  mode='normal'
  assert.equal((await send(1)).text,answer('A'))
  mode='bad'
  assert.equal((await send()).status,503)
  mode='partial'
  assert.equal((await send()).text,answer('A').split('data: [DONE]')[0])
  assert.equal(backup,3)
  mode='normal'
  assert.equal((await send()).text,answer('A'))
  mode='down'
  for(let i=0;i<4;i++) assert.equal((await send(i%2)).attempts,'2')
  const before=primary
  assert.equal((await send(1)).attempts,'1')
  assert.equal(primary,before)
  mode='late'
  assert.deepEqual(await send(0,b),{text:answer('B'),attempts:'2',status:200})
  const ledger=()=>scoped(pool,organizations[1],async c=>(await c.query('SELECT held,spent FROM budgets')).rows[0])
  assert.ok((await ledger()).held>=80000)
  held[1].end(answer('A'))
  await until(async()=> (await ledger()).spent===50000)
  assert.equal((await ledger()).held,0)
  console.log('One recovery probe, one backup, late receipt settled to INR 5')

  // Lock the receipt row only after the gateway has reserved its maximum.
  mode='hold'
  const backupBefore=backup
  const pending=fetch(hosts[0]+'/chat/completions',{method:'POST',headers:{
    authorization:'Bearer '+b,'content-type':'application/json'},
    body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'Hello'}]})})
  await until(async()=>held.length===3)
  const reader=await scoped(pool,organizations[1],async db=>{
    const locked=await db.query('SELECT id FROM attempts WHERE actual IS NULL FOR UPDATE')
    assert.equal(locked.rowCount,1)
    held[2].end(answer('A'))
    const response=await pending
    const stream=response.body!.pipeThrough(new TextDecoderStream()).getReader()
    const first=await stream.read()
    assert.match(first.value??'',/"provider":"A"/)
    assert.equal(response.headers.get('x-attempts'),'1')
    return {stream,first:first.value}
  })
  let full=reader.first??''
  for(;;){
    const part=await reader.stream.read()
    if(part.done) break
    full+=part.value
  }
  assert.equal(full,answer('A'))
  assert.equal(backup,backupBefore)
  await until(async()=> (await ledger()).held===0)
  assert.equal((await ledger()).spent,50000)
})

test('stale completions cannot close a tripped circuit or steal a recovery probe',async t=>{
  const redis=createClient({url:process.env.REDIS_URL,disableOfflineQueue:true})
  await redis.connect()
  t.after(()=>redis.destroy())
  const org=randomUUID()
  const take=()=>permit(redis,org,0,5000)
  const earlier=await take(),later=await take()
  assert.ok(earlier&&later)
  await later(200)
  assert.equal(await earlier('ok'),0)
  assert.equal(await take(),undefined)
  await wait(250)
  const probes=(await Promise.all(Array.from({length:16},take))).filter(p=>!!p)
  assert.equal(probes.length,1)
  await probes[0]('failed')
  assert.equal(await take(),undefined)
  assert.ok(await permit(redis,org,1,5000))
})
