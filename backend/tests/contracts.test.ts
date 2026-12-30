import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chat} from '@tp/contracts'
import {prepare} from '../src/faq/privacy.ts'
import {requestBody,decoder} from '../src/routing/contracts.ts'

test('offline provider bodies use the masked prompt and bounded output',()=>{
  const {body}=prepare(chat.parse({model:'support',stream:true,messages:[{role:'user',content:'Order #123'}]}))!
  for(const provider of ['groq','gemini'] as const){
    const req=JSON.stringify(requestBody(provider,body))
    assert.ok(req.includes('[[TP_')&&!req.includes('Order #123'))
    assert.match(req,/":256/)
  }
})

test('Groq requires a stop, final accounting and terminal marker',()=>{
  const d=decoder('groq')
  assert.equal(d.push(JSON.stringify({choices:[{delta:{content:'Hi',reasoning:'internal'}}]})),'Hi')
  d.push(JSON.stringify({choices:[{delta:{},finish_reason:'stop'}],
    x_groq:{usage:{prompt_tokens:4,completion_tokens:7,total_tokens:11}}}))
  assert.throws(()=>d.finish(),/Incomplete/)
  d.push('[DONE]')
  assert.deepEqual(d.finish(),{input:4,output:7,total:11})
})

test('Gemini hides thought parts and counts thought tokens once at EOF',()=>{
  const d=decoder('gemini')
  assert.equal(d.push(JSON.stringify({candidates:[{content:{parts:[{text:'secret',thought:true},{text:'Hi'}]}}],
    usageMetadata:{promptTokenCount:3,totalTokenCount:3}})),'Hi')
  d.push(JSON.stringify({candidates:[{finishReason:'STOP'}],usageMetadata:{
    promptTokenCount:3,candidatesTokenCount:2,thoughtsTokenCount:4,totalTokenCount:9}}))
  assert.deepEqual(d.finish(),{input:3,output:6,total:9})
})

test('missing, inconsistent or excessive usage and unsafe finishes fail closed',()=>{
  for(const usageMetadata of [undefined,{promptTokenCount:2,candidatesTokenCount:1,totalTokenCount:4},
    {promptTokenCount:2,candidatesTokenCount:257,totalTokenCount:259}]){
    const d=decoder('gemini')
    d.push(JSON.stringify({candidates:[{content:{parts:[{text:'Hello'}]},finishReason:'STOP'}],usageMetadata}))
    assert.throws(()=>d.finish(),/review/)
  }
  assert.throws(()=>decoder('gemini').push('{"candidates":[{"finishReason":"SAFETY"}]}'),/Invalid/)
  assert.throws(()=>decoder('groq').push('{"choices":[{"delta":{},"finish_reason":"length"}]}'),/Invalid/)
})
