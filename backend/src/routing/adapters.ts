import type {Chat} from '@tp/contracts'
import type {Provider} from '../access/vault.ts'
import {displayText} from '../faq/privacy.ts'
import {decoder,requestBody,models,limits} from './contracts.ts'

// Synthetic integer units per token. Never use these prices for a live account.
export const catalog={
  groq:{model:models.groq,input:1,output:3,version:'fixture-groq-v1'},
  gemini:{model:models.gemini,input:2,output:5,version:'fixture-gemini-v1'}
} as const

export function quote(provider:Provider,input:number,output:number){
  if(!Number.isSafeInteger(input)||input<1||input>limits.input||
    !Number.isSafeInteger(output)||output<1||output>limits.output) throw Error('Usage outside fixture limits')
  const rate=catalog[provider]
  return input*rate.input+output*rate.output
}

export function buildRequest(provider:Provider,key:string,body:Chat,signal:AbortSignal){
  const headers=new Headers({'Content-Type':'application/json',Accept:'text/event-stream'})
  if(provider==='groq') headers.set('Authorization','Bearer '+key)
  else headers.set('x-goog-api-key',key)
  const url=provider==='groq'?'https://api.groq.com/openai/v1/chat/completions':
    'https://generativelanguage.googleapis.com/v1beta/models/'+catalog.gemini.model+':streamGenerateContent?alt=sse'
  return new Request(url,{method:'POST',headers,body:JSON.stringify(requestBody(provider,body)),
    signal,redirect:'error',cache:'no-store'})
}

// Bound both the total bytes and the number of events before returning a receipt.
export async function consume(provider:Provider,response:Response,mapping:Map<string,string>,
  write:(text:string)=>Promise<void>,signal:AbortSignal){
  if(!response.body||!/^text\/event-stream(?:;|$)/i.test(response.headers.get('content-type')??'')){
    await response.body?.cancel()
    throw Error('Expected SSE')
  }
  const parser=decoder(provider),display=displayText(mapping)
  const utf8=new TextDecoder('utf-8',{fatal:true})
  let pending='',size=0,frames=0
  for await(const bytes of response.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>(),{signal})){
    size+=bytes.length
    if(size>262144) throw Error('Provider response too large')
    pending=(pending+utf8.decode(bytes,{stream:true})).replaceAll('\r\n','\n')
    for(let i;(i=pending.indexOf('\n\n'))>=0;){
      const block=pending.slice(0,i)
      pending=pending.slice(i+2)
      const lines=block.split('\n').filter(line=>line.startsWith('data:'))
      if(!lines.length) continue
      if(++frames>1024) throw Error('Too many events')
      const value=lines.map(line=>line.slice(5).replace(/^ /,'')).join('\n')
      const text=display(parser.push(value))
      if(text) await write(text)
    }
  }
  if((pending+utf8.decode()).trim()) throw Error('Truncated event')
  const usage=parser.finish()
  const tail=display('',true)
  if(tail) await write(tail)
  return {...usage,actual:quote(provider,usage.input,usage.output)}
}
