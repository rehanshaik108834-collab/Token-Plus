import {test} from 'node:test'
import assert from 'node:assert/strict'
import {extract} from '../../services/mock-provider/src/meals.ts'
test('meal simulator preserves uncertain amounts and separates units from foods',()=>{
  assert.deepEqual(extract('a few almonds & 250ml milk',true),[
    {name:'almonds',portion:null},{name:'milk',portion:'250 ml'}])
  assert.deepEqual(extract('rice and a small bowl of dal',true),[
    {name:'rice',portion:null},{name:'dal',portion:'1 small bowl'}])
  assert.deepEqual(extract('two idlis and some sambar',true),[
    {name:'idlis',portion:'2'},{name:'sambar',portion:null}])
})
