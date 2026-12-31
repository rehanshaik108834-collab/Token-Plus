import {test} from 'node:test'
import assert from 'node:assert/strict'
import {admission,AdmissionQueue} from '../src/access/admission.ts'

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
