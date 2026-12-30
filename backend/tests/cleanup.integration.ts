import {runtimeConnection} from '../src/local-logins.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'

// The recovery exercise pauses the scheduler and seeds two full batches.
test('a second worker skips rows still locked by the first',async t=>{
  const pool=new pg.Pool({...runtimeConnection(process.env.DATABASE_URL!),max:2})
  const first=await pool.connect()
  const second=await pool.connect()
  t.after(async()=>{
    first.release(true)
    second.release(true)
    await pool.end()
  })
  for(const client of [first,second]){
    await client.query('BEGIN')
    await client.query("SET LOCAL statement_timeout='5s'")
    const {rows}=await client.query('SELECT public.purge_expired_demos() AS removed')
    assert.equal(rows[0].removed,100)
  }
  // Leave both transactions open until the second has claimed its own batch.
  await second.query('COMMIT')
  await first.query('COMMIT')
})
