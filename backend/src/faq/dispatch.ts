import type {Chat} from '@tp/contracts'
import {admit} from '../meter.ts'
import {Denied,type Access} from '../access/routes.ts'
import type {Project} from '../access/traffic.ts'
import {events} from './events.ts'

type Call={
  providers:[string,string]; access?:Access; scope:Project; id:string
  deadlineMs:number; end:number; body:Chat; replacements:Map<string,string>; shared:boolean
}

export async function dispatch(call:Call,disconnect:AbortSignal,
  write:(data:string|Uint8Array,attempt:number,signal:AbortSignal)=>Promise<void>){
  const {providers,access,scope,id,end,deadlineMs}=call
  let started=false
  for(const [index,url] of providers.entries()){
    if(end<=Date.now()||disconnect.aborted) break
    const attempt=access?await admit(access.pool,scope,id,index,deadlineMs).catch(()=>{
      throw new Denied(503,'reservation_unavailable')
    }):undefined
    if(access&&!attempt) throw new Denied(402,'budget_exhausted')
    const remaining=end-Date.now()
    if(remaining<=0||disconnect.aborted){
      await attempt?.cancelBeforeDispatch()
      break
    }
    const timeout=AbortSignal.timeout(index?remaining:Math.ceil(remaining/2))
    const signal=AbortSignal.any([timeout,disconnect])
    try{
      const upstream=await fetch(url+'/chat',{
        method:'POST',headers:{'Content-Type':'application/json','X-Attempt-ID':attempt?.id??id},
        body:JSON.stringify(call.body),signal,redirect:'error'
      })
      await attempt?.confirm(upstream.headers).catch(()=>console.error(JSON.stringify({event:'usage_pending',id})))
      if(!upstream.ok||!upstream.body){
        await upstream.body?.cancel()
        if(upstream.status===429||upstream.status>=500) continue
        break
      }
      const source=call.shared||call.replacements.size?events(upstream.body,call.replacements):upstream.body
      for await(const chunk of source){
        started=true
        await write(chunk,index+1,signal)
      }
      if(started) return
    }catch{
      if(started||disconnect.aborted) break
    }
  }
  throw new Denied(503,'providers_unavailable')
}
