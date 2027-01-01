import {randomUUID} from 'node:crypto'
import {loadVault} from '../src/access/vault.ts'
import {resolveProviderKey} from '../src/access/providers.ts'
import {chatLimit,counterKey} from '../src/access/traffic.ts'
import {createClient} from 'redis'
import {issue} from '../src/access/keys.ts'
import {runtimeConnection} from '../src/local-logins.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import pg from 'pg'
import {authenticate,digest} from '../src/access/keys.ts'
import {scoped} from '../src/access/tenant.ts'
import {gateway} from '../src/app.ts'

test('memberships and single-use invitations on a reused PostgreSQL connection',async t=>{
  assert.ok(process.env.DATABASE_URL)
  const pool=new pg.Pool({...runtimeConnection(process.env.DATABASE_URL),max:1})
  // This identity stub is wired only to the ephemeral test server.
  const redis=createClient({url:process.env.REDIS_URL,disableOfflineQueue:true})
  await redis.connect()
  t.after(()=>{if(redis.isOpen) redis.destroy()})
  const vault=await loadVault(process.env.TP_VAULT_KEY_FILE)
  assert.ok(vault)
  const access:import('../src/access/routes.ts').Access={pool,vault,allowChat:chatLimit(redis,1),
    allowDemo:async()=>true,bootstrap:'admin',verify:async subject=>({subject,issuer:'test'})}
  const app=gateway([process.env.MOCK_A!,process.env.MOCK_B!],40000,async()=>true,access)
  const server=app.listen(0,'127.0.0.1')
  const created:string[]=[]
  t.after(async()=>{
    server.close()
    for(const org of created) await scoped(pool,org,db=>db.query('DELETE FROM organizations WHERE org_id=$1',[org]))
    await pool.end()
  })
  await once(server,'listening')
  const addr=server.address()
  assert.ok(addr && typeof addr!=='string')
  const port=addr.port
  async function request(user:string,path:string,body?:unknown,status=200,method=body?'POST':'GET'){
    const r=await fetch('http://127.0.0.1:'+port+'/v1/organizations'+path,{
      method,headers:{Authorization:'Bearer '+user,'Content-Type':'application/json'},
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
  async function me(actor:string){
    const response=await fetch('http://127.0.0.1:'+port+'/v1/me',{headers:{Authorization:'Bearer '+actor}})
    assert.equal(response.status,200)
    return response.json()
  }
  assert.equal((await me('admin')).organizations.length,2)
  assert.deepEqual((await me('eve')).organizations,[])
  const path='/'+created[0]
  await request('eve','',{name:'C'},403)
  const invite=await request('admin',path+'/invitations',{subject:'reader',role:'auditor'})
  await request('eve',path+'/accept',invite,403)
  await request('reader',path+'/accept',invite)
  assert.deepEqual((await me('reader')).organizations,[{org:created[0],name:'A',role:'auditor'}])
  await request('reader',path+'/accept',invite,403)
  await request('reader',path+'/projects',{name:'edit'},403)
  await request('reader','/'+created[1]+'/projects',undefined,403)
  const projects=await request('reader',path+'/projects')
  assert.deepEqual(projects.map((p:any)=>p.name),['A'])
  const keys=path+'/projects/'+projects[0].id+'/keys'
  await request('reader',keys,{},403)
  await request('admin','/'+created[1]+'/projects/'+projects[0].id+'/keys',{},404)
  const developer=await request('admin',path+'/invitations',{subject:'dev',role:'developer'})
  await request('dev',path+'/accept',developer)
  const other=await request('admin',path+'/projects',{name:'Private'})
  const assignments=path+'/projects/'+projects[0].id+'/developers'
  const grant={subject:'dev',operation:'grant'}
  assert.deepEqual(await request('dev',path+'/projects'),[])
  await request('dev',path+'/projects',{name:'Unapproved'},403)
  await request('dev',assignments,grant,403)
  await request('admin',assignments,{...grant,subject:'reader'},404)
  await request('admin',assignments,grant)
  await request('admin',assignments,grant)
  assert.deepEqual(await request('dev',path+'/projects'),projects)
  const privateKeys=path+'/projects/'+other.id+'/keys'
  await request('dev',privateKeys,{},403)
  const privateKey=await request('admin',privateKeys,{})
  for(const op of ['rotate','revoke']){
    await request('dev',privateKeys+'/'+privateKey.id+'/'+op,{},403)
  }
  const issued=await request('dev',keys,{})
  const rotated=await request('dev',keys+'/'+issued.id+'/rotate',{})
  await request('admin',assignments,{...grant,operation:'remove'})
  assert.deepEqual(await request('dev',path+'/projects'),[])
  await request('dev',keys,{},403)
  await request('dev',keys+'/'+rotated.id+'/rotate',{},403)
  await request('dev',keys,undefined,403)
  const active=await request('admin',keys)
  assert.deepEqual(active,[{id:rotated.id,purpose:'chat',expiresAt:rotated.expiresAt}])
  await request('admin',keys+'/'+active[0].id+'/revoke',{})
  assert.deepEqual(await request('admin',keys),[])
  assert.equal(await authenticate(pool,'Bearer '+rotated.key),undefined)
  const first=await request('admin',keys,{})
  const check=(key:string)=>authenticate(pool,'Bearer '+key)
  assert.equal((await check(first.key))?.projectId,projects[0].id)
  assert.equal((await scoped(pool,created[0],db=>db.query('SELECT digest FROM virtual_keys WHERE id=$1',[first.id]))).rows[0].digest,digest(first.key))
  assert.equal(await check(first.key.replace(created[0],created[1])),undefined)
  const second=await request('admin',keys+'/'+first.id+'/rotate',{})
  assert.equal(await check(first.key),undefined)
  assert.equal((await check(second.key))?.org,created[0])
  await request('admin',keys+'/'+second.id+'/revoke',{})
  assert.equal(await check(second.key),undefined)
  const url='http://127.0.0.1:'+port+'/v1'
  const chat=async(key:string,headers:Record<string,string>={})=>fetch(url+'/chat/completions',{
    method:'POST',headers:{...headers,Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content:'Hello'}]})})
  assert.equal((await chat(second.key)).status,401)
  // Both organizations use the exact same project UUID and prompt.
  const projectId=projects[0].id
  const [a,b]=await Promise.all(created.map(org=>scoped(pool,org,async db=>{
    await db.query('INSERT INTO projects VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',[org,projectId,'Same'])
    await db.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,500000) ON CONFLICT DO NOTHING',[org,projectId])
    return (await issue(db,org,projectId))!.key
  })))
  const budget=path+'/projects/'+projectId+'/budget'
  // Exercise statement reuse on the same physical connection, including
  // alternating organizations with an identical project id.
  for(let i=0;i<12;i++){
    const scope=await check(i%2?b:a)
    assert.equal(scope?.org,created[i%2])
    assert.equal(scope?.projectId,projectId)
    assert.equal(await check(second.key),undefined)
  }
  await request('reader',budget,{cap:0},403,'PUT')
  await request('admin',budget,{cap:500000},200,'PUT')
  const responses=await Promise.all([chat(a),chat(a)])
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,429])
  const bodies=await Promise.all(responses.map(r=>r.text()))
  assert.match(bodies[responses.findIndex(r=>r.ok)],/\[DONE\]/)
  const state=await request('admin',budget)
  assert.equal(state.cap,500000)
  assert.ok(state.spent===30000||state.held===80000)
  await request('admin',budget,{cap:1},409,'PUT')
  const extra=await request('admin',keys,{})
  const blocked=await chat(extra.key,{'X-Org-ID':created[1],'X-Project-ID':other.id})
  assert.equal(blocked.status,429)
  assert.equal((await blocked.json()).error,'project_request_limit')
  const otherChat=await chat(b)
  assert.equal(otherChat.status,200)
  await otherChat.text()
  for(const [i,org] of created.entries()){
    const counter=counterKey({org,projectId})
    assert.equal(await redis.get(counter),i===0?'3':'1')
    assert.ok(await redis.ttl(counter)>0)
  }
  const activity=path+'/projects/'+projectId+'/activity'
  await request('dev',activity,undefined,403)
  await request('eve',activity,undefined,403)
  await request('reader',activity+'?search=malformed',undefined,400)
  const data=await request('reader',activity)
  assert.equal(data.totals.requests,3)
  assert.equal(data.totals.errors,2)
  assert.equal(data.routes[0].calls,1)
  assert.ok(!JSON.stringify(data).includes('Hello'))
  const foreign=otherChat.headers.get('x-trace-id')
  assert.deepEqual((await request('reader',activity+'?search='+foreign)).history,[])
  assert.deepEqual((await request('admin',path+'/projects/'+other.id+'/activity')).history,[])
  const logs=t.mock.method(console,'log',()=>{})
  const endpoint=path+'/providers/groq'
  const gemini=path+'/providers/gemini'
  const different='/'+created[1]+'/providers/groq'
  const example={apiKey:'synthetic-groq-'+randomUUID()}
  const replacement={apiKey:'synthetic-new-'+randomUUID()}
  const save=(who:string,route:string,value:unknown,status=200)=>request(who,route,value,status,'PUT')
  const remove=(who:string,route:string,status=200)=>request(who,route,undefined,status,'DELETE')
  for(const actor of ['reader','dev','eve']){
    await save(actor,endpoint,example,403)
    await remove(actor,endpoint,403)
    await request(actor,endpoint,undefined,403)
  }
  await save('admin',path+'/providers/unknown',example,400)
  await save('admin',endpoint,{apiKey:'invalid with spaces'},400)
  assert.deepEqual(await save('admin',endpoint,example),{provider:'groq',configured:true})
  assert.deepEqual(await request('admin',endpoint),{provider:'groq',configured:true})
  assert.deepEqual(await request('admin',different),{provider:'groq',configured:false})
  const stored=async()=>scoped(pool,created[0],async db=>
    (await db.query("SELECT ciphertext FROM provider_secrets WHERE provider='groq'")).rows[0]?.ciphertext)
  const sealed=await stored()
  assert.match(sealed,/^v1\./)
  assert.equal(sealed.includes(example.apiKey),false)
  const scopeA=await authenticate(pool,'Bearer '+a)
  const scopeB=await authenticate(pool,'Bearer '+b)
  assert.ok(scopeA && scopeB)
  const readA=()=>resolveProviderKey(pool,vault,scopeA,'groq')
  assert.equal(await readA(),example.apiKey)
  assert.equal(await resolveProviderKey(pool,vault,scopeB,'groq'),undefined)
  await save('admin',gemini,{apiKey:'synthetic-gemini-'+randomUUID()})
  await save('admin',different,example)
  access.vault=undefined
  const unavailable=await save('admin',endpoint,replacement,503)
  assert.equal(unavailable.error,'vault_unavailable')
  assert.equal(JSON.stringify(unavailable).includes(replacement.apiKey),false)
  assert.equal(await stored(),sealed)
  access.vault=vault
  await save('admin',endpoint,replacement)
  assert.notEqual(await stored(),sealed)
  assert.equal(await readA(),replacement.apiKey)
  assert.equal(await resolveProviderKey(pool,vault,scopeB,'groq'),example.apiKey)
  assert.deepEqual(await remove('admin',endpoint),{provider:'groq',configured:false})
  await remove('admin',endpoint)
  assert.equal(await readA(),undefined)
  assert.equal(await stored(),undefined)
  assert.ok(await resolveProviderKey(pool,vault,scopeA,'gemini'))
  await request('admin',keys+'/'+scopeA.keyId+'/revoke',{})
  assert.equal(await resolveProviderKey(pool,vault,scopeA,'gemini'),undefined)
  const history=path+'/security-events'
  for(const actor of ['dev','eve']) await request(actor,history,undefined,403)
  for(const invalid of ['0','x','9223372036854775808','1&before=2']){
    await request('reader',history+'?before='+invalid,undefined,400)
  }
  const page=await request('reader',history)
  assert.deepEqual(page,await request('admin',history))
  for(const value of [example.apiKey,replacement.apiKey,sealed,issued.key,digest(issued.key),invite.token]){
    assert.ok(!JSON.stringify(page).includes(value))
  }
  assert.deepEqual(page.events.filter((e:any)=>e.provider==='groq').map((e:any)=>e.action),
    ['provider.remove','provider.set','provider.set'])
  const change=page.events.find((e:any)=>e.key_id===issued.id)
  assert.equal(change.action,'key.rotate')
  assert.equal(change.actor_subject,'dev')
  assert.equal(change.replacement_id,rotated.id)
  assert.deepEqual((await request('reader',history+'?before='+page.events[0].id)).events,page.events.slice(1))
  await scoped(pool,created[1],async db=>{
    const visible=await db.query('SELECT DISTINCT org_id FROM security_events')
    assert.deepEqual(visible.rows,[{org_id:created[1]}])
  })
  for(const sql of ['DELETE FROM security_events','UPDATE security_events SET action=action',
    "INSERT INTO security_events(org_id,actor_issuer,actor_subject,action,provider) VALUES ($1,'test','admin','provider.set','groq')"]){
    await assert.rejects(scoped(pool,created[0],db=>db.query(sql,sql.startsWith('INSERT')?[created[1]]:[])),{code:'42501'})
  }
  await scoped(pool,created[0],db=>db.query('UPDATE virtual_keys SET expires_at=now() WHERE id=$1',[privateKey.id]))
  await request('admin',privateKeys+'/'+privateKey.id+'/rotate',{},404)
  assert.deepEqual(await request('reader',history),page)
  // Retain the single-connection checks above, then race writers on independent sessions.
  const writers=new pg.Pool({...runtimeConnection(process.env.DATABASE_URL),max:4})
  t.after(()=>writers.end())
  access.pool=writers
  const write=async(target:string)=>fetch(url+'/organizations'+target,{
    method:'POST',headers:{Authorization:'Bearer admin','Content-Type':'application/json'},body:'{}'})
  const race=await request('admin',keys,{})
  const rotations=await Promise.all([1,2].map(()=>write(keys+'/'+race.id+'/rotate')))
  assert.deepEqual(rotations.map(r=>r.status).sort(),[200,404])
  const winner=await rotations.find(r=>r.ok)!.json()
  assert.equal(await check(race.key),undefined)
  const fresh='/'+(await request('admin','',{name:'Burst'})).org
  created.push(fresh.slice(1))
  const target=fresh+'/projects/'+(await request('admin',fresh+'/projects',{name:'Burst'})).id+'/keys'
  await save('admin',fresh+'/providers/groq',example)
  const burst=await Promise.all(Array.from({length:31},()=>write(target)))
  assert.equal(burst.filter(r=>r.status===200).length,29)
  assert.equal(burst.filter(r=>r.status===429).length,2)
  const activeKeys=await request('admin',target)
  assert.equal(activeKeys.length,29)
  await request('admin',target+'/'+activeKeys[0].id+'/rotate',{},429)
  await remove('admin',fresh+'/providers/groq')
  for(const key of activeKeys) await request('admin',target+'/'+key.id+'/revoke',{})
  const recent=await request('admin',fresh+'/security-events')
  assert.equal(recent.events.length,50)
  const earlier=await request('admin',fresh+'/security-events?before='+recent.next)
  assert.equal(earlier.next,null)
  assert.equal(earlier.events.length,10)
  assert.equal(new Set([...recent.events,...earlier.events].map(e=>e.id)).size,60)
  assert.ok(await check(winner.key))
  await save('admin',different,example)
  access.pool=pool
  const lines=logs.mock.calls.map(c=>String(c.arguments[0]))
  assert.ok(lines.some(line=>JSON.parse(line).method==='PUT'))
  for(const line of lines){
    assert.deepEqual(Object.keys(JSON.parse(line)).sort(),['durationMs','event','id','level','method','outcome','status','trace'])
    for(const secret of [example.apiKey,replacement.apiKey,sealed]) assert.equal(line.includes(secret),false)
  }
  // Disconnect only this test's Redis client. Authenticated traffic must fail closed.
  redis.destroy()
  const offline=await chat(b)
  assert.equal(offline.status,503)
  assert.equal((await offline.json()).error,'traffic_check_unavailable')
  const failure=logs.mock.calls.map(c=>JSON.parse(String(c.arguments[0])))
    .find(r=>r.outcome==='traffic_check_unavailable')
  assert.deepEqual(Object.keys(failure).sort(),['durationMs','event','id','level','method','outcome','stage','status','trace','waiting'])
  assert.equal(failure.stage,'limits started')
  assert.ok(Number.isInteger(failure.waiting)&&failure.waiting>=0)
  logs.mock.restore()
  const createDemo=()=>fetch(url+'/demo',{method:'POST'})
  access.allowDemo=async()=>false
  assert.equal((await createDemo()).status,429)
  access.allowDemo=async()=>{throw Error('limiter offline')}
  assert.equal((await createDemo()).status,503)
  access.allowDemo=async()=>true
  const demo=await (await fetch(url+'/demo',{method:'POST'})).json()
  created.push(demo.org)
  assert.equal((await check(demo.key))?.demo,true)
  await save('admin','/'+demo.org+'/providers/groq',example,403)
  await request('admin','/'+demo.org+'/projects',undefined,403)
  await scoped(pool,demo.org,db=>db.query("UPDATE organizations SET demo_until=now()-interval '1 second' WHERE org_id=$1",[demo.org]))
  assert.equal((await chat(demo.key)).status,401)
})
