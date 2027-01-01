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

test('worker reads only the settled parent and supports old untraced attempts',async t=>{
  const db=await database()
  t.after(()=>db.close())
  const org=randomUUID(),projectId=randomUUID()
  const scope={org,projectId}
  await db.query("INSERT INTO organizations VALUES ($1,'trace')",[org])
  await db.query("INSERT INTO projects VALUES ($1,$2,'trace')",[org,projectId])
  await db.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,100)',[org,projectId])
  const parent='00-'+'a'.repeat(32)+'-'+'b'.repeat(16)+'-01'
  const details={requestId:randomUUID(),provider:'mock-a',rate:'sim-inr-v1',reviewMs:5000,parent}
  await assert.rejects(reserve(db,scope,randomUUID(),10,{...details,parent:'invalid'}),/check constraint/)
  for(const d of [details,undefined]){
    const id=randomUUID()
    assert.ok(await reserve(db,scope,id,10,d))
    await recordUsage(db,scope,id,4)
    await db.query('SET ROLE tp_worker')
    const sql='SELECT * FROM public.settle_traced_attempt()'
    assert.deepEqual((await db.query(sql)).rows,[{parent_context:d?.parent??null}])
    assert.deepEqual((await db.query(sql)).rows,[])
    assert.equal(await settleNext(db),false)
    await db.query('RESET ROLE')
  }
  assert.deepEqual((await db.query('SELECT spent,held FROM budgets')).rows,[{spent:8,held:0}])
})
