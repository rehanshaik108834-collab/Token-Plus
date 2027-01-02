import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import pg from 'pg'
import {gateway} from '../src/app.ts'
import {chatLimit} from '../src/access/traffic.ts'
import {checkOverdue,reconcile} from '../src/reconcile.ts'

// Disposable migration container, with the settlement worker stopped.
test('receipt identity, lease recovery, bounded retries and owner intervention',async t=>{
  const pool=(role:string)=>new pg.Pool({connectionString:process.env.DATABASE_URL,options:'-c role='+role})
  const db=pool('demo'),worker=pool('tp_worker'),access=pool('tp_gateway')
  const org=randomUUID(),project=randomUUID()
  const app=gateway(['',''],5000,async()=>true,{pool:access,allowChat:chatLimit(null),
    verify:async subject=>({issuer:'test',subject})}).listen(0,'127.0.0.1')
  t.after(async()=>{
    app.close()
    app.closeAllConnections()
    await db.query('DELETE FROM organizations WHERE org_id=$1',[org])
    await Promise.all([db,worker,access].map(p=>p.end()))
  })
  await once(app,'listening')
  const base='http://127.0.0.1:'+(app.address() as {port:number}).port+'/v1/organizations/'+org+'/projects/'+project+'/budget'
  await db.query("INSERT INTO organizations VALUES ($1,'test')",[org])
  await db.query("INSERT INTO projects VALUES ($1,$2,'test')",[org,project])
  await db.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,500000)',[org,project])
  for(const role of ['owner','auditor']) await db.query("INSERT INTO memberships VALUES ($1,'test',$2,$2)",[org,role])
  const seed=async()=>{
    const id=randomUUID()
    await db.query('UPDATE budgets SET held=held+80000 WHERE org_id=$1',[org])
    await db.query(`INSERT INTO attempts(org_id,project,id,maximum,provider,rate_version,review_after)
      VALUES ($1,$2,$3,80000,'mock-a','sim-inr-v1',now()-interval '6 minutes')`,[org,project,id])
    return id
  }
  const api=(id:string,action:string,body={},role='owner')=>fetch(base+'/attempts/'+id+'/'+action,{
    method:'POST',headers:{authorization:'Bearer '+role,'content-type':'application/json'},body:JSON.stringify(body)})
  const budget=async()=> (await fetch(base,{headers:{authorization:'Bearer auditor'}})).json()
  const due=()=>db.query("UPDATE attempts SET check_after=now()-interval '1 second' WHERE org_id=$1 AND actual IS NULL",[org])
  const claim=async()=> (await worker.query('SELECT * FROM public.claim_usage()')).rows[0]
  const settle=async()=> (await worker.query('SELECT public.settle_next_attempt() AS done')).rows[0].done
  await assert.rejects(access.query('SELECT * FROM public.claim_usage()'),{code:'42501'})
  await assert.rejects(worker.query('SELECT * FROM attempts'),{code:'42501'})
  const id=await seed()
  const claims=(await Promise.all([claim(),claim()])).filter(Boolean)
  assert.equal(claims.length,1)
  const old=claims[0]
  await due()
  const fresh=await claim()
  assert.notEqual(old.token,fresh.token)
  const finish=(token:string)=>worker.query('SELECT * FROM public.finish_usage($1,$2,0,NULL)',[old.ref,token])
  assert.equal((await finish(old.token)).rowCount,0)
  await due()
  const response=(amount:number,provider='mock-a',ref=old.ref)=>Response.json({ref,provider,amount})
  for(const [index,reply] of [response(1,'mock-b'),response(80001),response(0,'mock-a',randomUUID())].entries()){
    await reconcile(worker,async()=>reply)
    const info=(await db.query(`SELECT checks,actual,check_error,extract(epoch FROM check_after-now())::float AS delay
      FROM attempts WHERE org_id=$1 AND id=$2`,[org,id])).rows[0]
    assert.equal(info.actual,null)
    assert.equal(info.check_error,'invalid')
    assert.equal(info.checks,index+1)
    if(index<2){
      assert.ok(info.delay>5*2**index-2&&info.delay<=5*2**index)
      assert.equal(await claim(),undefined)
      await due()
    }
  }
  const pending=await budget()
  assert.equal(pending.pending[0].state,'dead_letter')
  assert.equal(pending.pending[0].overdue,true)
  assert.equal(await checkOverdue(worker),1)
  assert.equal(pending.held,80000)
  assert.equal(await claim(),undefined)
  assert.equal((await api(id,'retry',{},'auditor')).status,403)
  assert.equal((await api(id,'retry')).status,200)
  assert.equal((await api(id,'retry')).status,409)
  await reconcile(worker,async()=>response(0))
  assert.equal(await settle(),true)
  assert.equal(await settle(),false)
  assert.equal((await budget()).held,0)
  assert.equal(await checkOverdue(worker),0)
  const other=await seed()
  await reconcile(worker,async()=>new Response(null,{status:404}))
  assert.equal((await budget()).pending[0].lastError,'missing')
  await due()
  await reconcile(worker,async()=>{throw Error('offline')})
  assert.equal((await budget()).pending[0].lastError,'unavailable')
  await due()
  await reconcile(worker,async(_,options)=>{
    assert.equal((await api(other,'resolve',{actual:25000,evidence:'manual-1'})).status,200)
    return response(30000,'mock-a',JSON.parse(String(options?.body)).ref)
  })
  assert.equal(await settle(),true)
  assert.equal(await settle(),false)
  assert.equal((await budget()).spent,25000)
  assert.equal((await budget()).held,0)
})
