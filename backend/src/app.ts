import {observe} from './telemetry.ts'
import {meals} from './meals.ts'
import {prepare,faqKey} from './faq/privacy.ts'
import {dispatch} from './faq/dispatch.ts'
import {share,send} from './faq/share.ts'
import express from 'express'
import { chat } from '@tp/contracts'
import { randomUUID } from 'node:crypto'
import { management, Denied, type Access } from './access/routes.ts'
import {admission} from './access/admission.ts'

import {estimatedInput,providerChat} from './routing/provider-chat.ts'
import {limits} from './routing/contracts.ts'

// Only the isolated HTTP fixture injects providerTransport. Default deployments use simulators.
export function gateway(providers: [string, string], deadlineMs = 5000, ready = async () => true, access?:Access, gates=admission()) {
  const app = express()
  app.disable('x-powered-by')
  app.use((req,res,next)=>{
    const id=randomUUID()
    res.set({'X-Request-ID':id,'Cache-Control':'no-store'})
    next()
  })
  app.use(observe(access?.pool))
  app.get('/ready',async (_,res)=>{
    const ok=await ready().catch(()=>false)
    res.status(ok?200:503).json({ready:ok})
  })
  app.use(express.json({limit:'16kb'}))
  if(access){
    const external=express.Router()
    app.use('/v1',management(access,external,deadlineMs,gates))
    app.use(external)
    app.post('/v1/meals/drafts',meals(access,providers,deadlineMs))
  }
  app.get('/health', (_,res) => {res.json({status:'ok', mode:'simulation'})})
  app.post('/v1/chat/completions', async (req,res) => {
    const id=res.get('X-Request-ID')!
    const parsed = chat.safeParse(req.body)
    if (!parsed.success) return void res.status(400).json({error:'invalid_request', id})
    const safe=prepare(parsed.data)
    if(!safe) throw new Denied(400,'restricted_input')
    const scope=res.locals.scope
    const fault=req.get('X-Demo-Fault')
    if(fault){
      if(!scope?.demo) throw new Denied(403,'demo_only')
      if(!['timeout','interrupt','missing','outage','busy'].includes(fault)) throw new Denied(400,'invalid_fault')
      res.locals.fault=fault
    }
    const useProvider=!!access?.providerTransport&&!scope.demo
    if(useProvider&&estimatedInput(safe.body)>limits.input) throw new Denied(400,'prompt_too_large')
    const shared=!!(!useProvider&&!fault&&access?.redis&&safe.eligible&&scope.shareFaq&&
      !/no-cache|no-store/i.test(req.get('cache-control')??''))
    const end = res.locals.deadline??Date.now()+deadlineMs
    const call={providers,access,scope,id,end,deadlineMs,shared,fault,step:res.locals.step,...safe}
    if(access){
      call.step('limits started')
      const allowed=await access.allowChat(res.locals.scope,id,parsed.data.messages[0].content,deadlineMs,shared,
        useProvider?limits.output:32,useProvider?estimatedInput(safe.body):undefined).catch(()=>{
        throw new Denied(503,'traffic_check_unavailable')
      })
      call.step('limits checked')
      if(typeof allowed==='string') throw new Denied(429,'project_'+allowed+'_limit')
      const release=()=>void allowed.release().catch(()=>console.error(JSON.stringify({event:'lease_expiry_pending',id})))
      if(res.destroyed) return release()
      res.once('close',release)
      if(shared&&access.redis){
        await share(access.redis,faqKey(scope,parsed.data),id,res,end,async(signal,write)=>{
          const free=await allowed.producer()
          if(!free) throw new Denied(429,'project_concurrency_limit')
          try{await dispatch(call,signal,write)}
          finally{await free().catch(()=>{})}
        })
        return
      }
    }
    res.set('X-FAQ-Cache','bypass')
    const disconnect=new AbortController()
    res.once('close',()=>disconnect.abort())
    try{
      if(useProvider&&access) await providerChat({...call,access},disconnect.signal,(data,n,signal)=>send(res,data,n,signal))
      else await dispatch(call,disconnect.signal,(data,n,signal)=>send(res,data,n,signal))
    }catch(error){
      if(!res.headersSent&&!res.destroyed) throw error
    }
    res.end()
  })
  const errors:express.ErrorRequestHandler=(err,_,res,next)=>{
    if(res.headersSent) return next(err)
    if(err instanceof Denied) {
      res.locals.reason=err.message
      res.status(err.status).json({id:res.get('X-Request-ID'),error:err.message})
      return
    }
    const status=err.status===413?413:err.status===400?400:500
    res.status(status).json({id:res.get('X-Request-ID'),error:status===500?'internal_error':status===413?'body_too_large':'invalid_request'})
  }
  app.use(errors)
  return app
}
