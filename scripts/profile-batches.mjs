// Supply the benchmark JSON lines on stdin while the profiled gateway is running.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'

const parse=text=>text.split(/\r?\n/).flatMap(line=>{
  try{return [JSON.parse(line)]}catch{return []}
})
const batches=parse(readFileSync(0,'utf8')).filter(row=>row?.path==='gateway'&&row.n===100)
assert.ok(batches.length,'Expected at least one gateway batch')
const samples=parse(execFileSync('docker',['compose','logs','--no-log-prefix','--no-color','gateway'],
  {encoding:'utf8',maxBuffer:32*1024*1024})).filter(row=>row?.event==='pool_sample')
for(const batch of batches){
  const start=batch.startedAt,end=start+batch.seconds*1000
  const window=samples.filter(s=>s.at>=start&&s.at<end)
  const probes=window.filter(s=>Number.isInteger(s.locked))
  assert.ok(probes.length,'No database samples for batch '+start)
  const peak=key=>Math.max(...probes.map(s=>s[key]))
  console.log(JSON.stringify({startedAt:start,samples:window.length,probes:probes.length,
    peakQueue:Math.max(...window.map(s=>s.queued)),peakUsed:Math.max(...window.map(s=>s.used)),
    peakLagMs:Math.max(...window.map(s=>s.lagMs)),peakProbeMs:peak('probeMs'),
    lockSamples:probes.filter(s=>s.locked>0).length,peakLocked:peak('locked'),peakIdleTx:peak('idle_tx')}))
}
