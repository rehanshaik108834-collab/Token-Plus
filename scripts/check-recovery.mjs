// Only operate on a synthetic Docker Compose rehearsal.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomUUID,randomBytes,createCipheriv,createDecipheriv} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {mkdtempSync,readFileSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

assert.equal(process.env.COMPOSE_PROJECT_NAME,'tp-drill10')
assert.match(process.env.TP_IMAGE??'',/^token-plus:rc[\w.-]+$/)
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:120000}).trim()
const compose=(...args)=>docker('compose',...args)
const gatewayConfig=JSON.parse(compose('config','--format','json')).services.gateway
assert.equal(gatewayConfig.deploy?.replicas??1,1,'Run rollback with the single-gateway overlay only')
assert.equal(compose('ps','-q','gateway').split(/\r?\n/).filter(Boolean).length,1,'Expected one running gateway')
const db=['exec','-T','db']
const sql=(query,name='tokenplus')=>compose(...db,'psql','-U','demo','-d',name,'-At','-v','ON_ERROR_STOP=1','-c',query)
const inspect=(service,field)=>docker('inspect','-f',field,compose('ps','-q',service))
for(const service of ['db','worker','gateway']){
  assert.equal(inspect(service,'{{.Name}}'),'/tp-drill10-'+service+'-1')
}
const worker=()=>inspect('worker','{{.State.StartedAt}} {{.RestartCount}}')
const before=worker()
const org=randomUUID(), project=randomUUID(), id=randomUUID()
sql(`BEGIN;
  INSERT INTO organizations VALUES ('${org}','Recovery');
  INSERT INTO projects VALUES ('${org}','${project}','Example');
  INSERT INTO budgets(org_id,project,cap,held) VALUES ('${org}','${project}',500000,80000);
  INSERT INTO attempts(org_id,project,id,maximum) VALUES ('${org}','${project}','${id}',80000);
  COMMIT`)
const container=compose('ps','-q','db')
const since=new Date().toISOString()
try{
  docker('stop',container)
  await wait(4000)
  assert.match(compose('logs','--since',since,'worker'),/settlement_retry/)
}finally{docker('start',container)}
for(let n=0;n<30&&inspect('db','{{.State.Health.Status}}')!=='healthy';n++) await wait(1000)
const balance=`SELECT spent,held,processed FROM budgets JOIN attempts USING(org_id,project) WHERE id='${id}'`
assert.equal(sql(balance),'0|80000|f')
sql(`UPDATE attempts SET actual=30000 WHERE id='${id}'`)
for(let n=0;n<15&&sql(balance)!=='30000|0|t';n++) await wait(500)
assert.equal(sql(balance),'30000|0|t')
assert.equal(worker(),before)
console.log('Worker survived DB outage. Held 80000, settled 30000 once.')

// A short-lived key exercises authenticated storage. No durable backup is created.
const run=(args,input)=>execFileSync('docker',['compose',...db,...args],{input,maxBuffer:64*1024*1024,timeout:90000})
const dump=run(['pg_dump','-Fc','-U','demo','tokenplus'])
const key=randomBytes(32),nonce=randomBytes(12)
const cipher=createCipheriv('aes-256-gcm',key,nonce)
const ciphertext=Buffer.concat([cipher.update(dump),cipher.final()])
const dir=mkdtempSync(join(tmpdir(),'tp-check-')),path=join(dir,'db.enc')
writeFileSync(path,Buffer.concat([nonce,cipher.getAuthTag(),ciphertext]),{mode:0o600,flag:'wx'})
function open(data){
  const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12))
  decipher.setAuthTag(data.subarray(12,28))
  return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()])
}
const bytes=readFileSync(path)
unlinkSync(path)
rmdirSync(dir)
const bad=Buffer.from(bytes)
bad[bad.length-1]^=1
assert.throws(()=>open(bad))
const copy='restore_'+org.replaceAll('-','')
compose(...db,'createdb','-U','demo','-T','template0',copy)
run(['pg_restore','-U','demo','--single-transaction','--exit-on-error','-d',copy],open(bytes))
assert.equal(sql(balance,copy),'30000|0|t')
assert.equal(sql("SELECT relrowsecurity FROM pg_class WHERE oid='budgets'::regclass",copy),'t')
console.log('Tampering rejected. Clean DB restore verified with existing cluster roles.')
compose(...db,'dropdb','-U','demo',copy)
sql(`DELETE FROM organizations WHERE org_id='${org}'`)

const current=process.env.TP_IMAGE
function switchTo(tag){
  process.env.TP_IMAGE=tag
  compose('up','-d','--wait','--no-deps','gateway','worker')
  for(const service of ['gateway','worker']) assert.equal(inspect(service,'{{.Config.Image}}'),tag)
  execFileSync(process.execPath,['scripts/check-edge.mjs'],{stdio:'inherit'})
  console.log('Serving',tag)
}
try{switchTo('token-plus:rollback-d23af1b')}finally{switchTo(current)}
