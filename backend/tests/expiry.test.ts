import {test} from 'node:test'
import assert from 'node:assert/strict'
import {database} from '../src/database.ts'

test('only the worker may sweep expired demos in repeatable batches',async t=>{
  const db=await database()
  t.after(()=>db.close())
  await db.query(`INSERT INTO organizations
    SELECT gen_random_uuid(),'expired',now()-interval '1 hour' FROM generate_series(1,101)`)
  await db.query(`INSERT INTO organizations VALUES
    (gen_random_uuid(),'active',now()+interval '1 hour'),(gen_random_uuid(),'permanent',null)`)
  await db.query('INSERT INTO projects SELECT org_id,gen_random_uuid(),name FROM organizations')
  await db.query(`INSERT INTO virtual_keys(org_id,project_id,id,digest,expires_at)
    SELECT org_id,id,gen_random_uuid(),'sample',now() FROM projects`)
  const sweep=async()=> (await db.query<{n:number}>('SELECT public.purge_expired_demos() AS n')).rows[0].n
  await db.query('SET ROLE tp_access')
  await assert.rejects(sweep(),/permission denied/)
  await db.query('SET ROLE tp_worker')
  await assert.rejects(db.query('DELETE FROM organizations'),/permission denied/)
  assert.equal(await sweep(),100)
  assert.equal(await sweep(),1)
  assert.equal(await sweep(),0)
  await db.query('RESET ROLE')
  const survivors=await db.query(`SELECT o.name FROM organizations o
    JOIN projects p USING(org_id) JOIN virtual_keys k ON k.org_id=o.org_id AND k.project_id=p.id
    ORDER BY o.name`)
  assert.deepEqual(survivors.rows,[{name:'active'},{name:'permanent'}])
  for(const table of ['organizations','projects','virtual_keys']){
    assert.equal((await db.query<{n:number}>('SELECT count(*)::int AS n FROM '+table)).rows[0].n,2)
  }
})
