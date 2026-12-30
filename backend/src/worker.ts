import {runtimeConnection} from './local-logins.ts'
import pg from 'pg'
import {settleNext} from './database.ts'
import {setTimeout as wait} from 'node:timers/promises'

if (!process.env.DATABASE_URL) throw Error('Independent worker requires DATABASE_URL')
const db=new pg.Pool({...runtimeConnection(process.env.DATABASE_URL), max:2, connectionTimeoutMillis:3000})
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
try {
  while(!stopping) {
    if (!await settleNext(db)) await wait(500)
  }
} finally {
  stopping=true
  shutdown.abort()
  await sweeping
  await db.end()
}
