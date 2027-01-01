// Only the disposable monitoring overlay. Grafana must proxy both sources.
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'

async function grafana(path){
  const response=await fetch('http://127.0.0.1:4292/api/'+path,{signal:AbortSignal.timeout(8000)})
  if(response.status===404&&path.includes('api/traces/')) return
  assert.equal(response.status,200,path)
  return response.json()
}
async function eventually(check,message){
  for(let i=0;i<45;i++){
    const result=await check()
    if(result) return result
    await wait(1000)
  }
  assert.fail(message)
}
const base='http://127.0.0.1:'+(process.env.GATEWAY_PORT||4210)+'/v1/'
const session=await fetch(base+'demo',{method:'POST'})
assert.equal(session.status,200)
const {key,org,projectId}=await session.json()
const marker=randomUUID()
const supplied='00-'+'a'.repeat(32)+'-'+'b'.repeat(16)+'-01'
async function chat(fault){
  const r=await fetch(base+'chat/completions',{method:'POST',
    headers:{authorization:'Bearer '+key,'content-type':'application/json',traceparent:supplied,
      ...(fault?{'X-Demo-Fault':fault}:{})},
    body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:
      fault?'Return policy '+marker:'What is your return policy?'}]})})
  assert.equal(r.status,200)
  const data=await r.text()
  assert.match(data,/\[DONE\]/)
  assert.ok(data.includes(fault?'Mock B':'Mock A'))
  const id=r.headers.get('x-trace-id')
  assert.match(id,/^[0-9a-f]{32}$/)
  assert.ok(!supplied.includes(id))
  return {id,cache:r.headers.get('x-faq-cache')}
}
const {dashboard}=await eventually(()=>grafana('dashboards/uid/tp-gateway').catch(()=>undefined),
  'Grafana dashboard did not load')
const tracePanel=dashboard.panels.find(p=>p.type==='traces')
assert.equal(tracePanel.datasource.uid,'tp-traces')
assert.equal(tracePanel.targets[0].query,'$traceId')
const prometheus='datasources/proxy/uid/tp/api/v1/'
const query=async expr=>(await grafana(prometheus+'query?query='+encodeURIComponent(expr))).data.result
await eventually(async()=> (await query('up{job="token-plus"}').catch(()=>[])).some(r=>r.value[1]==='1'),'Gateway not scraped')
const fill=await chat()
assert.equal(fill.cache,'miss')
await wait(6500)
const cached=await chat()
assert.equal(cached.cache,'hit')
const fallback=await chat('timeout')
async function verifyTrace({id},required){
  const row=await eventually(async()=>{
    const data=(await grafana('datasources/proxy/uid/tp-traces/api/traces/'+id))?.data?.[0]
    if(!data) return
    const names=data.spans.map(s=>s.operationName)
    if(required.every(name=>names.includes(name))) return data
  },'Missing spans for '+id+' expected '+required.join(', '))
  for(const privateValue of [key,org,projectId,marker,'What is your return policy?','30 days','Bearer ','SELECT ']){
    if(privateValue) assert.ok(!JSON.stringify(row).includes(privateValue),'Private data in trace')
  }
  const spans=row.spans
  const root=spans.filter(s=>!s.references.length)
  assert.equal(root.length,1)
  assert.equal(root[0].operationName,'gateway.request')
  for(const span of spans){
    assert.equal(span.traceID,id)
    for(const ref of span.references) assert.ok(spans.some(s=>s.spanID===ref.spanID))
    if(span.operationName==='mock.chat'){
      assert.ok(spans.some(s=>s.spanID===span.references[0].spanID&&s.operationName==='provider.stream'))
    }
  }
  return row
}
const required=['gateway.request','postgres.acquire','postgres.transaction','redis.limits','redis.circuit','provider.stream','mock.chat','worker.settle']
const miss=await verifyTrace(fill,[...required,'redis.faq'])
assert.equal(miss.spans.filter(s=>s.operationName==='worker.settle').length,1)
const hit=await verifyTrace(cached,['gateway.request','redis.faq'])
assert.ok(!hit.spans.some(s=>['worker.settle','mock.chat','provider.stream'].includes(s.operationName)))
const switched=await verifyTrace(fallback,required)
const services=Object.values(switched.processes).map(p=>p.serviceName)
for(const s of ['gateway','mock-a','mock-b','worker']) assert.ok(services.includes('token-plus.'+s),s)
assert.equal(switched.spans.filter(s=>s.operationName==='provider.stream').length,2)
assert.ok(switched.spans.some(s=>s.operationName==='provider.stream'&&s.tags.some(t=>t.key==='error'&&t.value===true)))
console.log('Verified connected traces, cache hit, provider failure, settlement and privacy',fallback.id)
for(let i=0;i<2;i++) await chat('timeout')
await eventually(async()=> (await grafana(prometheus+'alerts')).data.alerts.some(a=>
  a.labels.alertname==='ProviderFailures'&&a.labels.provider==='mock-a'&&a.state==='firing'),'Missing live provider alert')
for(const panel of dashboard.panels.filter(p=>p.datasource.uid==='tp')){
  for(const target of panel.targets){
    const result=await query(target.expr)
    assert.ok(result.some(r=>Number.isFinite(Number(r.value[1]))&&(panel.id===5||Number(r.value[1])>0)),panel.title)
  }
  console.log('Verified',panel.title)
}
console.log('Verified live provider alert')
if(process.argv.includes('--browser')){
  const {chromium}=await import('playwright')
  const browser=await chromium.launch({channel:'chrome',headless:true})
  try{
    const page=await browser.newPage({viewport:{width:1460,height:1400}})
    await page.goto('http://127.0.0.1:4292/d/tp-gateway/token-plus-gateway?viewPanel=7&var-traceId='+fallback.id)
    for(const label of ['gateway.request','mock.chat','worker.settle']){
      await page.getByText(label,{exact:false}).first().waitFor()
    }
    console.log('Verified trace rendering in Grafana through Chrome')
  }finally{await browser.close()}
}
