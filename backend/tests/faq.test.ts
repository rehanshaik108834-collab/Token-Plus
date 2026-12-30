import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import type {Response} from 'express'
import {chat} from '@tp/contracts'
import {prepare,faqKey} from '../src/faq/privacy.ts'
import {events} from '../src/faq/events.ts'
import {send} from '../src/faq/share.ts'

const input=(content:string)=>chat.parse({model:'support',stream:true,messages:[{role:'user',content}]})
test('only approved public questions qualify and every sharing boundary changes the key',()=>{
  const q=input('What is your return policy?')
  assert.equal(prepare(q)?.eligible,true)
  for(const text of ['What is your return policy? order #123','My meal was rice','Order 246','what is your return policy?']){
    assert.equal(prepare(input(text))?.eligible,false)
  }
  for(const text of ['password: private','Bearer example','4111 1111 1111 1111','otp is 1234']){
    assert.equal(prepare(input(text)),undefined)
  }
  const scope={org:'one',projectId:'two',keyId:'three',faqVersion:'four',shareFaq:true}
  const key=faqKey(scope,q)
  assert.ok(!key.includes('return'))
  for(const field of ['org','projectId','keyId','faqVersion']){
    assert.notEqual(faqKey({...scope,[field]:'changed'},q),key)
  }
})

test('split UTF-8 and split placeholders restore only same-request order references',async()=>{
  const safe=prepare(input('Order #123 for case@example.test +91 9988776655'))!
  const masked=safe.body.messages[0].content
  for(const raw of ['123 for','example.test','9988776655']) assert.ok(!masked.includes(raw))
  assert.equal(safe.replacements.size,3)
  const frame=(text:string)=>'data: '+JSON.stringify({provider:'Mock A',text})+'\r\n\r\n'
  const bytes=Buffer.from([...('₹ '+masked)].map(frame).join('')+'data: [DONE]\r\n\r\n')
  const stream=new ReadableStream<Uint8Array>({start(c){
    for(const byte of bytes) c.enqueue(Uint8Array.of(byte))
    c.close()
  }})
  let result=''
  for await(const line of events(stream,safe.replacements)){
    if(!line.includes('[DONE]')) result+=JSON.parse(line.slice(6)).text
  }
  assert.equal(result,'₹ Order #123 for [email] [phone]')
})

test('a stalled subscriber is detached without holding up a healthy one',async()=>{
  function socket(writable:boolean){
    return Object.assign(new EventEmitter(),{headersSent:true,destroyed:false,
      write:()=>writable,destroy(){this.destroyed=true}}) as unknown as Response
  }
  const slow=socket(false),healthy=socket(true)
  const signal=AbortSignal.timeout(3000)
  const keepAlive=setTimeout(()=>{},3500)
  try{
    const stalled=assert.rejects(send(slow,'abc',1,signal),/Reader stalled/)
    await send(healthy,'abc',1,signal)
    assert.equal(slow.destroyed,false)
    await stalled
    assert.equal(slow.destroyed,true)
    assert.equal(healthy.destroyed,false)
    assert.equal(slow.listenerCount('drain'),0)
  }finally{clearTimeout(keepAlive)}
})
