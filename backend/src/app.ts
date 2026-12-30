import {admit} from './meter.ts'
import express from 'express'
import { chat } from '@tp/contracts'
import { randomUUID } from 'node:crypto'
import { management, Denied, type Access } from './access/routes.ts'
import { once } from 'node:events'

// Chat stays on simulators. Provider secrets belong only to the management API.
export function gateway(providers: [string, string], deadlineMs = 5000, ready = async () => true, access?:Access) {
  const app = express()
  app.disable('x-powered-by')
  app.use((req,res,next)=>{
    const id=randomUUID()
    res.set({'X-Request-ID':id,'Cache-Control':'no-store'})
    const start=Date.now()
    if (['POST','PUT','DELETE'].includes(req.method)) res.once('finish',()=>console.log(JSON.stringify({
      event:'request',id,method:req.method,status:res.statusCode,durationMs:Date.now()-start
    })))
    next()
  })
  app.get('/ready',async (_,res)=>{
    const ok=await ready().catch(()=>false)
    res.status(ok?200:503).json({ready:ok})
  })
  app.use(express.json({limit:'16kb'}))
  if(access) app.use('/v1',management(access))
  app.get('/health', (_,res) => {res.json({status:'ok', mode:'simulation'})})
  app.post('/v1/chat/completions', async (req,res) => {
    const id=res.get('X-Request-ID')!
    const parsed = chat.safeParse(req.body)
    if (!parsed.success) return void res.status(400).json({error:'invalid_request', id})
    const end = Date.now()+deadlineMs
    if(access){
      const allowed=await access.allowChat(res.locals.scope,id,parsed.data.messages[0].content,deadlineMs).catch(()=>{
        throw new Denied(503,'traffic_check_unavailable')
      })
      if(typeof allowed==='string') throw new Denied(429,'project_'+allowed+'_limit')
      const release=()=>void allowed().catch(()=>console.error(JSON.stringify({event:'lease_expiry_pending',id})))
      if(res.destroyed) return release()
      res.once('close',release)
    }
    const disconnect = new AbortController()
    res.on('close', () => disconnect.abort())
    for (const [index,url] of providers.entries()) {
      if(end<=Date.now() || disconnect.signal.aborted || res.destroyed) break
      const attempt=access?await admit(access.pool,res.locals.scope,id,index,deadlineMs).catch(()=>{
        throw new Denied(503,'reservation_unavailable')
      }):undefined
      if(access&&!attempt) throw new Denied(402,'budget_exhausted')
      const remaining=end-Date.now()
      if(remaining<=0 || disconnect.signal.aborted || res.destroyed){
        await attempt?.cancelBeforeDispatch()
        break
      }
      const timeout = AbortSignal.timeout(index ? remaining : Math.ceil(remaining/2))
      const signal = AbortSignal.any([timeout,disconnect.signal])
      try {
        const upstream = await fetch(url+'/chat',{
          method:'POST', headers:{'Content-Type':'application/json','X-Attempt-ID':attempt?.id??id},
          body:JSON.stringify(parsed.data),signal,redirect:'error'
        })
        // Only a matching simulator receipt is evidence. A broken connection is not free.
        await attempt?.confirm(upstream.headers).catch(()=>{
          console.error(JSON.stringify({event:'usage_pending',id}))
        })
        if (!upstream.ok || !upstream.body) {
          await upstream.body?.cancel()
          if (upstream.status === 429 || upstream.status >= 500) continue
          break
        }
        for await (const chunk of upstream.body) {
          if (!res.headersSent) res.set({'Content-Type':'text/event-stream','X-Attempts':String(index+1)})
          if (!res.write(chunk)) await once(res,'drain',{signal})
        }
        // Only the upstream [DONE] marks success. Never manufacture it after EOF.
        if (res.headersSent) return void res.end()
      } catch {
        if (disconnect.signal.aborted) return
        if (res.headersSent) return void res.end()
      }
    }
    if (!res.destroyed) res.status(503).json({error:'providers_unavailable', id})
  })
  const errors:express.ErrorRequestHandler=(err,_,res,next)=>{
    if(res.headersSent) return next(err)
    if(err instanceof Denied) {
      res.status(err.status).json({id:res.get('X-Request-ID'),error:err.message})
      return
    }
    const status=err.status===413?413:err.status===400?400:500
    res.status(status).json({id:res.get('X-Request-ID'),error:status===500?'internal_error':status===413?'body_too_large':'invalid_request'})
  }
  app.use(errors)
  return app
}
