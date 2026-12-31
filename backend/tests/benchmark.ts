// Run only inside the disposable rehearsal network.
import {randomUUID} from 'node:crypto'
import {cpus} from 'node:os'
import {readFile} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
import pg from 'pg'
import {scoped} from '../src/access/tenant.ts'
import {issue} from '../src/access/keys.ts'
import {runtimeConnection} from '../src/local-logins.ts'

assert.equal(process.env.TP_BENCH,'local')
const pool=new pg.Pool(runtimeConnection(process.env.DATABASE_URL!))
const tenants=Array.from({length:10},()=>({org:randomUUID(),project:randomUUID()}))
const keys:string[]=[]
const body=JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'What is your return policy?'}]})
const direct='http://mock-a:4101/chat',proxy='http://gateway:4100/v1/chat/completions'
const p95=(values:number[])=>values.sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1]
const steady=process.env.TP_STEADY_RPS==='40'
assert.ok(!process.env.TP_STEADY_RPS||steady,'Use 40 requests/s or leave TP_STEADY_RPS unset')
class Shed extends Error {}
async function stream(path:string,i:number,mode='uncached'){
  const start=performance.now()
  const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json',
    ...(mode==='cache'?{}:{'Cache-Control':'no-store'}),
    ...(path===proxy?{authorization:'Bearer '+keys[i%10]}:{})},body,signal:AbortSignal.timeout(15000)})
  if(mode==='surge'&&r.status===503){
    const reason=await r.json()
    assert.ok(['gateway_busy','admission_timeout'].includes(reason.error))
    assert.equal(reason.id,r.headers.get('x-request-id'))
    assert.equal(r.headers.get('retry-after'),'1')
    throw new Shed(reason.error)
  }
  if(r.status!==200) throw Error('HTTP '+r.status+' '+(await r.text()).slice(0,120))
  if(path===proxy&&mode!=='cache') assert.equal(r.headers.get('x-faq-cache'),'bypass')
  let first=0,done=false,buffer='',text=''
  for await(const part of r.body!.pipeThrough(new TextDecoderStream())){
    buffer+=part
    const frames=buffer.split('\n\n')
    buffer=frames.pop()!
    for(const frame of frames){
      if(!frame.startsWith('data: ')) continue
      if(frame==='data: [DONE]'){done=true;continue}
      const event=JSON.parse(frame.slice(6))
      assert.equal(event.provider,'Mock A')
      if(!event.text?.trim()) continue
      if(!first) first=performance.now()-start
      text+=event.text
    }
    if(mode==='slow') await wait(80)
  }
  assert.ok(done&&first&&text.includes('30 days'))
  return {first,lag:0,hit:r.headers.get('x-faq-cache')==='hit',id:r.headers.get('x-request-id')}
}

async function batch(path:string,n=100,mode='uncached'){
  if(process.env.TP_BACK_TO_BACK!=='1') await wait(1500)
  const startedAt=Date.now()
  const start=performance.now()
  const spaced=steady&&n===100
  const results=await Promise.allSettled(Array.from({length:n},(_,i)=>spaced?scheduled(i):stream(path,i,mode)))
  async function scheduled(i:number){
    // Schedule from the original clock, independent of when responses finish.
    const due=start+i*25
    if(due>performance.now()) await wait(due-performance.now())
    const lag=Math.max(0,performance.now()-due)
    return {...await stream(path,i,mode),lag}
  }
  const seconds=(performance.now()-start)/1000
  const ok=results.flatMap(r=>r.status==='fulfilled'?[r.value]:[])
  const row={path:path===proxy?'gateway':'direct',mode,startedAt,n,errors:n-ok.length,
    ...(spaced?{targetRps:40,launchLagP95ms:+p95(ok.map(r=>r.lag))?.toFixed(2),
      scheduledP95ms:+p95(ok.map(r=>r.first+r.lag))?.toFixed(2)}:{}),
    p95ms:+p95(ok.map(r=>r.first))?.toFixed(2),seconds:+seconds.toFixed(3),rps:+(ok.length/seconds).toFixed(2),
    hits:ok.filter(r=>r.hit).length,clientRSSMiB:Math.round(process.memoryUsage().rss/1048576)}
  console.log(JSON.stringify(row))
  if(row.errors){
    const failures:Record<string,number>={}
    for(const r of results) if(r.status==='rejected'){
      const code=String(r.reason?.message).match(/^HTTP \d+.*?"error":"([a-z_]+)"/)?.[1]??'other'
      failures[code]=(failures[code]??0)+1
    }
    console.log(JSON.stringify({failures}))
    throw Error('Incomplete batch')
  }
  if(path===proxy&&n===100){
    let steps:{event:string;ms:number}[][]=[]
    for(let attempt=0;attempt<20;attempt++){
      await wait(100)
      const events=await Promise.all(tenants.map(({org})=>scoped(pool,org,async db=>
      (await db.query('SELECT events FROM request_history WHERE id=ANY($1::uuid[])',[ok.map(r=>r.id)])).rows)))
      steps=events.flat().map(r=>r.events)
      if(steps.length===n) break
    }
    assert.equal(steps.length,n)
    // A delivered answer alone does not prove the provider receipt was saved.
    const receipts=(await Promise.all(tenants.map(({org})=>scoped(pool,org,async db=>
      (await db.query('SELECT request_id,provider,actual FROM attempts WHERE request_id=ANY($1::uuid[])',
        [ok.map(r=>r.id)])).rows)))).flat()
    assert.equal(receipts.length,n)
    assert.equal(new Set(receipts.map(r=>r.request_id)).size,n)
    assert.equal(receipts.filter(r=>r.provider==='mock-a'&&r.actual===30000).length,n,'unconfirmed charges')
    const timing=(label:string,from?:string)=>p95(steps.map(es=>{
      const time=(key:string)=>{
        const event=es.find(e=>e.event===key)
        assert.ok(event,'missing milestone '+key)
        return event.ms
      }
      return time(label)-(from?time(from):0)
    }))
    console.log(JSON.stringify({traces:steps.length,receipts:receipts.length,auth:timing('key verified'),hold:timing('Mock A reserved'),first:timing('Mock A first output'),
      stageP95ms:{
        beforeLookup:timing('key lookup','admission started'),
        afterVerification:timing('request admitted','key verified'),
        totalAdmission:timing('request admitted','admission started'),
        keyWait:timing('key connection','key lookup'),keyTx:timing('key verified','key connection'),
        limits:timing('limits checked','limits started'),circuit:timing('Mock A reserving','Mock A circuit check'),
        holdWait:timing('Mock A connection','Mock A reserving'),holdTx:timing('Mock A reserved','Mock A connection'),
        headers:timing('Mock A headers','Mock A reserved'),receipt:timing('Mock A receipt finished','Mock A headers')
      },clientCgroupMiB:Math.round(Number(await readFile('/sys/fs/cgroup/memory.current','utf8'))/1048576)}))
  }
  return row
}
try{
  console.log(JSON.stringify({cpu:cpus()[0].model,node:process.version,body,backToBack:process.env.TP_BACK_TO_BACK==='1'}))
  for(const {org,project} of tenants){
    keys.push(await scoped(pool,org,async db=>{
      await db.query("INSERT INTO organizations VALUES ($1,'Warm streams')",[org])
      await db.query("INSERT INTO projects VALUES ($1,$2,'Load')",[org,project])
      await db.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,5000000)',[org,project])
      return (await issue(db,org,project))!.key
    }))
  }
  if(process.env.TP_SURGE==='1') await surge()
  else await compare()
}finally{
  await wait(500)
  for(const {org} of tenants) await scoped(pool,org,db=>db.query('DELETE FROM organizations WHERE org_id=$1',[org]))
  await pool.end()
}

async function compare(){
  await batch(direct)
  await batch(proxy)
  for(let i=0;i<3;i++){
    const a=await batch(i%2?proxy:direct)
    const b=await batch(i%2?direct:proxy)
    console.log(JSON.stringify({run:i+1,deltaMs:+((i%2?1:-1)*(a.p95ms-b.p95ms)).toFixed(2)}))
  }
  await batch(proxy,10,'slow')
  await batch(proxy,10,'cache')
  assert.equal((await batch(proxy,10,'cache')).hits,10)
  // Each project made 40 uncached calls, one slow call and one cache fill.
  for(let poll=0;poll<60;poll++){
    const balances=await Promise.all(tenants.map(({org})=>scoped(pool,org,async db=>
      (await db.query('SELECT spent,held FROM budgets')).rows[0])))
    if(balances.every(b=>b.spent===42*30000&&b.held===0)){
      console.log(JSON.stringify({settledProjects:balances.length,chargesPerProject:42,held:0}))
      break
    }
    assert.ok(poll<59,'incorrect final balances or settlement backlog')
    await wait(250)
  }
}

async function surge(){
  const results=await Promise.allSettled(Array.from({length:200},(_,i)=>stream(proxy,i,'surge')))
  const accepted=tenants.map(()=>new Set<string>())
  const rejected={gateway_busy:0,admission_timeout:0}
  function record(i:number,id:string|null){
    assert.ok(id)
    const ids=accepted[i%tenants.length]
    assert.ok(!ids.has(id))
    ids.add(id)
  }
  for(const [i,r] of results.entries()){
    if(r.status==='fulfilled') record(i,r.value.id)
    else if(r.reason instanceof Shed) rejected[r.reason.message as keyof typeof rejected]++
    else throw r.reason
  }
  const completed=accepted.reduce((sum,ids)=>sum+ids.size,0)
  assert.ok(completed>0&&completed<200,'Expected both service and load shedding')
  const recovery=await Promise.all(tenants.map((_,i)=>stream(proxy,i)))
  recovery.forEach((r,i)=>record(i,r.id))
  for(let poll=0;poll<60;poll++){
    const settled=await Promise.all(tenants.map(({org},i)=>scoped(pool,org,async db=>{
      const {rows}=await db.query('SELECT request_id,actual,processed FROM attempts')
      assert.deepEqual(rows.map(row=>row.request_id).sort(),[...accepted[i]].sort())
      const balance=(await db.query('SELECT spent,held FROM budgets')).rows[0]
      return rows.every(r=>r.processed&&r.actual===30000)&&balance.held===0&&balance.spent===rows.length*30000
    })))
    if(settled.every(Boolean)){
      console.log(JSON.stringify({burst:200,completed,...rejected,recovery:recovery.length,
        verifiedCharges:completed+recovery.length,held:0}))
      return
    }
    await wait(250)
  }
  assert.fail('Outstanding surge charges')
}
