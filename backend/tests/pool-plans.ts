// Disposable Compose only. EXPLAIN ANALYZE executes writes, so roll them back.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import pg from 'pg'
import {runtimeConnection} from '../src/local-logins.ts'
import {authenticate,digest,secret} from '../src/access/keys.ts'
import {scoped} from '../src/access/tenant.ts'
import {reserve,recordUsage} from '../src/database.ts'

assert.equal(process.env.TP_BENCH,'tp-drill10')
assert.equal(process.env.TP_LOCAL_SERVICE,'gateway')
const pool=new pg.Pool({...runtimeConnection(process.env.DATABASE_URL!),max:1})
const org=randomUUID(),projectId=randomUUID(),id=randomUUID()
const scope={org,projectId}
const token='tp_'+org+'.'+secret()
const rollback=Error('diagnostic complete')
type Node={ 'Node Type':string;'Relation Name'?:string;'Index Name'?:string;Plans?:Node[] }
function scans(node:Node):string[]{
  const label=node['Index Name']??node['Relation Name']
  const here=label?[node['Node Type']+' '+label]:[]
  return here.concat((node.Plans??[]).flatMap(scans))
}
try{
  // Register the production lookup on this sole connection without issuing a key.
  assert.equal(await authenticate(pool,'Bearer '+token),undefined)
  await assert.rejects(scoped(pool,org,async db=>{
    const {rows}=await db.query("SELECT statement FROM pg_prepared_statements WHERE name='tp-key-lookup-v1'")
    assert.equal(rows.length,1)
    await db.query("INSERT INTO organizations VALUES ($1,'Plan test')",[org])
    await db.query("INSERT INTO projects VALUES ($1,$2,'Synthetic')",[org,projectId])
    await db.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,5000000)',[org,projectId])
    await db.query(`INSERT INTO virtual_keys(org_id,project_id,id,digest,expires_at)
      VALUES($1,$2,gen_random_uuid(),$3,now()+interval '1 day')`,[org,projectId,digest(token)])
    // Only return plan shape and aggregate measurements. Plans can contain bound values.
    function instrument(label:string){
      return {async query(sql:string,params?:unknown[]){
        const result=await db.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+sql,params)
        const plan=result.rows[0]['QUERY PLAN'][0]
        console.log(JSON.stringify({label,scans:scans(plan.Plan),rows:plan.Plan['Actual Rows'],
          executionMs:plan['Execution Time'],hits:plan.Plan['Shared Hit Blocks'],reads:plan.Plan['Shared Read Blocks']}))
        return result
      }}
    }
    for(const mode of ['normal','index-check']){
      // A tiny fixture can favor sequential scans. Check available index
      // paths separately without changing planner settings outside this transaction.
      if(mode==='index-check') await db.query('SET LOCAL enable_seqscan=off')
      await db.query('SAVEPOINT sample')
      const key=await instrument(mode+' lookup').query(rows[0].statement,[org,digest(token)])
      assert.equal(key.rows[0]['QUERY PLAN'][0].Plan['Actual Rows'],1)
      await reserve(instrument(mode+' reserve'),scope,id,80000,{requestId:randomUUID(),provider:'mock-a',rate:'sim-inr-v1',reviewMs:10000})
      await recordUsage(instrument(mode+' receipt'),scope,id,30000)
      const check=await db.query('SELECT held,actual FROM budgets JOIN attempts USING(org_id,project) WHERE id=$1',[id])
      assert.deepEqual(check.rows,[{held:80000,actual:30000}])
      await db.query('ROLLBACK TO SAVEPOINT sample')
    }
    throw rollback
  }),e=>e===rollback)
  await scoped(pool,org,async db=>{
    assert.equal((await db.query('SELECT 1 FROM organizations WHERE org_id=$1',[org])).rowCount,0)
  })
}finally{await pool.end()}
