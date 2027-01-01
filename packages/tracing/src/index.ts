import {AsyncLocalStorage} from 'node:async_hooks'
import {ROOT_CONTEXT,SpanKind,SpanStatusCode,trace,type Span} from '@opentelemetry/api'
import {BatchSpanProcessor,TracerProvider} from '@opentelemetry/sdk-trace'
import {OTLPTraceExporter} from '@opentelemetry/exporter-trace-otlp-http'
import {resourceFromAttributes} from '@opentelemetry/resources'

const service=process.env.TP_TRACE_SERVICE
const enabled=!!service&&['gateway','worker','mock-a','mock-b'].includes(service)
const provider=new TracerProvider(enabled?{
  resource:resourceFromAttributes({'service.name':'token-plus.'+service}),
  spanProcessors:[new BatchSpanProcessor({
    exporter:new OTLPTraceExporter({url:'http://jaeger:4318/v1/traces',timeoutMillis:1500}),
    maxQueueSize:2048,maxExportBatchSize:128,scheduledDelayMillis:500,exportTimeoutMillis:2000
  })]
}:{})
const tracer=provider.getTracer('token-plus')
const current=new AsyncLocalStorage<Span>()
export const shutdownTraces=()=>provider.shutdown()

// Never accept caller-supplied trace context at the public gateway.
export const requestSpan=()=>tracer.startSpan('gateway.request',{kind:SpanKind.SERVER},ROOT_CONTEXT)
export function inRequest<T>(span:Span,fn:()=>T){
  return enabled?current.run(span,fn):fn()
}
export function traceParent(span=current.getStore()){
  if(!enabled||!span) return
  const {traceId,spanId}=span.spanContext()
  return '00-'+traceId+'-'+spanId+'-01'
}
export function parseParent(value?:string|null){
  const parts=value?.match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-01$/)
  if(!parts||/^0+$/.test(parts[1])||/^0+$/.test(parts[2])) return
  return {traceId:parts[1],spanId:parts[2],traceFlags:1,isRemote:true}
}
export function remoteSpan(name:'mock.chat'|'worker.settle',value?:string|null,startTime?:number){
  const parent=parseParent(value)
  if(enabled&&parent) return tracer.startSpan(name,{
    kind:name==='mock.chat'?SpanKind.SERVER:SpanKind.CONSUMER,startTime
  },trace.setSpanContext(ROOT_CONTEXT,parent))
}
type Operation='postgres.acquire'|'postgres.transaction'|'redis.limits'|'redis.circuit'|'redis.faq'|'provider.stream'
export function child(name:Operation){
  const parent=current.getStore()
  if(parent) return tracer.startSpan(name,{kind:SpanKind.CLIENT},trace.setSpan(ROOT_CONTEXT,parent))
}
export function finish(span:Span|undefined,failed=false){
  if(failed) span?.setStatus({code:SpanStatusCode.ERROR})
  span?.end()
}
export function timed<T>(name:Operation,fn:()=>Promise<T>):Promise<T>{
  const span=child(name)
  if(!span) return fn()
  return current.run(span,async()=>{
    try{const result=await fn();finish(span);return result}
    catch(error){finish(span,true);throw error}
  })
}
