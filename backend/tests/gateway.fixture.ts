// Test-only process. Real HTTP gateway, Postgres and Redis, disposable identity.
import pg from 'pg'
import {createClient} from 'redis'
import {runtimeConnection} from '../src/local-logins.ts'
import {gateway} from '../src/app.ts'
import {chatLimit} from '../src/access/traffic.ts'
const env=process.env
const pool=new pg.Pool({...runtimeConnection(env.DATABASE_URL!),
  ...(env.TEST_TRAFFIC==='lock'?{lock_timeout:250}:{})})
const redis=createClient({url:env.REDIS_URL,disableOfflineQueue:true})
await redis.connect()
const app=gateway([env.MOCK_A!,env.MOCK_B!],Number(env.DEADLINE_MS),async()=>true,{
  pool,redis,allowChat:env.TEST_TRAFFIC==='small'?chatLimit(redis,4,132,1):env.TEST_TRAFFIC==='one'?chatLimit(redis,60,6000,1):chatLimit(redis),verify:async subject=>({issuer:'exercise',subject})
})
const server=app.listen(0,'127.0.0.1',()=>{
  const address=server.address()
  if(address&&typeof address!=='string') process.send?.('http://127.0.0.1:'+address.port+'/v1')
})
