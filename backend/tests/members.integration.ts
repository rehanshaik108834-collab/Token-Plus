import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import pg from 'pg'
import {gateway} from '../src/app.ts'

test('memberships and single-use invitations on a reused PostgreSQL connection',async t=>{
  assert.ok(process.env.DATABASE_URL)
  const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1})
  // This identity stub is wired only to the ephemeral test server.
  const app=gateway(['',''],5000,async()=>true,{pool,bootstrap:'admin',
    verify:async subject=>({subject,issuer:'test'})})
  const server=app.listen(0,'127.0.0.1')
  const created:string[]=[]
  t.after(async()=>{
    server.close()
    await pool.query('DELETE FROM organizations WHERE org_id=ANY($1::uuid[])',[created])
    await pool.end()
  })
  await once(server,'listening')
  const addr=server.address()
  assert.ok(addr && typeof addr!=='string')
  const port=addr.port
  async function request(user:string,path:string,body?:unknown,status=200){
    const r=await fetch('http://127.0.0.1:'+port+'/v1/organizations'+path,{
      method:body?'POST':'GET',headers:{Authorization:'Bearer '+user,'Content-Type':'application/json'},
      body:JSON.stringify(body)})
    const result=await r.json()
    assert.equal(r.status,status,JSON.stringify(result))
    return result
  }
  for(const name of ['A','B']){
    const {org}=await request('admin','',{name})
    created.push(org)
    await request('admin','/'+org+'/projects',{name})
  }
  const path='/'+created[0]
  await request('eve','',{name:'C'},403)
  const invite=await request('admin',path+'/invitations',{subject:'reader',role:'auditor'})
  await request('eve',path+'/accept',invite,403)
  await request('reader',path+'/accept',invite)
  await request('reader',path+'/accept',invite,403)
  await request('reader',path+'/projects',{name:'edit'},403)
  await request('reader','/'+created[1]+'/projects',undefined,403)
  const projects=await request('reader',path+'/projects')
  assert.deepEqual(projects.map((p:any)=>p.name),['A'])
})
