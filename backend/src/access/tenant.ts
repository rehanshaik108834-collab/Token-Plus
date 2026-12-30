import type pg from 'pg'

// Keep the role and tenant on one connection for one transaction only.
export async function scoped<T>(pool:pg.Pool, org:string, task:(db:pg.PoolClient)=>Promise<T>) {
  const db=await pool.connect()
  let broken=false
  try {
    await db.query('BEGIN')
    await db.query('SET LOCAL ROLE tp_access')
    await db.query("SELECT set_config('tp.org',$1,true)",[org])
    const result=await task(db)
    await db.query('COMMIT')
    return result
  } catch(e) {
    try { await db.query('ROLLBACK') } catch { broken=true }
    throw e
  } finally { db.release(broken) }
}
