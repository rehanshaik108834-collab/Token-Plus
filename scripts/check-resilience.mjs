// Never stop dependencies in the development or release project.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'

assert.equal(process.env.COMPOSE_PROJECT_NAME,'tp-resilience')
const docker=(...args)=>execFileSync('docker',args,{timeout:90000,encoding:'utf8'}).trim()
const compose=(...args)=>docker('compose',...args)
const config=JSON.parse(compose('config','--format','json'))
assert.equal(config.name,'tp-resilience')
assert.equal(compose('port','gateway','4100'),'127.0.0.1:4230')
const ids={}
for(const name of ['db','redis','mock-a','mock-b','gateway','worker','orders']){
  const id=compose('ps','-q',name)
  assert.match(id,/^[a-f0-9]{64}$/)
  assert.equal(docker('inspect','-f','{{.Name}}',id),'/tp-resilience-'+name+'-1')
  ids[name]=id
}
const inspect=(name,field)=>docker('inspect','-f',field,ids[name])
const env=JSON.parse(inspect('gateway','{{json .Config.Env}}'))
for(const item of ['MOCK_A=http://mock-a:4101','MOCK_B=http://mock-b:4101','REDIS_URL=redis://redis:6379',
  'DATABASE_URL=postgres://tp_gateway@db:5432/tokenplus','DEADLINE_MS=30000']) assert.ok(env.includes(item))
const gatewayStart=inspect('gateway','{{.State.StartedAt}}')
const ordersStart=inspect('orders','{{.State.StartedAt}}')
function ordersReady(status){
  const result=docker('exec',ids.gateway,'node','-e',
    "fetch('http://orders:4110/ready',{signal:AbortSignal.timeout(6000)}).then(async r=>console.log(r.status,(await r.json()).ready))")
  assert.equal(result,status+' '+(status===200))
  assert.equal(inspect('orders','{{.State.StartedAt}}'),ordersStart)
}
const stopped=new Set()
function stop(name){
  stopped.add(name)
  docker('stop',ids[name])
}
function start(name){
  docker('start',ids[name])
  stopped.delete(name)
}
const sql=query=>compose('exec','-T','db','psql','-U','demo','-d','tokenplus','-Atq','-v','ON_ERROR_STOP=1','-c',query)
const api=(path,options={})=>fetch('http://127.0.0.1:4230'+path,{signal:AbortSignal.timeout(35000),...options})
async function until(label,test){
  const end=Date.now()+45000
  do{
    if(await test()) return
    await wait(350)
  }while(Date.now()<end)
  assert.fail('Timed out waiting for '+label)
}
async function readiness(status){
  await until('ready '+status,async()=> (await api('/ready')).status===status)
  assert.equal((await api('/health')).status,200)
}
await readiness(200)
const demo=()=>api('/v1/demo',{method:'POST'})
const session=await demo()
assert.equal(session.status,200)
const {org,key}=await session.json()
assert.match(org,/^[0-9a-f-]{36}$/)
const chat=()=>api('/v1/chat/completions',{method:'POST',
  headers:{authorization:'Bearer '+key,'content-type':'application/json','cache-control':'no-store'},
  body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'Where is my order?'}]})})
async function denied(response,status,error){
  assert.equal(response.status,status)
  assert.equal((await response.json()).error,error)
}
async function streamed(response,provider){
  assert.equal(response.status,200)
  const body=await response.text()
  assert.ok(body.includes('Mock '+provider))
  assert.ok(!body.includes(provider==='A'?'Mock B':'Mock A'))
  assert.equal(body.split('[DONE]').length,2)
}
async function ledger(held,spent,attempts,processed,unknown){
  const expected=[held,spent,attempts,processed,unknown].join('|')
  let actual
  await until('ledger '+expected,()=>{
    actual=sql(`SELECT b.held,b.spent,count(a.id),count(*) FILTER(WHERE a.processed),
        count(*) FILTER(WHERE a.actual IS NULL)
      FROM budgets b JOIN attempts a ON a.org_id=b.org_id AND a.project=b.project
      WHERE b.org_id='${org}' GROUP BY b.project,b.held,b.spent,b.cap
      HAVING b.held=coalesce(sum(a.maximum) FILTER(WHERE NOT a.processed),0)
        AND b.spent=coalesce(sum(a.actual) FILTER(WHERE a.processed),0)
        AND b.spent+b.held<=b.cap`)
    return actual===expected
  })
  console.log('held|spent|attempts|settled|unknown',actual)
}
try{
  stop('worker')
  const active=await chat()
  assert.equal(active.status,200)
  // Fetch resolves after the first SSE bytes. Keep reading while Redis stops.
  let finished=false
  const completion=streamed(active,'A').finally(()=>{finished=true})
  completion.catch(()=>{})
  stop('redis')
  await readiness(503)
  assert.equal(finished,false,'Redis must go offline before stream completion')
  await denied(await chat(),503,'traffic_check_unavailable')
  await denied(await demo(),503,'demo_unavailable')
  await completion
  await ledger(80000,0,1,0,0)
  start('redis')
  await readiness(200)
  console.log('Redis recovered. Existing stream completed, new work blocked without a new attempt.')

  ordersReady(200)
  stop('db')
  await readiness(503)
  ordersReady(503)
  await denied(await chat(),503,'key_verification_unavailable')
  start('db')
  await readiness(200)
  ordersReady(200)
  await ledger(80000,0,1,0,0)
  start('worker')
  await ledger(0,30000,1,1,0)
  stop('worker')
  start('worker')
  console.log('PostgreSQL retained the receipt. Settlement resumed after worker restart.')

  stop('mock-a')
  await streamed(await chat(),'B')
  await ledger(80000,60000,3,2,1)
  stop('mock-b')
  await denied(await chat(),503,'providers_unavailable')
  await ledger(210000,60000,5,2,3)
  for(const name of ['mock-a','mock-b']){
    start(name)
    await until(name+' listening',async()=> {
      try{
        docker('exec',ids.gateway,'node','-e',`fetch('http://${name}:4101/').then(r=>process.exit(r.status===404?0:1)).catch(()=>process.exit(1))`)
        return true
      }catch{return false}
    })
  }
  await streamed(await chat(),'A')
  await ledger(210000,90000,6,3,3)
  sql(`UPDATE budgets SET cap=300000 WHERE org_id='${org}'`)
  await denied(await chat(),402,'budget_exhausted')
  await ledger(210000,90000,6,3,3)
  assert.equal(inspect('gateway','{{.State.StartedAt}}'),gatewayStart)
  ordersReady(200)
  console.log('Backup, total outage, recovery and strict budget cap verified without gateway restart.')
}finally{
  for(const name of stopped){
    try{start(name)}catch{console.error('Restore failed:',name);process.exitCode=1}
  }
  await readiness(200)
  sql(`DELETE FROM organizations WHERE org_id='${org}' AND demo_until IS NOT NULL`)
}
