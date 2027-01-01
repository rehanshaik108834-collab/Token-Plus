import {checkOverdue,reconcile} from './reconcile.ts'
import {processRefund} from './agent/jobs.ts'
import {orderClient} from './agent/client.ts'
import {runtimeConnection} from './local-logins.ts'
import pg from 'pg'
import {remoteSpan,finish,shutdownTraces} from '@tp/tracing'
import {setTimeout as wait} from 'node:timers/promises'

if (!process.env.DATABASE_URL) throw Error('Independent worker requires DATABASE_URL')
const db=new pg.Pool({...runtimeConnection(process.env.DATABASE_URL), max:3, connectionTimeoutMillis:3000})
let stopping=false
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{stopping=true})
db.on('error',()=>console.error(JSON.stringify({event:'worker_connection_error'})))
// Use the second pool connection so a slow cleanup never stalls settlement.
const shutdown=new AbortController()
async function cleanup(){
  while(!stopping){
    let delay=60_000
    try {
      const {rows}=await db.query<{removed:number}>('SELECT public.purge_expired_demos() AS removed')
      const removed=rows[0].removed
      if(removed) console.log(JSON.stringify({event:'demo_cleanup',removed}))
      if(removed===100) delay=1000
    } catch {
      console.error(JSON.stringify({event:'demo_cleanup_failed'}))
    }
    await wait(delay,undefined,{signal:shutdown.signal}).catch(error=>{
      if(error.name!=='AbortError') throw error
    })
  }
}
const sweeping=cleanup()
async function refunds(){
  if(!process.env.ORDERS_URL) return
  const call=await orderClient('worker')
  while(!stopping){
    try{if(await processRefund(db,call)) continue}
    catch{console.error(JSON.stringify({event:'refund_processing_failed'}))}
    await wait(500)
  }
}
const jobs=refunds()
async function billing(){
  let nextAlert=0
  while(!stopping){
    try{
      if(Date.now()>=nextAlert){
        await checkOverdue(db)
        nextAlert=Date.now()+60000
      }
      if(await reconcile(db)) continue
    }catch{console.error(JSON.stringify({event:'reconciliation_unavailable'}))}
    await wait(1000)
  }
}
const billingJobs=billing()
try {
  let retryMs=500
  while(!stopping) {
    try {
      const start=Date.now()
      const {rows}=await db.query('SELECT * FROM public.settle_traced_attempt()')
      if(!rows.length) await wait(500)
      else finish(remoteSpan('worker.settle',rows[0].parent_context,start))
      retryMs=500
    } catch {
      // The previous transaction may have committed. Claim the next unprocessed
      // row instead of replaying a saved amount against a balance.
      console.error(JSON.stringify({event:'settlement_retry',retryMs}))
      await wait(retryMs)
      retryMs=Math.min(4000,retryMs*2)
    }
  }
} finally {
  stopping=true
  shutdown.abort()
  await Promise.all([sweeping,jobs,billingJobs])
  await db.end()
  await shutdownTraces()
}
