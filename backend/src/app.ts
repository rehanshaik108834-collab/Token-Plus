import express from 'express'
import { chat } from '@tp/contracts'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'

// Local simulator transport only. No provider credentials are accepted.
export function gateway(providers: [string, string], deadlineMs = 5000) {
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({limit:'16kb'}))
  app.get('/health', (_,res) => {res.json({status:'ok', mode:'simulation'})})
  app.post('/v1/chat/completions', async (req,res) => {
    const id = randomUUID()
    res.set({'X-Request-ID':id,'Cache-Control':'no-store'})
    const parsed = chat.safeParse(req.body)
    if (!parsed.success) return void res.status(400).json({error:'invalid_request', id})
    const disconnect = new AbortController()
    res.on('close', () => disconnect.abort())
    const end = Date.now()+deadlineMs
    for (const [index,url] of providers.entries()) {
      const remaining = end-Date.now()
      if (remaining <= 0 || disconnect.signal.aborted) break
      const timeout = AbortSignal.timeout(index ? remaining : Math.ceil(remaining/2))
      const signal = AbortSignal.any([timeout,disconnect.signal])
      try {
        const upstream = await fetch(url+'/chat',{
          method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify(parsed.data),signal,redirect:'error'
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
  return app
}
