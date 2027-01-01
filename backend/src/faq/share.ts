import type {createClient} from 'redis'
import type {Response} from 'express'
import {setTimeout as wait} from 'node:timers/promises'
import {once} from 'node:events'
import {Denied} from '../access/routes.ts'
import {timed} from '@tp/tracing'

type Redis=ReturnType<typeof createClient>
type Produce=(signal:AbortSignal,write:(chunk:string|Uint8Array,attempt:number)=>Promise<void>)=>Promise<void>
type Entry={data?:string;attempt?:number;status?:number;error?:string}
const done='data: [DONE]\n\n'

// The Redis hash tag keeps ownership, subscribers and bounded replay in one slot.
// Each generation gets its own log. A stale producer cannot write into a new run.
const join=`
  local cached=redis.call('GET',KEYS[1])
  if cached then return {'hit',cached} end
  local leader=redis.call('GET',KEYS[2])
  if not leader then
    leader=ARGV[1]
    redis.call('SET',KEYS[2],leader,'PX',ARGV[2])
    redis.call('DEL',KEYS[3])
  end
  redis.call('SADD',KEYS[3],ARGV[1])
  redis.call('PEXPIRE',KEYS[3],ARGV[2])
  if leader==ARGV[1] then return {'miss',leader} end
  return {'joined',leader}`
const append=`
  if redis.call('GET',KEYS[2])~=ARGV[1] then return 0 end
  redis.call('RPUSH',KEYS[4],ARGV[2])
  redis.call('PEXPIRE',KEYS[4],ARGV[3])
  if ARGV[4]~='open' then
    if ARGV[4]=='complete' then
      redis.call('SET',KEYS[1],ARGV[1],'EX',60)
      redis.call('EXPIRE',KEYS[4],65)
    end
    redis.call('DEL',KEYS[2],KEYS[3])
  end
  return 1`
const leave=`
  if redis.call('GET',KEYS[2])~=ARGV[1] then return end
  redis.call('SREM',KEYS[3],ARGV[2])
  if redis.call('SCARD',KEYS[3])==0 then redis.call('DEL',KEYS[2],KEYS[3]) end`

// A slow reader waits only on its own socket. Its cursor never blocks the producer.
export async function send(res:Response,data:string|Uint8Array,attempt:number,signal:AbortSignal){
  if(signal.aborted||res.destroyed) throw Error('Reader gone')
  if(!res.headersSent) res.set({'Content-Type':'text/event-stream','X-Attempts':String(attempt)})
  if(data===done&&res.locals) res.locals.complete=true
  if(!res.write(data)){
    const drain=AbortSignal.any([signal,AbortSignal.timeout(1500)])
    try{await once(res,'drain',{signal:drain})}
    catch{res.destroy();throw Error('Reader stalled')}
  }
}

export async function share(redis:Redis,key:string,id:string,res:Response,deadline:number,produce:Produce){
  const keys=[key+':cache',key+':leader',key+':readers']
  const ttl=String(Math.max(1,deadline-Date.now())+5000)
  const [state,run]=await timed('redis.faq',()=>redis.eval(join,{keys,arguments:[id,ttl]})).catch(()=>{
    throw new Denied(503,'faq_unavailable')
  }) as string[]
  const log=key+':frames:'+run
  const cancel=new AbortController()
  const reader=AbortSignal.any([cancel.signal,AbortSignal.timeout(Math.max(1,deadline-Date.now()))])
  const stop=()=>cancel.abort()
  res.once('close',stop)
  if(res.destroyed) stop()
  res.set('X-FAQ-Cache',state)
  res.locals.step('FAQ '+state)

  async function pump(){
    const upstream=new AbortController()
    // Poll ownership even during a silent provider call, including remote departures.
    let checking=false
    const monitor=setInterval(()=>{
      if(checking) return
      checking=true
      void redis.get(keys[1]).then(owner=>{if(owner!==run) upstream.abort()}).catch(()=>upstream.abort()).finally(()=>{checking=false})
    },75)
    const publish=async(entry:Entry,phase:string)=>{
      const ok=await redis.eval(append,{keys:[...keys,log],arguments:[run,JSON.stringify(entry),ttl,phase]})
      if(!ok) throw Error('Lease lost')
    }
    try{
      await produce(upstream.signal,async(data,attempt)=>{
        if(typeof data!=='string') throw Error('Expected normalized frame')
        await publish({data,attempt},data===done?'complete':'open')
      })
    }catch(e){
      const err=e instanceof Denied?e:new Denied(503,'faq_unavailable')
      await publish({status:err.status,error:err.message},'failed').catch(()=>{})
    }finally{clearInterval(monitor)}
  }
  if(state==='miss') void pump()
  let offset=0
  try{
    while(!reader.aborted){
      const frames=await redis.lRange(log,offset,offset+15)
      if(!frames.length){
        if(state==='hit') throw new Denied(503,'faq_expired')
        await wait(20,undefined,{signal:reader})
        continue
      }
      for(const raw of frames){
        const entry:Entry=JSON.parse(raw)
        if(entry.error) throw new Denied(entry.status!,entry.error)
        await send(res,entry.data!,entry.attempt!,reader)
        offset++
        if(entry.data===done){res.end();return}
      }
    }
    throw new Denied(504,'faq_timeout')
  }catch(e){
    if(res.headersSent||res.destroyed){res.end();return}
    if(e instanceof Denied) throw e
    throw new Denied(reader.aborted?504:503,'faq_unavailable')
  }finally{
    res.off('close',stop)
    if(state!=='hit') await redis.eval(leave,{keys,arguments:[run,id]}).catch(()=>{})
  }
}
