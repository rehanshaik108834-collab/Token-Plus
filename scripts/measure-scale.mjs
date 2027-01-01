import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'

const replicas=Number(process.argv[2])
assert.ok([1,2].includes(replicas))
assert.equal(process.env.COMPOSE_PROJECT_NAME,'tp-drill10')
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:240000,
  maxBuffer:32*1024*1024,stdio:['ignore','pipe','inherit']}).trim()
const compose=(...args)=>docker('compose',...args)
const nodes=compose('ps','-q','gateway').split(/\r?\n/)
assert.equal(nodes.length,replicas)
const containers=JSON.parse(docker('inspect',...nodes)).sort((a,b)=>a.Name.localeCompare(b.Name))
for(const [i,c] of containers.entries()){
  // Compose may keep either ordinal after scaling down. The single edge
  // addresses the service name, while the pair requires both fixed names.
  if(replicas===1) assert.match(c.Name,/^\/tp-drill10-gateway-[12]$/)
  else assert.equal(c.Name,'/tp-drill10-gateway-'+(i+1))
  assert.equal(c.Config.Labels['com.docker.compose.project'],'tp-drill10')
  assert.equal(c.Config.Labels['com.docker.compose.service'],'gateway')
  assert.equal(c.State.Health.Status,'healthy')
  assert.equal(c.Image,containers[0].Image)
  for(const pair of ['TP_PROFILE=local','MOCK_A=http://mock-a:4101','MOCK_B=http://mock-b:4101','DEADLINE_MS=5000'])
    assert.ok(c.Config.Env.includes(pair),pair)
}
const ca=compose('exec','-T','edge','cat','/data/caddy/pki/authorities/local/root.crt')
const since=docker('exec',nodes[0],'date','+%s')
const client=fileURLToPath(new URL('../backend/tests/scale-load.ts',import.meta.url))
const fairness=process.argv[3]==='--fairness'
const pressure=process.argv[3]==='--pools'
const capacity=Number(process.env.GATEWAY_DB_POOL_MAX||(replicas===2?5:10))
if(pressure) for(const c of containers){
  assert.ok(c.Config.Env.includes('GATEWAY_DB_POOL_MAX='+capacity),'Recreate gateways at selected capacity')
}
const countTimeouts=pressure||fairness||process.argv[3]==='--count-timeouts'
assert.ok(process.argv.length===3||(process.argv.length===4&&countTimeouts))
const batches=compose('run','--rm','--no-deps','-T','-e','TP_BENCH=tp-drill10',
  '-e','TP_FAIRNESS='+Number(fairness),
  '-e','TP_PRESSURE='+Number(pressure),
  '-v',client+':/app/backend/tests/scale-load.ts:ro','-e','TP_COUNT_TIMEOUTS='+Number(countTimeouts),
  '-e','TP_EDGE_CA='+Buffer.from(ca).toString('base64'),'gateway','node','--import','tsx',
  'backend/tests/scale-load.ts').split(/\r?\n/).map(line=>JSON.parse(line))
assert.deepEqual(batches.map(b=>b.label),pressure?['pressure']:fairness?['quiet-only','neighbors-1','neighbors-2']:['warmup','10','40','100','quiet','mixed'])
await wait(500)
const logs=containers.map(c=>docker('logs','--since',since,c.Id).split('\n').flatMap(line=>{
  try{return [JSON.parse(line)]}catch{return []}
}))
const round=n=>Number(n.toFixed(2))
for(const {ids,start,end,...batch} of batches){
  const remaining=new Set(ids)
  const processes=logs.map(rows=>{
    const served=rows.filter(r=>r.event==='request'&&remaining.delete(r.id))
    const count=served.length
    const timeouts=served.filter(r=>r.status===503).length
    const samples=rows.filter(r=>r.at>=start&&r.at<=end)
    const resources=samples.filter(r=>r.event==='gateway_resources')
    const pool=samples.filter(r=>r.event==='pool_sample')
    const probes=pool.filter(r=>Number.isInteger(r.locked))
    if(pressure){
      assert.ok(probes.length)
      assert.ok(pool.every(r=>r.used<=capacity))
    }
    const first=resources[0],last=resources.at(-1)
    assert.ok(resources.length>=2&&pool.length,'Too few samples for '+batch.label)
    return {count,timeouts,cores:round((last.cpuUs-first.cpuUs)/(last.at-first.at)/1000),
      ...(pressure?{capacity,probes:probes.length,lockSamples:probes.filter(r=>r.locked>0).length,
        peakLocked:Math.max(...probes.map(r=>r.locked)),peakIdleTx:Math.max(...probes.map(r=>r.idle_tx)),
        peakLagMs:Math.max(...pool.map(r=>r.lagMs))}:{}),
      rssMiB:Math.ceil(Math.max(...resources.map(r=>r.rss))/1048576),
      used:Math.max(...pool.map(r=>r.used)),queued:Math.max(...pool.map(r=>r.queued))}
  })
  assert.equal(remaining.size,0)
  assert.equal(processes.reduce((n,p)=>n+p.timeouts,0),batch.errors)
  assert.ok(processes.every(p=>p.count>0))
  console.log(JSON.stringify({replicas,image:containers[0].Image,ms:end-start,n:ids.length,...batch,processes}))
}
