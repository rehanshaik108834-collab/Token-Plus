import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomBytes,randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {createClient} from 'redis'
import pg from 'pg'
import {gateway} from '../src/app.ts'
import {Vault} from '../src/access/vault.ts'
import {runtimeConnection} from '../src/local-logins.ts'
import {scoped} from '../src/access/tenant.ts'
import {chatLimit} from '../src/access/traffic.ts'

test('loopback only: BYOK provider streaming, usage, failover and strict budgeting',async t=>{
  const pool=new pg.Pool(runtimeConnection(process.env.DATABASE_URL!))
  const redis=createClient({url:process.env.REDIS_URL,disableOfflineQueue:true})
  await redis.connect()
  const keys={groq:'synthetic-groq-'+randomUUID(),gemini:'synthetic-gemini-'+randomUUID()}
  const calls:string[]=[]
  let mode='success'
  const origin=(s:ReturnType<typeof createServer>)=>'http://127.0.0.1:'+(s.address() as {port:number}).port
  const mock=createServer(async(req,res)=>{
    const groq=req.url==='/openai/v1/chat/completions'
    calls.push(groq?'groq':'gemini')
    assert.equal(req.method,'POST')
    assert.equal(req.headers.authorization,groq?'Bearer '+keys.groq:undefined)
    assert.equal(req.headers['x-goog-api-key'],groq?undefined:keys.gemini)
    if(!groq) assert.equal(req.url,'/v1beta/models/gemini-3.1-flash-lite:streamGenerateContent?alt=sse')
    let raw=''
    for await(const part of req) raw+=part
    assert.ok(!raw.includes('Order #123')&&!raw.includes('synthetic-'))
    const body=JSON.parse(raw)
    const prompt=groq?body.messages[0].content:body.contents[0].parts[0].text
    assert.match(prompt,/\[\[TP_/)
    if(groq&&mode==='timeout') return
    if(groq&&mode==='auth') return void res.writeHead(401).end(keys.groq)
    if(groq&&mode==='busy') return void res.writeHead(429,{'Retry-After':'10'}).end()
    if(groq&&mode==='unavailable') return void res.writeHead(503).end()
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    const frame=(data:unknown)=>res.write('data: '+JSON.stringify(data)+'\r\n\r\n')
    if(groq){
      frame({choices:[{delta:{content:prompt.slice(0,6),reasoning:'secret thought'}}]})
      frame({choices:[{delta:{content:prompt.slice(6)}}]})
      if(mode==='slow') await wait(1450)
      if(mode==='partial') return void res.end()
      frame({choices:[{delta:{},finish_reason:'stop'}],x_groq:{usage:{prompt_tokens:12,completion_tokens:3,total_tokens:15}}})
      res.end('data: [DONE]\r\n\r\n')
    }else{
      frame({candidates:[{content:{parts:[{thought:true,text:'secret thought'},{text:'Backup '+prompt}]},finishReason:'STOP'}],
        usageMetadata:{promptTokenCount:10,candidatesTokenCount:4,thoughtsTokenCount:2,totalTokenCount:16}})
      res.end()
    }
  }).listen(0,'127.0.0.1')
  await once(mock,'listening')
  const app=gateway(['',''],2400,async()=>true,{pool,redis,vault:new Vault(randomBytes(32)),
    allowChat:chatLimit(redis,100,100000),bootstrap:'owner',verify:async subject=>({issuer:'fixture',subject}),
    providerTransport:async request=>{
      const url=new URL(request.url)
      // Unconditionally replace the origin. No path in this test contacts an external host.
      return fetch(origin(mock)+url.pathname+url.search,{method:request.method,headers:request.headers,
        body:await request.text(),signal:request.signal,redirect:'error'})
    }
  }).listen(0,'127.0.0.1')
  await once(app,'listening')
  const tenants:string[]=[]
  t.after(async()=>{
    for(const server of [app,mock]){server.close();server.closeAllConnections()}
    for(const org of tenants) await scoped(pool,org,db=>db.query('DELETE FROM organizations WHERE org_id=$1',[org]))
    await pool.end()
    redis.destroy()
  })
  const api=async(path:string,body?:unknown,method=body?'POST':'GET')=>{
    const r=await fetch(origin(app)+'/v1/organizations'+path,{method,headers:{authorization:'Bearer owner',
      'content-type':'application/json'},body:JSON.stringify(body)})
    assert.equal(r.status,200)
    return r.json()
  }
  async function setup(){
    const {org}=await api('',{name:'Fixture'})
    tenants.push(org)
    const {id}=await api('/'+org+'/projects',{name:'Support'})
    const path='/'+org+'/projects/'+id
    const {key}=await api(path+'/keys',{})
    const chat=async()=>{
      calls.length=0
      const res=await fetch(origin(app)+'/v1/chat/completions',{method:'POST',headers:{
        authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({
          model:'support',stream:true,messages:[{role:'user',content:'Order #123'}]})})
      const text=await res.text()
      assert.doesNotMatch(text,/secret thought|synthetic-|TP_/)
      return {status:res.status,text,id:res.headers.get('x-request-id')}
    }
    return {org,path,chat,budget:()=>api(path+'/budget')}
  }
  const a=await setup()
  assert.equal((await a.chat()).status,503)
  for(const provider of ['groq','gemini'] as const)
    await api('/'+a.org+'/providers/'+provider,{apiKey:keys[provider]},'PUT')
  assert.equal((await (await setup()).chat()).status,503)
  assert.deepEqual(calls,[])
  const ledger=(id:string|null)=>scoped(pool,a.org,async db=>(await db.query(
    'SELECT provider,maximum,actual,input_tokens,output_tokens,rate_version FROM attempts WHERE request_id=$1 ORDER BY provider',[id])).rows)
  const first=await a.chat()
  assert.match(first.text,/Order #123/)
  assert.match(first.text,/\[DONE\]/)
  assert.deepEqual(calls,['groq'])
  assert.deepEqual(await ledger(first.id),[{provider:'groq',maximum:4864,actual:21,input_tokens:12,output_tokens:3,rate_version:'fixture-groq-v1'}])
  mode='timeout'
  const backup=await a.chat()
  assert.deepEqual(calls,['groq','gemini'])
  assert.match(backup.text,/Backup Order #123/)
  assert.match(backup.text,/\[DONE\]/)
  const rows=await ledger(backup.id)
  assert.equal(rows.length,2)
  assert.deepEqual(rows[0],{provider:'gemini',maximum:9472,actual:50,input_tokens:10,output_tokens:6,rate_version:'fixture-gemini-v1'})
  assert.equal(rows[1].actual,null)
  for(let i=0;i<50&&(await a.budget()).spent!==71;i++) await wait(100)
  const balance=await a.budget()
  assert.equal(balance.spent,71)
  assert.equal(balance.held,4864)
  mode='slow'
  const slow=await a.chat()
  assert.match(slow.text,/\[DONE\]/)
  assert.deepEqual(calls,['groq'])
  assert.equal((await ledger(slow.id))[0].actual,21)
  for(let i=0;i<50&&(await a.budget()).spent!==92;i++) await wait(100)
  assert.equal((await a.budget()).spent,92)
  mode='partial'
  const partial=await a.chat()
  assert.match(partial.text,/Order #123/)
  assert.doesNotMatch(partial.text,/\[DONE\]/)
  assert.deepEqual(calls,['groq'])
  assert.equal((await ledger(partial.id))[0].actual,null)
  mode='auth'
  const denied=await a.chat()
  assert.equal(denied.status,502)
  assert.match(denied.text,/provider_auth_failed/)
  assert.deepEqual(calls,['groq'])
  const current=await a.budget()
  await api(a.path+'/budget',{cap:current.spent+current.held+4864},'PUT')
  mode='unavailable'
  const tight=await a.chat()
  assert.equal(tight.status,402)
  assert.deepEqual(calls,['groq'])
  assert.equal((await ledger(tight.id)).length,1)
  await api(a.path+'/budget',{cap:500000},'PUT')
  mode='busy'
  assert.match((await a.chat()).text,/Backup Order #123/)
  assert.deepEqual(calls,['groq','gemini'])
  assert.match((await a.chat()).text,/Backup Order #123/)
  assert.deepEqual(calls,['gemini'])
  await api('/'+a.org+'/providers/gemini',undefined,'DELETE')
  assert.equal((await a.chat()).status,503)
  assert.deepEqual(calls,[])
})
