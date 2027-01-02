import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildRequest,consume,quote} from '../src/routing/adapters.ts'
import {chat} from '@tp/contracts'

const body=chat.parse({model:'support',stream:true,messages:[{role:'user',content:'hello'}]})
const signal=new AbortController().signal
test('fixed provider destinations, isolated headers and fixture price ceilings',async()=>{
  for(const provider of ['groq','gemini'] as const){
    const r=buildRequest(provider,'test-secret',body,signal)
    assert.equal(r.redirect,'error')
    assert.equal(r.method,'POST')
    assert.equal(r.headers.get('authorization'),provider==='groq'?'Bearer test-secret':null)
    assert.equal(r.headers.get('x-goog-api-key'),provider==='gemini'?'test-secret':null)
    assert.equal(r.url,provider==='groq'?'https://api.groq.com/openai/v1/chat/completions':
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:streamGenerateContent?alt=sse')
    assert.ok(!(await r.text()).includes('test-secret'))
    for(const [a,b] of [[0,1],[4097,1],[1,257],[1.5,2],[4,0]]) assert.throws(()=>quote(provider,a,b))
  }
  assert.equal(quote('groq',4096,256),4864)
  assert.equal(quote('gemini',4096,256),9472)
})
test('SSE tolerates fragmented UTF-8, CRLF, comments and cumulative usage',async()=>{
  const data=': hello\r\n\r\ndata: '+JSON.stringify({choices:[{delta:{content:'₹5'},finish_reason:'stop'}],
    usage:{prompt_tokens:12,completion_tokens:3,total_tokens:15}})+'\r\n\r\ndata: [DONE]\r\n\r\n'
  const response=new Response(new ReadableStream({start(c){
    for(const b of new TextEncoder().encode(data)) c.enqueue(Uint8Array.of(b))
    c.close()
  }}),{headers:{'content-type':'text/event-stream; charset=utf-8'}})
  let answer=''
  const result=await consume('groq',response,new Map(),async text=>{answer+=text},signal)
  assert.equal(answer,'₹5')
  assert.deepEqual(result,{input:12,output:3,total:15,actual:21})
})
test('unsupported, oversized or incomplete event streams cannot settle',async()=>{
  for(const response of [new Response('html'),...['a'.repeat(262145),'data: {','data: [DONE]\n\n'].map(
    s=>new Response(s,{headers:{'content-type':'text/event-stream'}}))]){
    await assert.rejects(consume('gemini',response,new Map(),async()=>{},signal))
  }
})
