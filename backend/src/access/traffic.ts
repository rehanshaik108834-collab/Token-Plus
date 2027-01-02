import type {createClient} from 'redis'
import {timed} from '@tp/tracing'

export type Project={org:string;projectId:string}
export const counterKey=({org,projectId}:Project)=>'tp:v2:chat:{'+org+':'+projectId+'}'

// One Redis round trip. All three keys share a cluster slot. Server time avoids clock skew.
const acquire=`
  local count=redis.call('INCR',KEYS[1])
  if count==1 then redis.call('EXPIRE',KEYS[1],60) end
  if count>tonumber(ARGV[1]) then return 'request' end
  local clock=redis.call('TIME')
  local now=clock[1]*1000+math.floor(clock[2]/1000)
  redis.call('ZREMRANGEBYSCORE',KEYS[3],'-inf',now)
  if redis.call('ZCARD',KEYS[3])>=tonumber(ARGV[3]) then return 'concurrency' end
  local used=tonumber(redis.call('GET',KEYS[2]) or '0')
  local cost=tonumber(ARGV[4])
  if used+cost>tonumber(ARGV[2]) then return 'token' end
  redis.call('INCRBY',KEYS[2],cost)
  if used==0 then redis.call('EXPIRE',KEYS[2],60) end
  redis.call('ZADD',KEYS[3],now+tonumber(ARGV[5]),ARGV[6])
  local last=redis.call('ZRANGE',KEYS[3],-1,-1,'WITHSCORES')
  redis.call('PEXPIREAT',KEYS[3],last[2])
  return 'ok'`

// Only the elected FAQ producer takes an upstream slot. Its lifetime is
// independent of the reader that started the stream.
export async function reserveStream(redis:ReturnType<typeof createClient>,scope:Project,id:string,deadlineMs:number,limit:number){
  const key=counterKey(scope)+':active'
  const ok=await redis.eval(`
    local clock=redis.call('TIME')
    local now=clock[1]*1000+math.floor(clock[2]/1000)
    redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now)
    if redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[1]) then return 0 end
    redis.call('ZADD',KEYS[1],now+tonumber(ARGV[2]),ARGV[3])
    local last=redis.call('ZRANGE',KEYS[1],-1,-1,'WITHSCORES')
    redis.call('PEXPIREAT',KEYS[1],last[2])
    return 1`,{keys:[key],arguments:[String(limit),String(deadlineMs+1000),id]})
  if(ok===1) return ()=>redis.zRem(key,id)
}

export function chatLimit(redis:ReturnType<typeof createClient>|null,requests=60,tokens=6000,concurrency=20){
  return async (scope:Project,id:string,content:string,deadlineMs:number,publicReader=false,output=32,input?:number)=>{
    if(!redis?.isReady) throw Error('Redis unavailable')
    const key=counterKey(scope),active=key+(publicReader?':faq-readers':':active')
    // A simulator token is a whitespace-delimited word. Allow the route output ceiling
    // on each of at most two attempts. Charge the ceiling for the full window.
    const ceiling=2*((input??content.trim().split(/\s+/).length)+output)
    const result=await timed('redis.limits',()=>redis.eval(acquire,{
      keys:[key,key+':tokens',active],
      arguments:[requests,tokens,publicReader?60:concurrency,ceiling,deadlineMs+1000,id].map(String)
    }))
    if(result!=='ok') return String(result)
    return {
      release:()=>redis.zRem(active,id),
      producer:()=>reserveStream(redis,scope,id,deadlineMs,concurrency)
    }
  }
}
