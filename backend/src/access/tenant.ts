import type pg from 'pg'

// Keep the role and tenant on one connection for one transaction only.
async function transaction<T>(pool:pg.Pool, task:(db:pg.PoolClient)=>Promise<T>) {
  const db=await pool.connect()
  let broken=false
  try {
    await db.query('BEGIN')
    const result=await task(db)
    await db.query('COMMIT')
    return result
  } catch(e) {
    try { await db.query('ROLLBACK') } catch { broken=true }
    throw e
  } finally { db.release(broken) }
}

export function scoped<T>(pool:pg.Pool,org:string,task:(db:pg.PoolClient)=>Promise<T>){
  return transaction(pool,async db=>{
    await db.query('SET LOCAL ROLE tp_access')
    await db.query("SELECT set_config('tp.org',$1,true)",[org])
    return task(db)
  })
}

export function directory(pool:pg.Pool,actor:{issuer:string;subject:string}){
  return transaction(pool,async db=>{
    await db.query('SET LOCAL ROLE tp_directory')
    await db.query("SELECT set_config('tp.issuer',$1,true),set_config('tp.subject',$2,true)",[actor.issuer,actor.subject])
    return (await db.query(`SELECT org_id AS org,name,role FROM organizations JOIN memberships USING(org_id)
      ORDER BY name,org_id`)).rows
  })
}
