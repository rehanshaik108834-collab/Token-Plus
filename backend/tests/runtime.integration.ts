import {loadVault} from '../src/access/vault.ts'
import {access} from 'node:fs/promises'
import {runtimeConnection} from '../src/local-logins.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import pg from 'pg'
import {scoped} from '../src/access/tenant.ts'

test('runtime database boundary', async t=>{
  const service=process.env.TEST_SERVICE
  assert.ok(service==='gateway'||service==='worker')
  const db=new pg.Pool({...runtimeConnection(process.env.DATABASE_URL!),max:1})
  t.after(()=>db.end())
  const result=await db.query(`SELECT current_user AS name, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb
    FROM pg_roles WHERE rolname=current_user`)
  assert.deepEqual(result.rows,[{name:'tp_'+service,rolsuper:false,rolbypassrls:false,rolcreaterole:false,rolcreatedb:false}])
  const denied=async(sql:string)=>assert.rejects(db.query(sql),{code:'42501'})
  await denied('CREATE TABLE public.runtime_probe(id integer)')
  await denied('SELECT * FROM schema_versions')
  await denied('SELECT * FROM security_events')
  await denied('SET ROLE demo')
  await denied('SELECT digest FROM virtual_keys')
  await denied('UPDATE budgets SET cap=0 WHERE false')
  await denied('SELECT * FROM store.orders')
  await denied('UPDATE store.orders SET balance=0 WHERE false')
  await denied('UPDATE refund_history SET state=state WHERE false')
  await denied('SET ROLE tp_orders')
  if(service==='gateway'){
    await denied('SELECT public.settle_next_attempt()')
    await denied('SELECT * FROM public.settle_traced_attempt()')
    await denied('SELECT public.purge_expired_demos()')
    const vault=await loadVault(process.env.TP_VAULT_KEY_FILE)
    assert.ok(vault)
    const org=randomUUID()
    const saved=vault.seal(org,'groq','test-only')
    assert.equal((await loadVault(process.env.TP_VAULT_KEY_FILE))?.open(org,'groq',saved),'test-only')
    await denied('SET ROLE tp_worker')
    await denied('SELECT * FROM attempts')
    let acquired=false
    for(const invalid of [null as unknown as string,'directory','',randomUUID()+'\n',randomUUID().slice(0,35)+"'",'not-a-uuid']){
      await assert.rejects(scoped(db,invalid,async()=>{},()=>{acquired=true}),/Invalid tenant UUID/)
    }
    assert.equal(acquired,false)
    for(const org of [randomUUID(),randomUUID().toUpperCase()]){
      await scoped(db,org,async client=>{
        const {rows}=await client.query("SELECT current_user AS role,current_setting('tp.org') AS org")
        assert.deepEqual(rows[0],{role:'tp_access',org})
      })
      const {rows}=await db.query("SELECT current_user AS role,nullif(current_setting('tp.org',true),'') AS org")
      assert.deepEqual(rows[0],{role:'tp_gateway',org:null})
    }
    await scoped(db,randomUUID(),async client=>{
      assert.equal((await client.query('SELECT * FROM projects')).rowCount,0)
    })
    await scoped(db,randomUUID(),async client=>{
      assert.equal((await client.query('SELECT * FROM attempts')).rowCount,0)
      assert.equal((await client.query('SELECT * FROM budgets')).rowCount,0)
    })
    await assert.rejects(scoped(db,randomUUID(),client=>client.query('UPDATE budgets SET spent=0 WHERE false')),{code:'42501'})
    const afterRollback=await db.query("SELECT current_user AS role,nullif(current_setting('tp.org',true),'') AS org")
    assert.deepEqual(afterRollback.rows[0],{role:'tp_gateway',org:null})
    await denied('SELECT * FROM projects')
  } else {
    assert.equal(process.env.TP_VAULT_KEY_FILE,undefined)
    await assert.rejects(access('/run/tp/gateway/vault.key'),{code:'ENOENT'})
    await denied('SELECT ciphertext FROM provider_secrets')
    await denied('DELETE FROM organizations WHERE false')
    await denied('SET ROLE tp_expiry')
    await denied('SET ROLE tp_access')
    await denied('SET ROLE tp_gateway')
    await denied('UPDATE attempts SET actual=0 WHERE false')
    await denied('SET ROLE tp_settler')
    await denied('SELECT * FROM attempts')
    await denied('UPDATE attempts SET processed=true WHERE false')
    await denied('UPDATE budgets SET spent=0 WHERE false')
  }
})
