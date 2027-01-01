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
export async function reserve(...args:Parameters<typeof reserveWithReference>){
  return !!await reserveWithReference(...args)
}
export async function reserveWithReference(db:DB,scope:Scope,id:string,max:number,details?:{
  requestId:string;provider:string;rate:string;reviewMs:number;parent?:string
}){
  const result=await db.query(`WITH accepted AS (
    UPDATE budgets SET held=held+$4 WHERE org_id=$1 AND project=$2 AND cap-spent-held >= $4
    RETURNING org_id,project)
    INSERT INTO attempts(org_id,project,id,maximum,request_id,provider,rate_version,review_after,trace_parent)
    SELECT org_id,project,$3,$4,$5,$6,$7,now()+$8*interval '1 millisecond',$9 FROM accepted RETURNING billing_ref`,
    [scope.org,scope.projectId,id,max,details?.requestId??null,details?.provider??null,
      details?.rate??null,details?.reviewMs??null,details?.parent??null])
  return result.rows[0]?.billing_ref as string|undefined
}
export async function recordUsage(db:DB,scope:Scope,id:string,actual:number){
  await db.query(`UPDATE attempts SET actual=$4 WHERE org_id=$1 AND project=$2
    AND id=$3 AND actual IS NULL`,[scope.org,scope.projectId,id,actual])
}
export async function settleNext(db:DB){
  const result=await db.query('SELECT public.settle_next_attempt() AS settled')
  return result.rows[0].settled===true
}
