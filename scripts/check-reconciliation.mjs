// Disposable Compose project only. Advance just the synthetic tenant's review date.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'

assert.equal(process.env.COMPOSE_PROJECT_NAME,'tp-resilience')
const compose=(...args)=>execFileSync('docker',['compose',...args],{encoding:'utf8',timeout:120000}).trim()
assert.equal(compose('port','gateway','4100'),'127.0.0.1:4230')
const sql=q=>compose('exec','-T','db','psql','-U','demo','-d','tokenplus','-Atq','-v','ON_ERROR_STOP=1','-c',q)
const url='http://127.0.0.1:4230/v1/'
const response=await fetch(url+'demo',{method:'POST'})
assert.equal(response.status,200)
const {key,org}=await response.json()
assert.match(org,/^[0-9a-f-]{36}$/)
try{
  const stream=await fetch(url+'chat/completions',{method:'POST',signal:AbortSignal.timeout(35000),
    headers:{authorization:'Bearer '+key,'Content-Type':'application/json','X-Demo-Fault':'missing','Cache-Control':'no-store'},
    body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'Where is my delivery?'}]})})
  assert.equal(stream.status,200)
  assert.match(await stream.text(),/\[DONE\]/)
  const state=()=>sql(`SELECT held,spent,actual,processed,checks,resolved_by,evidence=provider||':'||billing_ref::text
    FROM attempts JOIN budgets USING(org_id,project) WHERE org_id='${org}'`)
  assert.equal(state(),'80000|0||f|0||')
  sql(`UPDATE attempts SET review_after=now()-interval '1 second' WHERE org_id='${org}' AND actual IS NULL`)
  const end=Date.now()+30000
  while(Date.now()<end&&!state().includes('|t|')) await wait(500)
  assert.equal(state(),'0|30000|30000|t|1|billing-worker|t')
  console.log('Missing stream receipt recovered through provider lookup. One attempt, one settlement.')
}finally{
  sql(`DELETE FROM organizations WHERE org_id='${org}' AND demo_until IS NOT NULL`)
}
