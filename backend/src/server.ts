import { gateway } from './app.ts'
import { configuredVerifier } from './access/identity.ts'
import pg from 'pg'
import { createClient } from 'redis'

const env=process.env
const db=env.DATABASE_URL?new pg.Pool({connectionString:env.DATABASE_URL,connectionTimeoutMillis:1500,query_timeout:1500}):null
const redis=env.REDIS_URL?createClient({url:env.REDIS_URL,disableOfflineQueue:true}):null
db?.on('error',()=>console.error(JSON.stringify({event:'db_unavailable'})))
redis?.on('error',()=>console.error(JSON.stringify({event:'redis_unavailable'})))
if(redis) void redis.connect().catch(()=>console.error(JSON.stringify({event:'redis_connect_failed'})))
let draining=false
async function ready(){
  if(draining) return false
  if(db) await db.query('SELECT id FROM attempts LIMIT 0')
  return !redis || (redis.isReady && await redis.ping()==='PONG')
}
const app=gateway([env.MOCK_A??'http://127.0.0.1:4101',env.MOCK_B??'http://127.0.0.1:4102'],
  Number(env.DEADLINE_MS??5000),ready,db?{pool:db,verify:configuredVerifier(env),bootstrap:env.OWNER_SUBJECT}:undefined)
const server=app.listen(Number(env.PORT??4100),env.HOST??'127.0.0.1')
function shutdown(){
  if(draining) return
  draining=true
  const limit=setTimeout(()=>server.closeAllConnections(),8000)
  limit.unref()
  server.close(async()=>{
    if(redis?.isOpen) redis.destroy()
    await db?.end()
    clearTimeout(limit)
  })
}
process.once('SIGTERM',shutdown)
process.once('SIGINT',shutdown)
