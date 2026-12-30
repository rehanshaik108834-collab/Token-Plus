import {test} from 'node:test'
import assert from 'node:assert/strict'
import {retryDelay} from '../src/routing/circuit.ts'

test('Retry-After supports delay and HTTP date with bounded cooldown',()=>{
  assert.equal(retryDelay('7'),7000)
  assert.equal(retryDelay(new Date(9000).toUTCString(),2000),7000)
  assert.equal(retryDelay('0'),1000)
  assert.equal(retryDelay('99999999'),3600000)
  for(const invalid of [null,'bad','-2','1.5']) assert.equal(retryDelay(invalid),5000)
})
