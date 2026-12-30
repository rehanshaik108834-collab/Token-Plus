import { test } from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {database, reserve, recordUsage, settleNext} from '../backend/src/database.ts'

test('holds never exceed the cap and duplicate usage settles once',async()=>{
  const db=await database()
  const projectId=randomUUID()
  const scope={org:randomUUID(),projectId}
  const other={org:randomUUID(),projectId}
  for(const {org} of [scope,other]){
    await db.query("INSERT INTO organizations VALUES ($1,'demo')",[org])
    await db.query("INSERT INTO projects VALUES ($1,$2,'same')",[org,projectId])
    await db.query("INSERT INTO budgets(org_id,project,cap) VALUES($1,$2,50)",[org,projectId])
  }
  const ids=Array.from({length:20},()=>randomUUID())
  const accepted=await Promise.all(ids.map(id=>reserve(db,scope,id,8)))
  assert.equal(accepted.filter(Boolean).length,6)
  const totals=async({org}=scope)=> (await db.query('SELECT held,spent FROM budgets WHERE org_id=$1',[org])).rows[0]
  assert.deepEqual(await totals(),{held:48,spent:0})
  const id=ids[accepted.indexOf(true)]
  assert.equal(await settleNext(db),false)
  assert.equal(await reserve(db,other,id,8),true)
  await recordUsage(db,scope,id,3)
  await recordUsage(db,scope,id,3)
  assert.equal(await settleNext(db),true)
  assert.equal(await settleNext(db),false)
  assert.deepEqual(await totals(),{held:40,spent:3})
  assert.equal(await reserve(db,scope,randomUUID(),8),false)
  assert.deepEqual(await totals(other),{held:8,spent:0})
  await recordUsage(db,other,id,6)
  assert.equal(await settleNext(db),true)
  assert.deepEqual(await totals(other),{held:0,spent:6})
  assert.deepEqual(await totals(),{held:40,spent:3})
  await db.close()
})
