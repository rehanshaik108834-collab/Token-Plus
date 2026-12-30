import { test } from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {database, reserve, recordUsage, settleNext} from '../backend/src/database.ts'

test('holds never exceed the cap and duplicate usage settles once',async()=>{
  const db=await database()
  await db.query("INSERT INTO budgets(project,cap) VALUES('demo',50)")
  const ids=Array.from({length:20},()=>randomUUID())
  const accepted=await Promise.all(ids.map(id=>reserve(db,'demo',id,8)))
  assert.equal(accepted.filter(Boolean).length,6)
  const totals=async()=> (await db.query('SELECT held,spent FROM budgets')).rows[0]
  assert.deepEqual(await totals(),{held:48,spent:0})
  const id=ids[accepted.indexOf(true)]
  assert.equal(await settleNext(db),false)
  await recordUsage(db,id,3)
  await recordUsage(db,id,3)
  assert.equal(await settleNext(db),true)
  assert.equal(await settleNext(db),false)
  assert.deepEqual(await totals(),{held:40,spent:3})
  assert.equal(await reserve(db,'demo',randomUUID(),8),false)
  await (db as any).close()
})
