import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {createServer,type ServerResponse} from 'node:http'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {runtimeConnection} from '../src/local-logins.ts'
import {scoped} from '../src/access/tenant.ts'
import {issue} from '../src/access/keys.ts'

async function until(check:()=>Promise<boolean>){
  for(let i=0;i<150;i++){
    if(await check()) return
    await wait(50)
  }
  assert.fail('Expected state never reached')
}

test('cross-process public FAQ replay, cancellation, isolation and private masking',{timeout:90000},async t=>{
  const pool=new pg.Pool(runtimeConnection(process.env.DATABASE_URL!))
  const organizations=[randomUUID(),randomUUID()]
  const project=randomUUID()
  const frame=(text:string)=>'data: '+JSON.stringify({provider:'Mock A',text})+'\n\n'
  const start=frame('First '),end=frame('last')+'data: [DONE]\n\n'
  const calls:string[]=[]
  const held:ServerResponse[]=[]
  let mode='hold'
  const mock=createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req) body+=chunk
    const prompt=JSON.parse(body).messages[0].content
    calls.push(prompt)
    res.setHeader('x-attempt-id',req.headers['x-attempt-id'] as string)
    res.setHeader('x-simulated-charge','30000')
    if(mode==='echo'){
      res.end(frame(prompt.slice(0,9))+frame(prompt.slice(9))+'data: [DONE]\n\n')
      return
    }
    res.write(start)
    if(mode==='hold') held.push(res)
    else res.end(mode==='break'?'':end)
  }).listen(0,'127.0.0.1')
  t.after(async()=>{
    mock.close();mock.closeAllConnections()
    for(const org of organizations) await scoped(pool,org,c=>c.query('DELETE FROM organizations WHERE org_id=$1',[org]))
    await pool.end()
  })
  await once(mock,'listening')
  const addr=mock.address()
  assert.ok(addr&&typeof addr!=='string')
  const url='http://127.0.0.1:'+addr.port
  async function gateway(){
    const child=fork('backend/tests/gateway.fixture.ts',[],{execArgv:['--import','tsx'],
      env:{...process.env,MOCK_A:url,MOCK_B:url,DEADLINE_MS:'40000'}})
    t.after(()=>{child.kill()})
    return (await once(child,'message',{signal:AbortSignal.timeout(30000)}))[0] as string
  }
  const hosts=await Promise.all([gateway(),gateway()])
  const [a,b]=await Promise.all(organizations.map(org=>scoped(pool,org,async c=>{
    await c.query("INSERT INTO organizations VALUES ($1,'faq')",[org])
    await c.query("INSERT INTO memberships VALUES ($1,'exercise','owner','owner')",[org])
    await c.query("INSERT INTO projects VALUES ($1,$2,'faq')",[org,project])
    await c.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,5000000)',[org,project])
    return (await issue(c,org,project))!.key
  })))
  const q='What is your return policy?'
  function send(key:string,i=0,content=q,signal?:AbortSignal,bypass=false){
    return fetch(hosts[i]+'/chat/completions',{method:'POST',signal,
      headers:{authorization:'Bearer '+key,'Content-Type':'application/json',...(bypass?{'Cache-Control':'no-store'}:{})},
      body:JSON.stringify({model:'support',stream:true,messages:[{role:'user',content}]})})
  }
  const first=await send(a)
  assert.equal(first.headers.get('x-faq-cache'),'miss')
  const group=await Promise.all(Array.from({length:49},(_,i)=>send(a,i%2)))
  for(const r of group) assert.equal(r.headers.get('x-faq-cache'),'joined')
  assert.equal(calls.length,1)
  held[0].end(end)
  for(const r of [first,...group]) assert.equal(await r.text(),start+end)
  const hit=await send(a,1)
  assert.equal(hit.headers.get('x-faq-cache'),'hit')
  assert.equal(await hit.text(),start+end)
  assert.equal(calls.length,1)
  const ledger=()=>scoped(pool,organizations[0],async c=>(await c.query('SELECT held,spent FROM budgets')).rows[0])
  await until(async()=> (await ledger()).spent===30000)
  assert.equal((await ledger()).held,0)
  console.log('50 complete replies across 2 gateways, one upstream call and one INR 3 charge')
  mode='normal'
  const policy=async(enabled:boolean,user='owner')=>fetch(hosts[0]+'/organizations/'+organizations[0]+'/projects/'+project+'/faq',{
    method:'PUT',headers:{authorization:'Bearer '+user,'content-type':'application/json'},body:JSON.stringify({enabled})})
  assert.equal((await policy(false,'stranger')).status,403)
  assert.equal((await policy(true)).status,200)
  const check=async(r:Response,status:string)=>{
    assert.equal(r.headers.get('x-faq-cache'),status)
    assert.equal(await r.text(),start+end)
  }
  await check(await send(a,1),'miss')
  await check(await send(b),'miss')
  await check(await send(b,1,q,undefined,true),'bypass')
  assert.equal((await policy(false)).status,200)
  await check(await send(a),'bypass')
  assert.equal(calls.length,5) // first, invalidated, second tenant, no-store and disabled

  const cancelQ='How do I request a refund?'
  mode='hold'
  const one=new AbortController(),two=new AbortController()
  const left=await send(b,0,cancelQ,one.signal)
  const right=await send(b,1,cancelQ,two.signal)
  assert.equal(right.headers.get('x-faq-cache'),'joined')
  one.abort()
  await wait(250)
  assert.equal(held[1].destroyed,false)
  two.abort()
  await until(async()=>held[1].destroyed)
  assert.equal(left.status,200)
  mode='break'
  const broken=await send(b,1,cancelQ)
  assert.equal(await broken.text(),start)
  mode='normal'
  await check(await send(b,0,cancelQ),'miss')
  mode='echo'
  const secret='Order #123 for user@example.com'
  for(const r of await Promise.all([send(b,0,secret),send(b,1,secret)])){
    assert.equal(r.headers.get('x-faq-cache'),'bypass')
    const text=(await r.text()).split('\n\n').filter(line=>line.startsWith('data: {'))
      .map(line=>JSON.parse(line.slice(6)).text).join('')
    assert.equal(text,'Order #123 for [email]')
  }
  assert.equal(calls.length,10)
  assert.ok(calls.slice(-2).every(s=>!s.includes('user@example.com')&&!s.includes('Order #123')))
  assert.equal((await send(b,0,'password: private')).status,400)
  assert.equal(calls.length,10)
})
