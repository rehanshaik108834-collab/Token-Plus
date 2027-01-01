import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {request} from 'node:https'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {issue} from '../src/access/keys.ts'
import {scoped} from '../src/access/tenant.ts'
import {runtimeConnection} from '../src/local-logins.ts'

assert.equal(process.env.TP_BENCH,'tp-drill10')
assert.equal(process.env.TP_LOCAL_SERVICE,'gateway')
const ca=Buffer.from(process.env.TP_EDGE_CA!,'base64')
const pool=new pg.Pool(runtimeConnection(process.env.DATABASE_URL!))
const body=JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'What is your return policy?'}]})
const round=(n:number)=>Number(n.toFixed(2))
class AdmissionTimeout extends Error {
  constructor(readonly id:string){ super('HTTP 503 admission_timeout') }
}
function latency(values:number[]){
  values.sort((a,b)=>a-b)
  const percentile=(p:number)=>round(values[Math.ceil(p*values.length)-1])
  return {mean:round(values.reduce((a,b)=>a+b,0)/values.length),p95:percentile(.95),p99:percentile(.99)}
}
async function chat(key:string){
  const start=performance.now()
  const res=await new Promise<import('node:http').IncomingMessage>((resolve,reject)=>{
    const req=request({hostname:'edge',servername:'localhost',ca,method:'POST',path:'/v1/chat/completions',
      signal:AbortSignal.timeout(15000),headers:{Host:'localhost',Authorization:'Bearer '+key,
        'Cache-Control':'no-store','Content-Type':'application/json'}},resolve)
    req.on('error',reject)
    req.end(body)
  })
  let first=0,data='',text='',done=false
  res.setEncoding('utf8')
  for await(const part of res){
    data+=part
    if(res.statusCode!==200) continue
    const frames=data.split('\n\n')
    data=frames.pop()!
    for(const frame of frames){
      assert.ok(!done&&frame.startsWith('data: '))
      if(frame==='data: [DONE]'){done=true;continue}
      const event=JSON.parse(frame.slice(6))
      assert.equal(event.provider,'Mock A')
      if(!first&&event.text.trim()) first=performance.now()-start
      text+=event.text
    }
  }
  const id=res.headers['x-request-id']
  if(res.statusCode===503&&typeof id==='string'&&res.headers['retry-after']==='1'){
    const denial=JSON.parse(data)
    if(denial.error==='admission_timeout'&&denial.id===id) throw new AdmissionTimeout(id)
  }
  if(res.statusCode!==200) throw Error('HTTP '+res.statusCode+' '+(data.match(/"error":"([a-z_]+)"/)?.[1]??'unknown'))
  assert.ok(typeof id==='string'&&first&&text.includes('30 days')&&done&&!data)
  assert.equal(res.headers['x-faq-cache'],'bypass')
  return {id,first,full:performance.now()-start}
}

async function run(label:string,lanes:number[],cycles:number,scheduled=false){
  const pressure=label==='pressure'
  const tenants=lanes.map(()=>({org:randomUUID(),project:randomUUID(),key:'',denied:[] as string[],
    results:[] as Awaited<ReturnType<typeof chat>>[],errors:[] as string[]}))
  try{
    for(const t of tenants) t.key=await scoped(pool,t.org,async db=>{
      await db.query("INSERT INTO organizations VALUES ($1,'Scale exercise')",[t.org])
      await db.query("INSERT INTO projects VALUES ($1,$2,'Synthetic')",[t.org,t.project])
      await db.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,5000000)',[t.org,t.project])
      return (await issue(db,t.org,t.project))!.key
    })
    // Give each key one verified request before the fixed-rate experiment.
    const warm=scheduled?await Promise.all(tenants.map(t=>chat(t.key))):[]
    await wait(500)
    const start=Date.now()
    const lag:number[]=[]
    async function send(t:typeof tenants[number],due?:number){
        if(due!==undefined){
          await wait(Math.max(0,due-Date.now()))
          lag.push(Math.max(0,Date.now()-due))
        }
        try{t.results.push(await chat(t.key))}
        catch(error){
          if(process.env.TP_COUNT_TIMEOUTS==='1'&&error instanceof AdmissionTimeout) t.denied.push(error.id)
          else t.errors.push(error instanceof Error?error.message:'unknown')
        }
    }
    if(scheduled){
      // Schedule independently of completion. Each quiet tenant follows the burst.
      const sends=[]
      for(let j=0;j<cycles;j++) for(const [i,t] of tenants.entries()){
        const due=pressure?start+j*2500:start+j*2000+(i<4?20:0)
        for(let k=0;k<lanes[i];k++) sends.push(send(t,due))
      }
      await Promise.all(sends)
    }else{
      await Promise.all(tenants.flatMap((t,i)=>Array.from({length:lanes[i]},async()=>{
        for(let j=0;j<cycles;j++) await send(t)
      })))
    }
    const end=Date.now()
    const ok=tenants.flatMap(t=>t.results),errors=tenants.flatMap(t=>t.errors)
    const denied=tenants.flatMap(t=>t.denied)
    const ids=[...ok.map(r=>r.id),...denied]
    if(errors.length){
      console.error(label,{failed:errors.length,total:errors.length+ok.length,examples:[...new Set(errors)].slice(0,3)})
      throw Error('failed streams')
    }
    assert.ok(ok.length,'No successful streams')
    const report={label,start,end,ids,rps:round(ok.length*1000/(end-start)),
      errors:denied.length,completed:ok.length,tenantTimeouts:tenants.map(t=>t.denied.length),
      first:latency(ok.map(r=>r.first)),full:latency(ok.map(r=>r.full)),
      tenantP95:tenants.map(t=>t.results.length?latency(t.results.map(r=>r.first)).p95:null)}
    assert.equal(new Set(ids).size,cycles*lanes.reduce((a,b)=>a+b))
    for(let poll=0;poll<80;poll++){
      const settled=await Promise.all(tenants.map((t,i)=>scoped(pool,t.org,async db=>{
        const expected=t.results.map(r=>r.id)
        if(scheduled) expected.push(warm[i].id)
        const each=expected.length
        const {rows}=await db.query('SELECT request_id,provider,processed,actual FROM attempts')
        const b=(await db.query('SELECT spent,held FROM budgets')).rows[0]
        if(rows.length!==each||b.held||b.spent!==each*30000) return false
        assert.deepEqual(rows.map(r=>r.request_id).sort(),expected.sort())
        return rows.every(r=>r.provider==='mock-a'&&r.actual===30000&&r.processed)
      })))
      if(settled.every(Boolean)){
        if(!scheduled) return console.log(JSON.stringify(report))
        const traces=await Promise.all(tenants.map(t=>scoped(pool,t.org,async db=>
          (await db.query('SELECT events FROM request_history WHERE id=ANY($1::uuid[])',[t.results.map(r=>r.id)])).rows)))
        if(traces.flat().length!==ok.length){await wait(250);continue}
        if(pressure){
          // Consecutive milestones from one request keep pool wait distinct
          // from time using the borrowed connection, including SQL and locks.
          function stage(from:string,to:string){
            return latency(traces.flat().map(({events})=>{
              const steps=events as {event:string;ms:number}[]
              const end=steps.findIndex(e=>e.event===to)
              const begin=steps.slice(0,end).reverse().find(e=>e.event===from)
              assert.ok(end>0&&begin,'missing milestone '+from+' to '+to)
              return steps[end].ms-begin.ms
            })).p95
          }
          console.log(JSON.stringify({...report,launchLag:latency(lag),stageP95:{
            keyQueue:stage('admission started','key lookup'),
            keyPool:stage('key lookup','key connection'),
            keyTx:stage('key connection','key verified'),
            admission:stage('admission started','request admitted'),
            holdPool:stage('Mock A reserving','Mock A connection'),
            holdTx:stage('Mock A connection','Mock A reserved')
          }}))
          return
        }
        function group(from:number,to:number){
          const group=tenants.slice(from,to)
          const first=group.flatMap(t=>t.results.map(r=>r.first))
          const queue=traces.slice(from,to).flat().map(({events})=>{
            const ms=(name:string)=>events.find((e:{event:string})=>e.event===name).ms
            return ms('key lookup')-ms('admission started')
          })
          if(!group.length) return
          assert.ok(first.length)
          return {completed:first.length,timeouts:group.flatMap(t=>t.denied).length,
            first:latency(first),keyWait:latency(queue)}
        }
        console.log(JSON.stringify({...report,lag:latency(lag),quiet:group(0,4),busy:group(4,10)}))
        return
      }
      await wait(250)
    }
    assert.fail('unsettled or mismatched ledger')
  }finally{
    for(const t of tenants) if(t.key) await scoped(pool,t.org,db=>db.query('DELETE FROM organizations WHERE org_id=$1',[t.org]))
  }
}

try{
  if(process.env.TP_PRESSURE==='1'){
    await run('pressure',Array(10).fill(10),5,true)
  }else if(process.env.TP_FAIRNESS==='1'){
    await run('quiet-only',[1,1,1,1],6,true)
    for(let i=1;i<=2;i++) await run('neighbors-'+i,[1,1,1,1,8,8,8,8,8,8],6,true)
  }else{
  await run('warmup',Array(10).fill(4),2)
  for(const concurrency of [10,40,100]) await run(String(concurrency),Array(10).fill(concurrency/10),400/concurrency)
  await run('quiet',Array(4).fill(1),5)
  await run('mixed',[1,1,1,1,10,10,10,10,10,10],5)
  }
}finally{await pool.end()}
