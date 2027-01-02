import {z} from 'zod'
import type {Chat} from '@tp/contracts'
import type {Provider} from '../access/vault.ts'

// Protocol boundary. The fixture catalog is independent of live account prices.
export const models={groq:'openai/gpt-oss-20b',gemini:'gemini-3.1-flash-lite'} as const
export const limits={input:4096,output:256} as const
export function requestBody(provider:Provider,masked:Chat){
  if(provider==='groq') return {
    model:models.groq,messages:masked.messages,stream:true,max_completion_tokens:limits.output
  }
  return {
    contents:[{role:'user',parts:[{text:masked.messages[0].content}]}],
    generationConfig:{maxOutputTokens:limits.output,candidateCount:1}
  }
}
const count=z.number().int().nonnegative()
const groqUsage=z.object({prompt_tokens:count,completion_tokens:count,total_tokens:count})
const groq=z.object({
  choices:z.array(z.object({
    delta:z.object({content:z.string().nullish(),tool_calls:z.never().optional()}),
    finish_reason:z.literal('stop').nullish()
  })).max(1),
  x_groq:z.object({usage:groqUsage.optional()}).optional(),
  usage:groqUsage.nullish()
})
const gemini=z.object({
  candidates:z.array(z.object({
    content:z.object({parts:z.array(z.object({
      thought:z.boolean().optional(),text:z.string(),functionCall:z.never().optional()
    }))}).optional(),
    finishReason:z.literal('STOP').optional()
  })).max(1).optional(),
  usageMetadata:z.object({
    promptTokenCount:count,candidatesTokenCount:count.optional(),thoughtsTokenCount:count.optional(),totalTokenCount:count
  }).optional()
})

// One decoder per request. Feed decoded SSE data values, then validate clean EOF.
// Cumulative usage replaces the previous snapshot. Never add snapshots together.
export function decoder(provider:Provider){
  let stopped=false,done=false,visible=false,invalid=false
  let usage:{input:number;output:number;total:number}|undefined
  function push(data:string){
    if(done||invalid) throw Error('Unexpected provider data')
    if(provider==='groq'&&data==='[DONE]'){done=true;return ''}
    const raw=JSON.parse(data)
    if(!raw||raw.error) throw Error('Provider error')
    let text=''
    if(provider==='groq'){
      const event=groq.parse(raw)
      const choice=event.choices[0]
      if(stopped&&choice) throw Error('Extra choice')
      text=choice?.delta.content??''
      stopped ||= choice?.finish_reason==='stop'
      const u=event.x_groq?.usage??event.usage
      if(u&&stopped) usage={input:u.prompt_tokens,output:u.completion_tokens,total:u.total_tokens}
    }else{
      const event=gemini.parse(raw)
      const candidate=event.candidates?.[0]
      if(stopped&&candidate) throw Error('Extra candidate')
      text=candidate?.content?.parts.filter(p=>!p.thought).map(p=>p.text).join('')??''
      stopped ||= candidate?.finishReason==='STOP'
      const u=event.usageMetadata
      if(u&&stopped) usage={input:u.promptTokenCount,output:(u.candidatesTokenCount??0)+(u.thoughtsTokenCount??0),total:u.totalTokenCount}
    }
    visible ||= !!text
    return text
  }
  return {
    push(data:string){
      try{return push(data)}catch{invalid=true;throw Error('Invalid provider frame')}
    },
    finish(){
      if(invalid||!stopped||!visible||(provider==='groq'&&!done)) throw Error('Incomplete provider stream')
      done=true
      if(!usage||!usage.output||usage.input+usage.output!==usage.total||usage.output>limits.output)
        throw Error('Usage needs review')
      return usage
    }
  }
}
