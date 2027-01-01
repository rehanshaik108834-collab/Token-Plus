import {startMetrics} from './telemetry.ts'
import {shutdownTraces} from '@tp/tracing'
import {orderClient} from './agent/client.ts'
import express from 'express'
import {fileURLToPath} from 'node:url'
import {loadVault} from './access/vault.ts'
import {chatLimit} from './access/traffic.ts'
import {admission,poolCapacity} from './access/admission.ts'
import {runtimeConnection} from './local-logins.ts'
import { gateway } from './app.ts'
import { configuredVerifier } from './access/identity.ts'
import {scoped} from './access/tenant.ts'
import pg from 'pg'
import { createClient } from 'redis'

const env=process.env
if(!env.DATABASE_URL && (env.HOST??'127.0.0.1')!=='127.0.0.1')
  throw Error('Standalone simulator requires loopback')
const capacity=poolCapacity(env.GATEWAY_DB_POOL_MAX)
const db=env.DATABASE_URL?new pg.Pool({...runtimeConnection(env.DATABASE_URL),max:capacity,
  application_name:env.TP_PROFILE==='local'?'tp-profile-gateway':'tp-gateway',
  connectionTimeoutMillis:1500,query_timeout:1500}):null
const redis=env.REDIS_URL?createClient({url:env.REDIS_URL,disableOfflineQueue:true}):null
db?.on('error',()=>console.error(JSON.stringify({event:'db_unavailable'})))
redis?.on('error',()=>console.error(JSON.stringify({event:'redis_unavailable'})))
if(redis) void redis.connect().catch(()=>console.error(JSON.stringify({event:'redis_connect_failed'})))
let draining=false
const stopProfile=db&&env.TP_PROFILE==='local'
  ?(await import('./profile.ts')).startProfile(db,runtimeConnection(env.DATABASE_URL!)):undefined
async function ready(){
  if(draining) return false
  if(db) await scoped(db,'00000000-0000-0000-0000-000000000000',client=>
    client.query('SELECT k.id FROM virtual_keys k, project_grants g LIMIT 0'))
  return !redis || (redis.isReady && await redis.ping()==='PONG')
}
async function allowDemo(ip:string){
  if(!redis?.isReady) throw Error('Demo limiter unavailable')
  const count=await redis.eval(`
    local n=redis.call('INCR',KEYS[1])
    if n==1 then redis.call('EXPIRE',KEYS[1],60) end
    return n`,{keys:['tp:demo:create:'+ip]})
  return Number(count)<=10
}
const vault=await loadVault(env.TP_VAULT_KEY_FILE)
const closeMetrics=env.TP_METRICS==='1'?startMetrics():undefined
const app=gateway([env.MOCK_A??'http://127.0.0.1:4101',env.MOCK_B??'http://127.0.0.1:4102'],
  Number(env.DEADLINE_MS??5000),ready,db?{orders:env.ORDERS_URL?await orderClient('gateway'):undefined,pool:db,redis:redis??undefined,vault,allowChat:chatLimit(redis),allowDemo,verify:configuredVerifier(env),bootstrap:env.OWNER_SUBJECT}:undefined,
  admission(capacity))
if(db){
  const dist=fileURLToPath(new URL('../../frontend/dist/',import.meta.url))
  app.use('/assets',express.static(dist+'assets'))
  app.get(env.TP_LOCAL_OIDC==='1'?['/console','/support','/demo']:['/support','/demo'],(_,res)=>{
    res.set({'Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'})
    res.sendFile(dist+'index.html')
  })
}
const server=app.listen(Number(env.PORT??4100),env.HOST??'127.0.0.1')
function shutdown(){
  if(draining) return
  draining=true
  stopProfile?.()
  const limit=setTimeout(()=>server.closeAllConnections(),8000)
  limit.unref()
  server.close(async()=>{
    if(redis?.isOpen) redis.destroy()
    await closeMetrics?.()
    await shutdownTraces()
    await db?.end()
    clearTimeout(limit)
  })
}
process.once('SIGTERM',shutdown)
process.once('SIGINT',shutdown)
