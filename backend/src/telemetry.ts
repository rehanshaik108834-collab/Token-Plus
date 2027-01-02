import {finish,inRequest,requestSpan} from '@tp/tracing'
import {MeterProvider} from '@opentelemetry/sdk-metrics'
import {PrometheusExporter} from '@opentelemetry/exporter-prometheus'
import {pino} from 'pino'
import type {RequestHandler} from 'express'
import type pg from 'pg'
import {scoped} from './access/tenant.ts'

const log=pino({base:null,timestamp:false},{write:line=>console.log(line.trimEnd())})
let meter=new MeterProvider({})
let attempts=meter.getMeter('token-plus').createCounter('tp_provider_attempts')
export function providerAttempt(index:number|'groq'|'gemini',failed:boolean){
  const provider=typeof index==='number'?(index?'mock-b':'mock-a'):index
  attempts.add(1,{provider,outcome:failed?'failed':'ok'})
}
export function startMetrics(){
  meter=new MeterProvider({readers:[new PrometheusExporter({port:9464,host:'0.0.0.0'})]})
  attempts=meter.getMeter('token-plus').createCounter('tp_provider_attempts')
  for(const provider of ['mock-a','mock-b']) attempts.add(0,{provider,outcome:'failed'})
  return ()=>meter.shutdown()
}
export function observe(pool?:pg.Pool):RequestHandler{
  const metrics=meter.getMeter('token-plus')
  const count=metrics.createCounter('tp_gateway_requests')
  const declined=metrics.createCounter('tp_admission_rejections')
  declined.add(0,{reason:'admission_timeout'})
  const latency=metrics.createHistogram('tp_gateway_duration_ms')
  return (req,res,next)=>{
    const start=Date.now()
    const id=res.get('X-Request-ID')!
    const span=requestSpan()
    const trace=span.spanContext().traceId
    const events:{event:string;ms:number}[]=[]
    res.set('X-Trace-ID',trace)
    res.locals.step=(event:string)=>{
      if(!span.isRecording()) return
      const ms=Date.now()-start
      events.push({event,ms})
      span.addEvent(event,{ms})
    }
    res.once('close',()=>{
      const elapsed=Date.now()-start
      const status=res.statusCode
      const scope=res.locals.scope
      const route=scope?.purpose==='meals'?'meals':'chat'
      const cache=res.get('X-FAQ-Cache')??'none'
      const outcome=!res.writableFinished?'disconnected':status>=400?res.locals.reason??'error':
        scope&&route==='chat'&&!res.locals.complete?'incomplete':'complete'
      span.setAttributes({status,route:scope?route:'other',outcome:status>=400?'rejected':outcome})
      finish(span,status>=500||outcome==='incomplete'||outcome==='disconnected')
      if(['POST','PUT','DELETE'].includes(req.method))
        log.info({event:'request',id,trace,method:req.method,status,durationMs:elapsed,outcome,
          ...(scope&&status>=500?{stage:events.at(-1)?.event,waiting:pool?.waitingCount}:{})})
      // Do not enqueue extra database writes while shedding load.
      if(res.locals.admission) declined.add(1,{reason:res.locals.admission})
      if(!scope||!pool) return
      count.add(1,{route,outcome})
      latency.record(elapsed,{route})
      // A history outage must never retry a billable operation.
      void scoped(pool,scope.org,db=>db.query(`INSERT INTO request_history
        (org_id,project,id,trace,route,status,outcome,cache,fault,elapsed,events)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [scope.org,scope.projectId,id,trace,route,status,outcome,cache,res.locals.fault,elapsed,JSON.stringify(events)]))
        .catch(()=>log.warn({event:'history_write_failed',id}))
    })
    inRequest(span,next)
  }
}
