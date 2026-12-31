import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import pg from 'pg'
import {createClient} from 'redis'
import {runtimeConnection} from '../src/local-logins.ts'
import {scoped} from '../src/access/tenant.ts'
import {chatLimit} from '../src/access/traffic.ts'
import {gateway} from '../src/app.ts'

test('Nutrivo key rotation, private extraction, budget enforcement and revocation',async t=>{
  const env=process.env
  const pool=new pg.Pool(runtimeConnection(env.DATABASE_URL!))
  const redis=createClient({url:env.REDIS_URL})
  await redis.connect()
  const server=gateway([env.MOCK_A!,env.MOCK_B!],5000,async()=>true,{
    pool,redis,allowChat:chatLimit(redis),verify:async subject=>({issuer:'test',subject})
  }).listen(0,'127.0.0.1')
  const org=randomUUID(),project=randomUUID()
  t.after(async()=>{
    server.close();server.closeAllConnections()
    await scoped(pool,org,c=>c.query('DELETE FROM organizations WHERE org_id=$1',[org]))
    await pool.end()
    redis.destroy()
  })
  await once(server,'listening')
  const addr=server.address()
  assert.ok(addr&&typeof addr!=='string')
  const url='http://127.0.0.1:'+addr.port+'/v1'
  await scoped(pool,org,async c=>{
    await c.query("INSERT INTO organizations VALUES ($1,'Text')",[org])
    await c.query("INSERT INTO memberships VALUES ($1,'test','owner','owner')",[org])
    await c.query("INSERT INTO projects VALUES ($1,$2,'Nutrivo')",[org,project])
    await c.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,160000)',[org,project])
  })
  const post=(path:string,token:string,body:unknown)=>fetch(url+path,{method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)})
  const keys='/organizations/'+org+'/projects/'+project+'/keys'
  const chat=await (await post(keys,'owner',{})).json()
  const original=await (await post(keys,'owner',{purpose:'meals'})).json()
  const meal=(token:string,description='two idlis and some sambar')=>post('/meals/drafts',token,{description})
  assert.equal((await meal(chat.key)).status,403)
  assert.equal((await post('/chat/completions',original.key,{})).status,403)
  const rotated=await (await post(keys+'/'+original.id+'/rotate','owner',{})).json()
  assert.equal((await meal(original.key)).status,401)
  assert.equal((await meal(rotated.key,'user@example.com')).status,400)
  for(let i=0;i<2;i++){
    const reply=await meal(rotated.key)
    assert.equal(reply.status,200)
    assert.equal(reply.headers.get('x-faq-cache'),'bypass')
    assert.equal(reply.headers.get('cache-control'),'no-store')
    assert.deepEqual(await reply.json(),{foods:[{name:'idlis',portion:'2'},{name:'sambar',portion:null}],questions:['How much sambar?']})
  }
  await scoped(pool,org,async c=>{
    const {rows}=await c.query('SELECT actual FROM attempts WHERE project=$1',[project])
    assert.deepEqual(rows,[{actual:30000},{actual:30000}])
    await c.query('UPDATE budgets SET cap=held+spent WHERE project=$1',[project])
  })
  assert.equal((await meal(rotated.key)).status,402)
  assert.equal((await post(keys+'/'+rotated.id+'/revoke','owner',{})).status,200)
  assert.equal((await meal(rotated.key)).status,401)
})
