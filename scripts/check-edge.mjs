import {get,read} from './local-https.mjs'
import assert from 'node:assert/strict'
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
