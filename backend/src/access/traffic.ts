import type {createClient} from 'redis'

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

export function chatLimit(redis:ReturnType<typeof createClient>|null,requests=60,tokens=6000,concurrency=20){
  return async (scope:Project,id:string,content:string,deadlineMs:number)=>{
    if(!redis?.isReady) throw Error('Redis unavailable')
    const key=counterKey(scope),active=key+':active'
    // A simulator token is a whitespace-delimited word. Allow 32 output words
    // on each of at most two attempts. Charge the ceiling for the full window.
    const ceiling=2*(content.trim().split(/\s+/).length+32)
    const result=await redis.eval(acquire,{
      keys:[key,key+':tokens',active],
      arguments:[requests,tokens,concurrency,ceiling,deadlineMs+1000,id].map(String)
    })
    if(result!=='ok') return String(result)
    return ()=>redis.zRem(active,id)
  }
}
