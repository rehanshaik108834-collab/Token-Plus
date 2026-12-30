import type {createClient} from 'redis'

export type Project={org:string;projectId:string}
export const counterKey=({org,projectId}:Project)=>'tp:v1:chat:'+org+':'+projectId

// One atomic window per authenticated project, shared by all of its keys.
export function chatLimit(redis:ReturnType<typeof createClient>|null,limit=60){
  return async (scope:Project)=>{
    if(!redis?.isReady) throw Error('Redis unavailable')
    const count=await redis.eval(`
      local n=redis.call('INCR',KEYS[1])
      if n==1 then redis.call('EXPIRE',KEYS[1],60) end
      return n`,{keys:[counterKey(scope)]})
    return Number(count)<=limit
  }
}
