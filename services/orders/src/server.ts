import pg from 'pg'
import {readFile} from 'node:fs/promises'
import {runtimeConnection} from '../../../backend/src/local-logins.ts'
import {orders} from './app.ts'
const pool=new pg.Pool(runtimeConnection(process.env.DATABASE_URL!))
const token=(name:string)=>readFile('/run/tp/orders/'+name+'.token','utf8')
orders(pool,{gateway:await token('gateway'),worker:await token('worker')}).listen(4110,'0.0.0.0')
