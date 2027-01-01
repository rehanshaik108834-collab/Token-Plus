import assert from 'node:assert/strict'
import {test} from 'node:test'
import {parseParent} from '@tp/tracing'

test('remote context accepts only a single valid sampled parent',()=>{
  const traceId='1'.repeat(32),spanId='2'.repeat(16)
  const parent='00-'+traceId+'-'+spanId+'-01'
  assert.deepEqual(parseParent(parent),{traceId,spanId,traceFlags:1,isRemote:true})
  for(const invalid of [undefined,null,'',parent+',other',parent+'\n',parent.slice(1),
    parent.replace(traceId,'0'.repeat(32)),parent.replace(spanId,'0'.repeat(16)),
    parent.replace('00-','01-'),parent.slice(0,-1)+'0']){
    assert.equal(parseParent(invalid),undefined)
  }
})
