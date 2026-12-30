import {runtimeConnection} from './local-logins.ts'
import pg from 'pg'
import {settleNext} from './database.ts'
import {setTimeout as wait} from 'node:timers/promises'

if (!process.env.DATABASE_URL) throw Error('Independent worker requires DATABASE_URL')
const db=new pg.Pool({...runtimeConnection(process.env.DATABASE_URL), max:2, connectionTimeoutMillis:3000})
let stopping=false
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{stopping=true})
db.on('error',()=>console.error(JSON.stringify({event:'worker_connection_error'})))
try {
  while(!stopping) {
    if (!await settleNext(db)) await wait(500)
  }
} finally { await db.end() }
