import {extract} from './meals.ts'
import express from 'express'
import {finish,remoteSpan} from '@tp/tracing'
import { setTimeout as delay } from 'node:timers/promises'

export function simulator(name: string, latency = 40) {
  const app = express()
  app.use(express.json({limit:'16kb'}))
  // Simulator only. Keep a bounded statement independent of the stream receipt.
  const receipts=new Map<string,{amount:number;until:number}>()
  app.post('/billing/lookup',(req,res)=>{
    const ref=req.body?.ref
    const row=receipts.get(ref)
    res.set('Cache-Control','no-store')
    if(!row||row.until<=Date.now()) return void res.sendStatus(404)
    res.json({ref,provider:name==='Mock A'?'mock-a':'mock-b',amount:row.amount})
  })
  app.post('/chat', async (req, res) => {
    const span=remoteSpan('mock.chat',req.get('traceparent'))
    res.once('close',()=>finish(span,res.statusCode>=400||!res.writableFinished))
    const attempt=req.get('X-Attempt-ID')
    if(req.body.fault==='timeout'){await delay(800);return void res.sendStatus(504)}
    if(req.body.fault==='outage') return void res.sendStatus(503)
    const ref=req.get('X-Billing-Reference')
    if(ref&&/^[0-9a-f-]{36}$/.test(ref)&&!receipts.has(ref)){
      if(receipts.size>=10000) receipts.delete(receipts.keys().next().value!)
      receipts.set(ref,{amount:req.body.fault==='busy'?0:30000,until:Date.now()+3600000})
    }
    if(attempt&&req.body.fault!=='missing') res.set({'X-Attempt-ID':attempt,'X-Simulated-Charge':req.body.fault==='busy'?'0':'30000'})
    if (req.body.fault === 'busy') return void res.sendStatus(429)
    const question = req.body.messages[0].content
    if(req.body.model==='meal-draft'){
      const text=JSON.stringify(extract(question,name==='Mock A'))
      res.type('text/event-stream')
      await delay(latency)
      res.end('data: '+JSON.stringify({provider:name,text})+'\n\ndata: [DONE]\n\n')
      return
    }
    const answer = /return|refund/i.test(question)
      ? 'You can return an unused item within 30 days. Open Orders and select Request return.'
      : 'Select an order in Orders to track a delivery or request a return.'
    res.set('Content-Type','text/event-stream')
    for (const word of answer.match(/\S+\s*/g) ?? []) {
      if (res.destroyed) return
      res.write('data: '+JSON.stringify({provider:name, text:word})+'\n\n')
      if (req.body.fault === 'interrupt') return void res.end()
      await delay(latency)
    }
    res.end('data: [DONE]\n\n')
  })
  return app
}

