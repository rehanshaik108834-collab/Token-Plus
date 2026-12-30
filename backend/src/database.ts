import { PGlite } from '@electric-sql/pglite'
import { migrate } from './migrate.ts'

export interface DB {
  query(sql:string, params?:unknown[]):Promise<{rows:any[]}>
}
export async function database(){
  const db=new PGlite()
  await migrate(db)
  return db
}

export type Scope={org:string;projectId:string}

// A failed attempt insert rolls back its hold in the same statement.
export async function reserve(db:DB,scope:Scope,id:string,max:number){
  const result=await db.query(`WITH accepted AS (
    UPDATE budgets SET held=held+$4 WHERE org_id=$1 AND project=$2 AND cap-spent-held >= $4
    RETURNING org_id,project)
    INSERT INTO attempts(org_id,project,id,maximum)
    SELECT org_id,project,$3,$4 FROM accepted RETURNING id`,
    [scope.org,scope.projectId,id,max])
  return result.rows.length===1
}
export async function recordUsage(db:DB,scope:Scope,id:string,actual:number){
  await db.query(`UPDATE attempts SET actual=$4 WHERE org_id=$1 AND project=$2
    AND id=$3 AND actual IS NULL`,[scope.org,scope.projectId,id,actual])
}
export async function settleNext(db:DB){
  const result=await db.query('SELECT public.settle_next_attempt() AS settled')
  return result.rows[0].settled===true
}
