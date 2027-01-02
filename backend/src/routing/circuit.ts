import type {createClient} from 'redis'
import {randomUUID} from 'node:crypto'
import {timed} from '@tp/tracing'

type Redis=ReturnType<typeof createClient>
export type Outcome='ok'|'failed'|'neutral'|number

// Redis owns the clock and elects one recovery probe across gateway processes.
// A new epoch invalidates every older in-flight response when the circuit trips.
const clock=`
  local k=KEYS[1]
  local t=redis.call('TIME')
  local now=t[1]*1000+math.floor(t[2]/1000)
  local epoch=redis.call('HGET',k,'epoch')
  local paused=tonumber(redis.call('HGET',k,'until') or '0')
`
const acquire=clock+`
  if paused>now then return false end
  if not epoch or paused>0 then
    epoch=ARGV[1]
    redis.call('HSET',k,'epoch',epoch)
  end
  if paused>0 then
    redis.call('HSET',k,'until',now+tonumber(ARGV[2]))
  end
  redis.call('PEXPIRE',k,tonumber(ARGV[2])+60000)
  return epoch`
const report=clock+`
  if epoch~=ARGV[1] then return 0 end
  local result=ARGV[2]
  if result=='ok' then
    redis.call('HDEL',k,'until','errors')
    return 1
  end
  if result=='neutral' then
    if paused>0 then redis.call('HSET',k,'until',now) end
    return 1
  end
  if result=='failed' and paused==0 and redis.call('HINCRBY',k,'errors',1)<4 then return 1 end
  local delay=tonumber(result) or 5000
  redis.call('HSET',k,'until',now+delay,'epoch',ARGV[3])
  redis.call('PEXPIRE',k,delay+60000)
  return 1`

export function retryDelay(header:string|null,now=Date.now()){
  const value=header?.trim()??''
  const ms=/^\d+$/.test(value)?Number(value)*1000:
    value.endsWith(' GMT')?Date.parse(value)-now:NaN
  return Number.isNaN(ms)?5000:Math.min(3600000,Math.max(1000,ms))
}

export async function permit(redis:Redis,org:string,index:number|'groq'|'gemini',deadlineMs:number){
  const keys=['tp:circuit:v1:'+org+':'+(typeof index==='number'?'mock-'+index:index)]
  const epoch=await timed('redis.circuit',()=>redis.eval(acquire,{keys,arguments:[randomUUID(),String(deadlineMs+1000)]}))
  if(typeof epoch!=='string') return
  return (result:Outcome)=>redis.eval(report,{keys,arguments:[epoch,String(result),randomUUID()]})
}
