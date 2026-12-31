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
async function stream(path:string,i:number,mode='uncached'){
  const start=performance.now()
  const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json',
    ...(mode==='cache'?{}:{'Cache-Control':'no-store'}),
    ...(path===proxy?{authorization:'Bearer '+keys[i%10]}:{})},body,signal:AbortSignal.timeout(15000)})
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
}finally{
  await wait(500)
  for(const {org} of tenants) await scoped(pool,org,db=>db.query('DELETE FROM organizations WHERE org_id=$1',[org]))
  await pool.end()
}
