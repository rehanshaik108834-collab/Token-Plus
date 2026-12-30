// Run only against the local development stack. This restarts its worker.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const url = 'http://127.0.0.1:' + (process.env.GATEWAY_PORT || '4210')
function compose(...args) {
  return execFileSync('docker', ['compose', ...args], {
    encoding: 'utf8', timeout: 45000
  }).trim()
}
const sql = query => compose('exec','-T','db','psql','-U','demo','-d','tokenplus','-Atq','-v','ON_ERROR_STOP=1','-c',query)
const id = randomUUID()
const tenantA=randomUUID(),tenantB=randomUUID()
const totals = () => sql(`SELECT held,spent FROM budgets WHERE project='${id}'
  AND org_id IN ('${tenantA}','${tenantB}') ORDER BY org_id='${tenantB}'`)
const ready = await fetch(url+'/ready')
assert.equal(ready.status,200)
assert.equal(compose('exec','-T','redis','redis-cli','ping'),'PONG')
for(const tenant of [tenantA,tenantB]){
  sql(`BEGIN;
    INSERT INTO organizations VALUES ('${tenant}','settlement fixture');
    INSERT INTO projects VALUES ('${tenant}','${id}','same project');
    INSERT INTO budgets(org_id,project,cap,held) VALUES ('${tenant}','${id}',50,8);
    COMMIT`)
}
compose('run','--rm','--no-deps','migrate')
assert.equal(totals(),'8|0\n8|0')
console.log('Migration replay preserved existing data; Redis and gateway ready')
const demo=await fetch(url+'/v1/demo',{method:'POST'})
assert.equal(demo.status,200)
const {key,org}=await demo.json()
const expired=randomUUID()
const post = body => fetch(url+'/v1/chat/completions',{
  method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},body,
  signal:AbortSignal.timeout(45000)
})
const bad=await post('{')
assert.equal(bad.status,400)
assert.equal((await bad.json()).id,bad.headers.get('x-request-id'))
const response=await post(JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'Return policy?'}]}))
assert.equal(response.status,200)
const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
const first=await reader.read()
assert.match(first.value,/Mock A/)
assert.doesNotMatch(first.value,/DONE/)
console.log('Received first chunk; stopping worker')
compose('stop','worker')
try {
  const marker='batch-'+randomUUID()
  const fixtures="FROM organizations WHERE name='"+marker+"' AND demo_until='-infinity'"
  sql("INSERT INTO organizations SELECT gen_random_uuid(),'"+marker+"','-infinity' FROM generate_series(1,200)")
  try {
    compose('run','--rm','--no-deps','worker','node','--import','tsx','--test','backend/tests/cleanup.integration.ts')
    assert.equal(sql("SELECT count(*) "+fixtures),'0')
    console.log('Two overlapping worker transactions removed 100 distinct demos each')
  } finally {
    sql("DELETE "+fixtures)
  }
  sql("INSERT INTO organizations VALUES ('"+expired+"','expiry test',now()-interval '1 day')")
  sql(`INSERT INTO attempts(org_id,id,project,maximum,actual) VALUES
    ('${tenantA}','${id}','${id}',8,3),('${tenantB}','${id}','${id}',8,6)`)
  assert.equal(totals(),'8|0\n8|0')
} finally {
  compose('start','worker')
}
let rest=''
for (;;) {
  const {done,value}=await reader.read()
  if(done) break
  rest+=value
}
assert.match(rest,/\[DONE\]/)
assert.doesNotMatch(rest,/Mock B/)
for(let i=0;i<20 && totals()!=='0|3\n0|6';i++) await delay(500)
assert.equal(totals(),'0|3\n0|6')
assert.equal(sql("SELECT count(*) FROM attempts WHERE id='"+id+"' AND processed"),'2')
for(let i=0;i<20 && sql("SELECT 1 FROM organizations WHERE org_id='"+expired+"'");i++) await delay(500)
assert.equal(sql("SELECT 1 FROM organizations WHERE org_id='"+expired+"'"),'')
assert.equal(sql("SELECT 1 FROM organizations WHERE org_id='"+org+"'"),'1')
console.log('Worker removed expired demo and preserved active demo')
console.log('Stream complete; worker settled two tenants with identical project and attempt IDs after restart')
sql(`DELETE FROM organizations WHERE org_id IN ('${tenantA}','${tenantB}')`)
