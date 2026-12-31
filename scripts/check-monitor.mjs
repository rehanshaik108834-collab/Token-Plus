// Optional local Compose overlay. Check the actual dashboard through its data source.
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
async function grafana(path){
  const response=await fetch('http://127.0.0.1:4292/api/'+path)
  assert.equal(response.status,200)
  return response.json()
}
const {dashboard}=await grafana('dashboards/uid/tp-gateway')
assert.equal(dashboard.panels.length,4)
const base='http://127.0.0.1:4210/v1/'
const session=await fetch(base+'demo',{method:'POST'})
assert.equal(session.status,200)
const {key}=await session.json()
for(let i=0;i<2;i++){
  const r=await fetch(base+'chat/completions',{method:'POST',
    headers:{authorization:'Bearer '+key,'content-type':'application/json'},
    body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'What is your return policy?'}]})})
  assert.match(await r.text(),/\[DONE\]/)
  await wait(6500)
}
for(const panel of dashboard.panels){
  const query=encodeURIComponent(panel.targets[0].expr)
  const {data}=await grafana('datasources/proxy/uid/tp/api/v1/query?query='+query)
  assert.ok(data.result.some(r=>Number(r.value[1])>0),panel.title)
  console.log('Verified',panel.title)
}
