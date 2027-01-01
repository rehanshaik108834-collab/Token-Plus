import {permit,retryDelay,type Outcome} from '../routing/circuit.ts'
import type {Chat} from '@tp/contracts'
import {admit} from '../meter.ts'
import {Denied,type Access} from '../access/routes.ts'
import type {Project} from '../access/traffic.ts'
import {events} from './events.ts'
import {child,finish,traceParent} from '@tp/tracing'
import {providerAttempt} from '../telemetry.ts'

type Call={
  fault?:string;step?:(event:string)=>void
  providers:[string,string]; access?:Access; scope:Project; id:string
  deadlineMs:number; end:number; body:Omit<Chat,'model'>&{model:'support'|'meal-draft'}; replacements:Map<string,string>
}

export async function dispatch(call:Call,disconnect:AbortSignal,
  write:(data:string|Uint8Array,attempt:number,signal:AbortSignal)=>Promise<void>){
  const {providers,access,scope,id,end,deadlineMs}=call
  let sent=0
  for(const [index,url] of providers.entries()){
    if(end<=Date.now()||disconnect.aborted) break
    const name=index?'Mock B':'Mock A'
    call.step?.(name+' circuit check')
    const report=access?.redis?await permit(access.redis,scope.org,index,deadlineMs).catch(()=>{
      throw new Denied(503,'routing_unavailable')
    }):undefined
    if(access?.redis&&!report){
      call.step?.(name+' skipped by circuit')
      console.log(JSON.stringify({event:'circuit_skip',id,index}))
      continue
    }
    let outcome:Outcome='neutral',started=false,writing=false,dispatched=false
    let receipt:Promise<void>|undefined
    let span:ReturnType<typeof child>
    try{
      call.step?.(name+' reserving')
      const attempt=access?await admit(access.pool,scope,id,index,deadlineMs,()=>call.step?.(name+' connection')).catch(()=>{
        throw new Denied(503,'reservation_unavailable')
      }):undefined
      if(access&&!attempt) throw new Denied(402,'budget_exhausted')
      const remaining=end-Date.now()
      if(remaining<=0||disconnect.aborted){
        await attempt?.cancelBeforeDispatch()
        break
      }
      call.step?.(name+' reserved')
      dispatched=true
      sent++
      span=child('provider.stream')
      span?.setAttribute('provider',index?'mock-b':'mock-a')
      const parent=span&&traceParent(span)
      // Keep a silent primary eligible to deliver a receipt until the original
      // deadline. The losing response can never write to the client.
      const fault=index&&call.fault!=='outage'?undefined:call.fault
      const timeout=AbortSignal.timeout(index?remaining:Math.min(fault==='timeout'?300:remaining,Math.ceil(remaining/2)))
      const signal=AbortSignal.any([timeout,disconnect])
      const stop=new AbortController()
      signal.addEventListener('abort',()=>{
        if(disconnect.aborted||!attempt||index) stop.abort()
      },{once:true})
      const transport=AbortSignal.any([AbortSignal.timeout(remaining),stop.signal])
      const request=fetch(url+'/chat',{
        method:'POST',headers:{'Content-Type':'application/json','X-Attempt-ID':attempt?.id??id,
          ...(attempt?{'X-Billing-Reference':attempt.billingRef}:{}),
          ...(parent?{traceparent:parent}:{})},
        body:JSON.stringify({...call.body,fault}),signal:transport,redirect:'error'
      }).then(async response=>{
        call.step?.(name+' headers')
        // The full reservation already committed. Start recording usage immediately
        // but never mistake a local write delay for a silent upstream.
        receipt=attempt?.confirm(response.headers)
          .catch(()=>console.error(JSON.stringify({event:'usage_pending',id})))
          .finally(()=>call.step?.(name+' receipt finished'))
        if(signal.aborted){
          await response.body?.cancel()
          throw Error('Response arrived late')
        }
        return response
      })
      const expired=new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(Error('Deadline')),{once:true}))
      const upstream=await Promise.race([request,expired])
      call.step?.(name+' HTTP '+upstream.status)
      if(!upstream.ok||!upstream.body){
        await upstream.body?.cancel().catch(()=>{})
        if(upstream.status===429) outcome=retryDelay(upstream.headers.get('retry-after'))
        else if(upstream.status>=500||upstream.status===408||upstream.ok) outcome='failed'
        else break
        continue
      }
      const reader=upstream.body.pipeThrough(new TransformStream(),{signal})
      for await(const chunk of events(reader,call.replacements)){
        signal.throwIfAborted()
        if(!started) call.step?.(name+' first output')
        started=true
        writing=true
        await write(chunk,sent,signal)
        writing=false
      }
      call.step?.(name+' completed')
      outcome='ok'
      return
    }catch(error){
      if(!dispatched||error instanceof Denied) throw error
      call.step?.(name+(disconnect.aborted?' cancelled':started?' interrupted':' failed before output'))
      if(!disconnect.aborted&&!writing) outcome='failed'
      if(started||disconnect.aborted) break
    }finally{
      if(dispatched){
        const failed=outcome==='failed'||typeof outcome==='number'
        finish(span,failed)
        if(outcome!=='neutral') providerAttempt(index,failed)
      }
      // Close a streamed request only after its write settles. Late receipts on
      // timed-out calls keep their own hold and cannot delay the next attempt.
      if(started) await receipt
      if(report) await report(outcome).catch(()=>console.error(JSON.stringify({event:'circuit_update_failed',id,index})))
      console.log(JSON.stringify({event:'route',id,index,outcome,started}))
    }
  }
  throw new Denied(503,'providers_unavailable')
}
