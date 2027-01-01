import {test} from 'node:test'
import assert from 'node:assert/strict'
import {admission,AdmissionQueue,VerificationLanes,poolCapacity} from '../src/access/admission.ts'

test('gateway pools reject unsafe sizes and bound verification across replicas',async()=>{
  assert.equal(poolCapacity(),10)
  for(const raw of ['0','-1','4','21','5.5','5e0','10x','', ' 5']) assert.throws(()=>poolCapacity(raw))
  for(const [max,slots] of [[5,3],[10,6],[20,6]]){
    const {keys}=admission(poolCapacity(String(max)))
    const entered=Array.from({length:slots+1},()=>enter(keys,'anonymous'))
    assert.deepEqual(keys.size,{active:slots,waiting:1,lines:1})
    for(const p of entered) (await permit(p)).release()
    assert.equal(keys.size.active,0)
  }
})

test('unknown fingerprints share a line, verified keys rotate by organization',async()=>{
  const lanes=new VerificationLanes()
  const q=new AdmissionQueue({active:1,waiting:8,tenantActive:1,tenantWaiting:8})
  const enqueue=(key:string)=>enter(q,lanes.lane(key))
  const first=await permit(enqueue('cold'))
  const cold=enqueue('other'),unknown=enqueue('new')
  assert.equal(q.size.lines,1)
  lanes.remember('a1','org-a')
  lanes.remember('a2','org-a')
  lanes.remember('b','org-b')
  const a=enqueue('a1'),alsoA=enqueue('a2'),quiet=enqueue('b')
  assert.equal(q.size.lines,3)
  first.release()
  for(const pending of [cold,a,quiet,unknown,alsoA]) (await permit(pending)).release()
  assert.deepEqual(q.size,{active:0,waiting:0,lines:0})
})

test('scheduling hints refresh on verification, expire, evict and forget',t=>{
  t.mock.timers.enable({apis:['Date'],now:100})
  const lanes=new VerificationLanes(2,10)
  lanes.remember('a','one')
  lanes.remember('b','two')
  t.mock.timers.tick(5)
  lanes.remember('a','one')
  lanes.remember('c','three')
  assert.equal(lanes.lane('b'),'anonymous')
  lanes.forget('c')
  assert.equal(lanes.lane('c'),'anonymous')
  t.mock.timers.tick(5)
  assert.equal(lanes.lane('a'),'one')
  t.mock.timers.tick(5)
  assert.equal(lanes.lane('a'),'anonymous')
})

const queue=(active=1)=>new AdmissionQueue({active,waiting:3,tenantActive:1,tenantWaiting:2})
const enter=(q:AdmissionQueue,id:string,signal=new AbortController().signal)=>q.enter(id,Date.now()+3000,signal)
async function permit(result:ReturnType<typeof enter>){
  const slot=await result
  assert.ok(typeof slot==='object')
  return slot
}
test('FIFO within each tenant, rotating across tenants with bounded waiting',async()=>{
  const q=queue()
  const first=await permit(enter(q,'a'))
  const a1=enter(q,'a'),a2=enter(q,'a')
  assert.equal(await enter(q,'a'),'tenant')
  const b=enter(q,'b')
  assert.equal(await enter(q,'c'),'full')
  first.release()
  first.release()
  assert.deepEqual(q.size,{active:1,waiting:2,lines:2})
  for(const p of [a1,b,a2]){
    const slot=await permit(p)
    assert.ok(slot.queued)
    slot.release()
  }
  assert.deepEqual(q.size,{active:0,waiting:0,lines:0})
})
test('a capped tenant cannot occupy a free slot or retain disconnected waiters',async()=>{
  const q=queue(2)
  const first=await permit(enter(q,'a'))
  const ctrl=new AbortController()
  const abandoned=enter(q,'a',ctrl.signal)
  const second=await permit(enter(q,'b'))
  assert.equal(second.queued,false)
  ctrl.abort()
  assert.equal(await abandoned,'cancelled')
  assert.equal(await enter(q,'b',ctrl.signal),'cancelled')
  assert.equal(await q.enter('c',Date.now()+15,new AbortController().signal),'timeout')
  first.release()
  second.release()
  assert.deepEqual(q.size,{active:0,waiting:0,lines:0})
})
test('an overdue waiter cannot dispatch even if its timer has not fired',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000})
  const q=queue()
  const first=await permit(enter(q,'a'))
  const overdue=enter(q,'b')
  t.mock.timers.tick(3001)
  first.release()
  assert.equal(await overdue,'timeout')
  assert.deepEqual(q.size,{active:0,waiting:0,lines:0})
})

test('default limits bound an oversized burst and recover all verification slots',async()=>{
  const {keys}=admission()
  const attempts=Array.from({length:160},()=>enter(keys,'anonymous'))
  assert.deepEqual(keys.size,{active:6,waiting:120,lines:1})
  const overflow=await Promise.all(attempts.slice(126))
  assert.equal(overflow.length,34)
  assert.ok(overflow.every(result=>result==='full'))
  for(const p of attempts.slice(0,126)) (await permit(p)).release()
  assert.deepEqual(keys.size,{active:0,waiting:0,lines:0})
})
