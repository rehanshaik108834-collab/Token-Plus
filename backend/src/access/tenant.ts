import type pg from 'pg'

// Keep the role and tenant on one connection for one transaction only.
async function transaction<T>(pool:pg.Pool, role:"access"|"directory", task:(db:pg.PoolClient)=>Promise<T>,acquired?:()=>void) {
  const db=await pool.connect()
  let broken=false
  try {
    acquired?.()
    // Batch fixed statements only. Tenant and actor values remain bound parameters.
    await db.query(role==='access'?'BEGIN; SET LOCAL ROLE tp_access':'BEGIN; SET LOCAL ROLE tp_directory')
    const result=await task(db)
    await db.query('COMMIT')
    return result
  } catch(e) {
    try { await db.query('ROLLBACK') } catch { broken=true }
    throw e
  } finally { db.release(broken) }
}

export function scoped<T>(pool:pg.Pool,org:string,task:(db:pg.PoolClient)=>Promise<T>,acquired?:()=>void){
  return transaction(pool,'access',async db=>{
    await db.query("SELECT set_config('tp.org',$1,true)",[org])
    return task(db)
  },acquired)
}

export function directory(pool:pg.Pool,actor:{issuer:string;subject:string}){
  return transaction(pool,'directory',async db=>{
    await db.query("SELECT set_config('tp.issuer',$1,true),set_config('tp.subject',$2,true)",[actor.issuer,actor.subject])
    return (await db.query(`SELECT org_id AS org,name,role FROM organizations JOIN memberships USING(org_id)
      ORDER BY name,org_id`)).rows
  })
}
