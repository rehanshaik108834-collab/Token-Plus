// Verify a local Caddy certificate against its own CA without changing OS trust.
import {execFileSync} from 'node:child_process'
import {request} from 'node:https'
import assert from 'node:assert/strict'
const ca=execFileSync('docker',['compose','exec','-T','edge','cat','/data/caddy/pki/authorities/local/root.crt'])
const get=(path,body,key,fault)=>new Promise((resolve,reject)=>{
  const r=request({host:'127.0.0.1',servername:'localhost',port:Number(process.env.TP_HTTPS||4443),path,ca,
    method:body?'POST':'GET',headers:{Host:'localhost',...(fault?{'X-Demo-Fault':fault}:{}),'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{})}},resolve)
  r.setTimeout(12000,()=>r.destroy(Error('HTTPS timeout')))
  r.on('error',reject)
  r.end(body?JSON.stringify(body):undefined)
})
const read=async r=>{let data='';for await(const chunk of r)data+=chunk;return data}
const ready=await get('/ready')
assert.equal(ready.statusCode,200)
assert.ok(ready.socket.authorized)
assert.equal(ready.headers['x-frame-options'],'DENY')
await read(ready)
for(const path of ['/console','/metrics','/mcp','/v1/me','/v1/organizations','/v1/meals/drafts']){
  const r=await get(path)
  assert.equal(r.statusCode,404,path)
  r.resume()
}
const demo=await get('/v1/demo',{})
assert.equal(demo.statusCode,200)
const {key}=JSON.parse(await read(demo))
const content={model:'support',stream:true,messages:[{role:'user',content:'What is your return policy?'}]}
const denied=await get('/v1/chat/completions',content)
assert.equal(denied.statusCode,401)
denied.resume()
const stream=await get('/v1/chat/completions',content,key)
assert.equal(stream.statusCode,200)
let body='',first=0
for await(const chunk of stream){
  body+=chunk
  if(!first&&body.includes('"text":"')) first=performance.now()
}
assert.ok(first&&body.includes('[DONE]')&&performance.now()-first>10)
console.log('Trusted local TLS, 6 private paths blocked, unauthenticated chat denied, first text before completion')
const backup=await get('/v1/chat/completions',content,key,'timeout')
assert.equal(backup.statusCode,200)
const answer=await read(backup)
assert.ok(answer.includes('Mock B')&&answer.includes('[DONE]')&&!answer.includes('Mock A'))
console.log('Simulated timeout switched to Mock B over HTTPS')
