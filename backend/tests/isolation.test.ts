import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {database} from '../src/database.ts'

test('a restricted role sees only its tenant, even without a WHERE clause',async t=>{
  const db=await database()
  t.after(()=>db.close())
  const a=randomUUID(), b=randomUUID(), project=randomUUID()
  for(const org of [a,b]){
    await db.query("INSERT INTO organizations VALUES ($1,$2)",[org,org])
    await db.query("INSERT INTO projects VALUES ($1,$2,$3)",[org,project,org])
  }
  await db.query('SET ROLE tp_access')
  for(const org of [a,b]){
    await db.query('BEGIN')
    await db.query("SELECT set_config('tp.org',$1,true)",[org])
    assert.deepEqual((await db.query('SELECT name FROM projects')).rows,[{name:org}])
    await db.query(org===a?'ROLLBACK':'COMMIT')
    assert.equal((await db.query('SELECT * FROM projects')).rows.length,0)
  }
  await assert.rejects(db.query("INSERT INTO projects VALUES ($1,$2,'denied')",[a,randomUUID()]),/row-level security/)
})
