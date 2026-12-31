// Disposable Compose stack only. Uses random tenants and pauses the settlement worker.
import {chromium} from 'playwright'
import {execFileSync} from 'node:child_process'
import {randomUUID,randomBytes,createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
const url='http://127.0.0.1:4210'
const docker=(...args)=>execFileSync('docker',['compose',...args],{encoding:'utf8'}).trim()
const sql=query=>docker('exec','-T','db','psql','-U','demo','-d','tokenplus','-At','-v','ON_ERROR_STOP=1','-c',query)
const invited=randomUUID(),project=randomUUID()
const token='tp_'+invited+'.'+randomBytes(32).toString('base64url')
const tenants=[invited]
const uuid=id=>{assert.match(id,/^[a-f0-9-]{36}$/);return id}
const api=async(key,path,body,headers={})=>fetch(url+'/v1/'+path,{method:body?'POST':'GET',
  headers:{authorization:'Bearer '+key,'content-type':'application/json',...headers},body:JSON.stringify(body)})
async function demo(){
  const r=await api('','demo',{})
  assert.equal(r.status,200)
  const session=await r.json()
  tenants.push(uuid(session.org))
  return session
}
const call=(key,fault)=>api(key,'chat/completions',{model:'support',stream:true,
  messages:[{role:'user',content:'Private example 42'}]},fault?{'X-Demo-Fault':fault}:{})
async function activity(key,body,query=''){
  const r=await api(key,'demo/activity'+query,body)
  assert.equal(r.status,200)
  return r.json()
}
async function until(test){
  for(let i=0;i<32;i++){
    const value=await test()
    if(value) return value
    await wait(250)
  }
  assert.fail('Expected gateway state never appeared')
}
let browser
try{
  sql(`BEGIN; INSERT INTO organizations VALUES ('${invited}','Trace fixture');
    INSERT INTO projects VALUES ('${invited}','${project}','Private');
    INSERT INTO budgets(org_id,project,cap) VALUES ('${invited}','${project}',500000);
    INSERT INTO virtual_keys(org_id,project_id,id,digest,expires_at)
    VALUES ('${invited}','${project}',gen_random_uuid(),'${createHash('sha256').update(token).digest('hex')}',now()+interval '10 minutes'); COMMIT;`)
  const a=await demo(),b=await demo()
  assert.equal((await call(token,'outage')).status,403)
  assert.equal((await api(token,'demo/activity')).status,403)
  assert.equal((await api(a.key,'meals/drafts',{description:'two eggs'})).status,403)
  assert.equal((await api(a.key,'demo/activity',{action:'budget',cap:1,org:invited})).status,400)
  for(const [fault,status,attempts,spent,held,outcome] of [
    ['timeout',200,2,30000,80000,'complete'],
    ['interrupt',200,1,60000,80000,'incomplete'],
    ['missing',200,1,60000,160000,'complete'],
    ['outage',503,2,60000,290000,'providers_unavailable']
  ]){
    const response=await call(a.key,fault)
    assert.equal(response.status,status)
    const body=await response.text()
    assert.equal(body.includes('[DONE]'),outcome==='complete')
    if(fault==='timeout') assert.match(body,/Mock B/)
    if(fault==='interrupt') assert.ok(body.includes('Mock A')&&!body.includes('Mock B'))
    const id=response.headers.get('x-request-id')
    const trace=response.headers.get('x-trace-id')
    const result=await until(async()=>{
      const data=await activity(a.key,undefined,'?search='+id)
      return data.history.length&&data.budget.spent===spent&&data.budget.held===held&&data
    })
    const row=result.history[0]
    assert.equal(row.trace,trace)
    assert.equal(row.attempts.length,attempts)
    assert.equal(row.outcome,outcome)
    assert.equal(row.fault,fault)
    assert.ok(row.events.length>1)
    assert.ok(!JSON.stringify(result).includes('Private example'))
    assert.equal((await activity(a.key,undefined,'?search='+trace)).history.length,1)
    assert.equal((await activity(b.key,undefined,'?search='+id)).history.length,0)
    console.log('Verified',fault,outcome,'attempts',attempts,'spent',spent,'held',held)
  }
  const limited=await activity(a.key,{action:'budget',cap:350000})
  assert.equal(limited.alerts.length,2)
  assert.equal((await call(a.key)).status,402)
  assert.equal((await activity(b.key)).totals.requests,0)
  assert.deepEqual((await activity(b.key)).budget,{cap:500000,spent:0,held:0})
  const busy=await call(b.key,'busy')
  assert.match(await busy.text(),/Mock B/)
  const health=await until(async()=>{
    const data=await activity(b.key)
    return data.history.length&&data
  })
  assert.equal(health.history[0].attempts.length,2)
  assert.equal(health.routes[0].health,'paused or probing')
  assert.equal((await activity(a.key)).budget.spent,60000)
  const {refund}=await activity(a.key,{action:'request'})
  assert.equal((await api(b.key,'demo/activity',{action:'approve',operation:refund.operation})).status,409)
  await activity(a.key,{action:'approve',operation:refund.operation})
  const paid=await until(async()=>{const {refund}=await activity(a.key);return refund.state==='paid'&&refund})
  assert.equal(paid.attempt,2)
  assert.equal(sql(`SELECT balance FROM store.orders WHERE org='${a.org}'`),'0')
  assert.equal(sql(`SELECT spent+held FROM budgets WHERE org_id='${invited}'`),'0')
  docker('stop','worker')
  try{
    const pending=await activity(b.key,{action:'request'})
    await activity(b.key,{action:'approve',operation:pending.refund.operation})
    sql(`UPDATE organizations SET demo_until=now()-interval '1 second' WHERE org_id='${b.org}'`)
    assert.equal((await api(b.key,'demo/activity')).status,401)
    assert.equal((await call(b.key)).status,401)
  }finally{docker('start','worker')}
  await until(async()=>sql(`SELECT count(*) FROM organizations WHERE org_id='${b.org}'`)==='0')
  assert.equal(sql(`SELECT count(*) FROM store.orders WHERE org='${b.org}'`),'0')
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage()
  await page.goto(url+'/demo')
  const create=page.waitForResponse(r=>r.url()===url+'/v1/demo')
  await page.getByText('Start demo').click()
  const browserSession=await (await create).json()
  tenants.push(uuid(browserSession.org))
  await page.getByLabel('Scenario').selectOption('interrupt')
  const stream=page.waitForResponse(r=>r.url().endsWith('/chat/completions'))
  await page.getByText('Run request').click()
  const id=(await stream).headers()['x-request-id']
  await page.getByText('Incomplete stream',{exact:true}).waitFor()
  await page.locator('summary').first().waitFor()
  await page.getByLabel('Request or trace ID').fill(id)
  await page.getByText('Find',{exact:true}).click()
  await page.locator('summary').first().click()
  await page.getByText('Request '+id,{exact:true}).waitFor()
  await page.getByText('Clear',{exact:true}).click()
  await page.getByLabel('Scenario').selectOption('')
  for(const state of ['miss','hit']){
    await page.getByText('Run request',{exact:true}).click()
    await page.getByText('Complete · '+state,{exact:true}).waitFor()
  }
  await until(async()=>(await activity(browserSession.key)).budget.spent===60000)
  await page.getByLabel('Budget in rupees').fill('6')
  await page.getByText('Set budget',{exact:true}).click()
  await page.getByText(/Budget exhausted/).waitFor()
  await page.getByText('Request refund',{exact:true}).click()
  await page.getByText('reject',{exact:true}).click()
  await page.getByText('rejected · 0 attempts').waitFor()
  await page.setViewportSize({width:390,height:844})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  console.log('Two demos, invited tenant, retry, expiry and Chrome trace search passed')
}finally{
  await browser?.close()
  sql("DELETE FROM organizations WHERE org_id IN ("+tenants.map(id=>"'"+id+"'").join(',')+")")
}
