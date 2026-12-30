import {database,settleNext} from './database.ts'
import {setTimeout as wait} from 'node:timers/promises'
if (!process.env.DATABASE_URL) throw Error('Independent worker requires DATABASE_URL')
const db=await database(process.env.DATABASE_URL)
while(true) {
  if (!await settleNext(db)) await wait(1500)
}
