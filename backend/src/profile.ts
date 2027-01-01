import {performance} from 'node:perf_hooks'
import pg from 'pg'

// Sample on a separate connection. Do not queue diagnostics behind the
// transactions under observation or read statements and tenant identifiers.
export function startProfile(pool:pg.Pool,config:pg.PoolConfig){
  const observer=new pg.Pool({...config,max:1,application_name:'tp-observer',
    connectionTimeoutMillis:1500,query_timeout:1500})
  const failed=()=>console.warn(JSON.stringify({event:'profile_unavailable'}))
  observer.on('error',failed)
  let busy=false,last=performance.now(),lastResource=0
  const interval=setInterval(()=>{
    const now=performance.now()
    if(now-lastResource>=100){
      lastResource=now
      const {user,system}=process.cpuUsage()
      console.log(JSON.stringify({event:'gateway_resources',at:Date.now(),
        cpuUs:user+system,rss:process.memoryUsage.rss()}))
    }
    const lagMs=Math.max(0,Math.round(now-last-25))
    last=now
    const used=pool.totalCount-pool.idleCount
    if(!used&&!pool.waitingCount&&lagMs<10) return
    const sample={event:'pool_sample',at:Date.now(),lagMs,used,queued:pool.waitingCount}
    if(busy){
      console.log(JSON.stringify(sample))
      return
    }
    busy=true
    void observer.query(`SELECT count(*) FILTER (WHERE wait_event_type='Lock')::int AS locked,
      count(*) FILTER (WHERE state='idle in transaction')::int AS idle_tx
      FROM pg_stat_activity WHERE datname=current_database() AND usename=current_user
      AND application_name='tp-profile-gateway'`)
      .then(({rows})=>console.log(JSON.stringify({...sample,...rows[0],probeMs:Date.now()-sample.at})))
      .catch(failed).finally(()=>{busy=false})
  },25)
  interval.unref()
  return ()=>{clearInterval(interval);void observer.end()}
}
