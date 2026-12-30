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
    await db.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,500000)',[org,project])
  }
  await db.query("INSERT INTO memberships VALUES ($1,'test','dev','developer')",[a])
  const grant="INSERT INTO project_grants VALUES ($1,$2,'test','dev')"
  await db.query(grant,[a,project])
  await assert.rejects(db.query(grant,[b,project]),/foreign key/)
  await db.query('SET ROLE tp_worker')
  await assert.rejects(db.query('SELECT processed FROM attempts'),/permission denied/)
  await assert.rejects(db.query('SELECT digest FROM virtual_keys'),/permission denied/)
  await assert.rejects(db.query('UPDATE budgets SET cap=0'),/permission denied/)
  await db.query('SET ROLE tp_gateway')
  await assert.rejects(db.query('SELECT * FROM projects'),/permission denied/)
  await assert.rejects(db.query('SELECT * FROM budgets'),/permission denied/)
  await db.query('SET ROLE tp_access')
  for(const org of [a,b]){
    await db.query('BEGIN')
    await db.query("SELECT set_config('tp.org',$1,true)",[org])
    assert.deepEqual((await db.query('SELECT name FROM projects')).rows,[{name:org}])
    assert.deepEqual((await db.query('SELECT org_id FROM budgets')).rows,[{org_id:org}])
    const grants=await db.query('SELECT org_id FROM project_grants')
    assert.deepEqual(grants.rows,org===a?[{org_id:a}]:[])
    await db.query(org===a?'ROLLBACK':'COMMIT')
    assert.equal((await db.query('SELECT * FROM projects')).rows.length,0)
  }
  await assert.rejects(db.query("INSERT INTO projects VALUES ($1,$2,'denied')",[a,randomUUID()]),/row-level security/)
})
