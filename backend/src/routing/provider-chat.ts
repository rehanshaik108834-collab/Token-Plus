import type {Chat} from '@tp/contracts'
import {randomUUID} from 'node:crypto'
import {traceParent} from '@tp/tracing'
import {resolveProviderKey} from '../access/providers.ts'
import {Denied,type Access} from '../access/routes.ts'
import {scoped} from '../access/tenant.ts'
import {reserveWithReference,recordUsage} from '../database.ts'
import {permit,retryDelay,type Outcome} from './circuit.ts'
import {buildRequest,catalog,consume,quote} from './adapters.ts'
import {limits} from './contracts.ts'
import {providerAttempt} from '../telemetry.ts'

export type Transport=(request:Request)=>Promise<Response>
type Scope=Parameters<typeof resolveProviderKey>[2]
type Call={access:Access;scope:Scope;body:Chat;replacements:Map<string,string>;id:string;end:number;deadlineMs:number}
type Write=(data:string,attempt:number,signal:AbortSignal)=>Promise<void>

// This is an admission estimate only. Always reserve the full fixture ceiling.
export function estimatedInput(body:Chat){
  return Buffer.byteLength(body.messages[0].content,'utf8')+64
}

export async function providerChat(call:Call,disconnect:AbortSignal,write:Write){
  const {access,scope,body,replacements,id,end,deadlineMs}=call
  const {pool,vault,providerTransport:transport,redis}=access
  if(!vault||!transport||!redis||scope.demo||scope.purpose!=='chat') throw new Denied(503,'provider_unconfigured')
  if(estimatedInput(body)>limits.input) throw new Denied(400,'prompt_too_large')
  let sent=0
  for(const provider of ['groq','gemini'] as const){
    if(disconnect.aborted||Date.now()>=end) break
    const key=await resolveProviderKey(pool,vault,scope,provider).catch(()=>{throw new Denied(503,'credential_unavailable')})
    if(!key) continue
    const report=await permit(redis,scope.org,provider,deadlineMs).catch(()=>{throw new Denied(503,'routing_unavailable')})
    if(!report) continue
    let outcome:Outcome='neutral',visible=false,dispatched=false
    let firstTextTimer:NodeJS.Timeout|undefined
    try{
      const attempt=randomUUID(),maximum=quote(provider,limits.input,limits.output)
      const held=await scoped(pool,scope.org,db=>reserveWithReference(db,scope,attempt,maximum,{
        requestId:id,provider,rate:catalog[provider].version,reviewMs:deadlineMs+5000,parent:traceParent()
      })).catch(()=>{throw new Denied(503,'reservation_unavailable')})
      if(!held) throw new Denied(402,'budget_exhausted')
      const remaining=end-Date.now()
      if(remaining<=0||disconnect.aborted){
        await scoped(pool,scope.org,db=>recordUsage(db,scope,attempt,0))
        break
      }
      // Leave time for a backup only until the first visible text.
      const silence=new AbortController()
      if(provider==='groq') firstTextTimer=setTimeout(()=>silence.abort(),Math.ceil(remaining/2))
      const signal=AbortSignal.any([silence.signal,AbortSignal.timeout(remaining),disconnect])
      const request=buildRequest(provider,key,body,signal)
      sent++
      dispatched=true
      const response=await transport(request)
      if(!response.ok){
        await response.body?.cancel().catch(()=>{})
        if(response.status===429) outcome=retryDelay(response.headers.get('retry-after'))
        else if(response.status===408||response.status>=500) outcome='failed'
        else throw new Denied(502,[401,403].includes(response.status)?'provider_auth_failed':'provider_rejected')
        continue
      }
      const usage=await consume(provider,response,replacements,async text=>{
        clearTimeout(firstTextTimer)
        visible=true
        await write('data: '+JSON.stringify({provider,text})+'\n\n',sent,signal)
      },signal)
      // A receipt may race owner review. Never replace an existing charge.
      const result=await scoped(pool,scope.org,db=>db.query(
        'UPDATE attempts SET actual=$4,input_tokens=$5,output_tokens=$6 WHERE org_id=$1 AND project=$2 AND id=$3 AND actual IS NULL',
        [scope.org,scope.projectId,attempt,usage.actual,usage.input,usage.output]))
      if(!result.rowCount) throw new Denied(503,'receipt_conflict')
      outcome='ok'
      await write('data: [DONE]\n\n',sent,signal)
      return
    }catch(error){
      if(error instanceof Denied||!dispatched) throw error
      if(disconnect.aborted) return
      outcome='failed'
      if(visible) return
    }finally{
      clearTimeout(firstTextTimer)
      if(dispatched&&outcome!=='neutral') providerAttempt(provider,outcome!=='ok')
      await report(outcome).catch(()=>console.error(JSON.stringify({event:'circuit_update_failed',id,provider})))
    }
  }
  throw new Denied(503,sent?'providers_unavailable':'provider_unavailable')
}
