// Disposable two-replica rehearsal only. Stop one verified gateway at a time.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {get,read} from './local-https.mjs'

assert.equal(process.env.COMPOSE_PROJECT_NAME,'tp-drill10')
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:90000,
  stdio:['ignore','pipe','pipe'],maxBuffer:4*1024*1024}).trim()
const ids=docker('compose','ps','-q','gateway').split(/\r?\n/)
assert.equal(ids.length,2)
const names=['tp-drill10-gateway-1','tp-drill10-gateway-2']
const nodes=JSON.parse(docker('inspect',...ids)).sort((a,b)=>a.Name.localeCompare(b.Name))
for(const [i,node] of nodes.entries()){
  assert.equal(node.Name,'/'+names[i])
  assert.equal(node.Config.Labels['com.docker.compose.project'],'tp-drill10')
  assert.equal(node.Config.Labels['com.docker.compose.service'],'gateway')
  assert.equal(node.State.Health.Status,'healthy')
  assert.deepEqual(node.HostConfig.PortBindings??{},{})
}
assert.equal(nodes[0].Image,nodes[1].Image)
const path='/v1/chat/completions'
const body={model:'support',stream:true,messages:[{role:'user',content:'What is your return policy?'}]}
async function json(route,input,key){
  const res=await get(route,input,key)
  assert.equal(res.statusCode,200,route)
  return JSON.parse(await read(res))
}
const session=async()=> (await json('/v1/demo',{})).key
const activity=key=>json('/v1/demo/activity',undefined,key)
async function chat(key,cache=false){
  const res=await get(path,body,key,undefined,!cache)
  const data=await read(res)
  const id=res.headers['x-request-id']
  assert.ok(id,'No gateway request ID, HTTP '+res.statusCode)
  if(res.statusCode===200){
    assert.match(data,/Mock A/)
    assert.match(data,/\[DONE\]/)
  }
  return {id,status:res.statusCode,cache:res.headers['x-faq-cache'],
    error:res.statusCode===200?null:JSON.parse(data).error}
}
// Identify the actual serving processes without publishing internal addresses.
function distribution(requests){
  const logs=nodes.map(node=>docker('logs','--tail','1000',node.Id).split('\n').flatMap(line=>{
    try{const row=JSON.parse(line);return row.event==='request'?[row.id]:[]}catch{return []}
  }))
  const counts=[0,0]
  for(const {id} of requests){
    const owners=logs.flatMap((entries,i)=>entries.filter(entry=>entry===id).map(()=>i))
    assert.equal(owners.length,1,'Expected one request log for '+id)
    counts[owners[0]]++
  }
  return counts
}
async function settled(key,spent){
  for(let i=0;i<50;i++){
    const state=await activity(key)
    if(!state.budget.held&&state.budget.spent===spent) return state
    await wait(200)
  }
  assert.fail('Unexpected balance, wanted '+spent)
}

const limited=await session()
await json('/v1/demo/activity',{action:'budget',cap:80000},limited)
const race=await Promise.all(Array.from({length:8},()=>chat(limited)))
assert.equal(race.filter(r=>r.status===200).length,1)
assert.equal(race.filter(r=>r.status===402&&r.error==='budget_exhausted').length,7)
const raceCounts=distribution(race)
assert.ok(raceCounts.every(n=>n>0))
assert.equal((await settled(limited,30000)).routes[0].calls,1)
console.log('Concurrent HTTPS budget race:',raceCounts,'one charge, seven denials')

const shared=await session()
const fill=await chat(shared,true)
assert.equal(fill.cache,'miss')
const hit=await chat(shared,true)
assert.equal(hit.cache,'hit')
assert.equal((await activity(limited)).history.some(row=>row.id===fill.id),false)
const reads=[fill,hit]
while(reads.length<60){
  const next=await Promise.all(Array.from({length:Math.min(8,60-reads.length)},()=>chat(shared,true)))
  assert.ok(next.every(r=>r.status===200&&r.cache==='hit'))
  reads.push(...next)
}
const excess=await chat(shared,true)
assert.equal(excess.status,429)
assert.equal(excess.error,'project_request_limit')
// Least connections can keep consecutive requests on the same process.
// Verify both processes actually served cached responses after the fill.
const hitCounts=distribution(reads.slice(1))
assert.ok(hitCounts.every(n=>n>0))
assert.equal(distribution([fill]).reduce((a,b)=>a+b),1)
assert.equal((await settled(shared,30000)).routes[0].calls,1)
console.log('60 FAQ streams: hits',hitCounts,'one shared fill, request 61 rate-limited')

// Once text is visible, an interrupted stream must never be replayed.
const partial=await session()
const interrupted=await get(path,body,partial,'interrupt',true)
assert.equal(interrupted.statusCode,200)
const fragment=await read(interrupted)
assert.match(fragment,/Mock A/)
assert.doesNotMatch(fragment,/Mock B|\[DONE\]/)
assert.equal(distribution([{id:interrupted.headers['x-request-id']}]).reduce((a,b)=>a+b),1)
const interruptedState=await settled(partial,30000)
assert.deepEqual(interruptedState.routes.map(r=>r.calls),[1,0])
console.log('Interrupted stream: one primary attempt, no replay or false completion')

const continuity=await session()
const victim=nodes[1].Id
try{
  docker('stop','-t','20',victim)
  // Only probe readiness during the detection window. No replay of chat POSTs.
  let consecutive=0
  for(let i=0;i<40&&consecutive<6;i++){
    await wait(500)
    const r=await get('/ready')
    await read(r)
    consecutive=r.statusCode===200?consecutive+1:0
  }
  assert.equal(consecutive,6)
  // Serial probes missed proxy selection errors when only one upstream was available.
  for(const width of [4,12,4]){
    for(let i=0;i<30;i++) await Promise.all(Array.from({length:width},async()=>{
      const r=await get('/ready')
      const body=await read(r)
      assert.equal(r.statusCode,200,'Concurrent survivor readiness')
      assert.equal(JSON.parse(body).ready,true)
    }))
  }
  console.log('600 concurrent readiness probes reached the surviving gateway')
  const served=await Promise.all(Array.from({length:4},()=>chat(continuity)))
  assert.ok(served.every(r=>r.status===200))
  assert.deepEqual(distribution(served),[4,0])
  await settled(continuity,120000)
  console.log('One replica stopped: four streams served by survivor, four charges')
}finally{
  docker('start',victim)
}
for(let i=0;i<30;i++){
  if(docker('inspect','-f','{{.State.Health.Status}}',victim)==='healthy') break
  await wait(1000)
}
assert.equal(docker('inspect','-f','{{.State.Health.Status}}',victim),'healthy')
await wait(3000)
const back=await Promise.all(Array.from({length:4},()=>chat(continuity)))
assert.ok(back.every(r=>r.status===200))
const restored=distribution(back)
assert.ok(restored.every(n=>n>0))
assert.equal((await settled(continuity,240000)).routes[0].calls,8)
console.log('Restarted replica rejoined:',restored,'eight total charges, no holds')
