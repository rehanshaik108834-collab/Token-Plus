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

// One SQL statement commits both changes or neither.
export async function reserve(db:DB,project:string,id:string,max:number){
  const result=await db.query(`WITH accepted AS (
    UPDATE budgets SET held=held+$3 WHERE project=$1 AND cap-spent-held >= $3
    RETURNING project)
    INSERT INTO attempts(project,id,maximum) SELECT project,$2,$3 FROM accepted RETURNING id`,
    [project,id,max])
  return result.rows.length===1
}
export async function recordUsage(db:DB,id:string,actual:number){
  await db.query('UPDATE attempts SET actual=$2 WHERE id=$1 AND actual IS NULL',[id,actual])
}
export async function settleNext(db:DB){
  const result=await db.query(`WITH job AS (
      SELECT id FROM attempts WHERE actual IS NOT NULL AND NOT processed
      LIMIT 1 FOR UPDATE SKIP LOCKED
    ), settled AS (
      UPDATE attempts SET processed=true FROM job WHERE attempts.id=job.id
      RETURNING project, maximum, actual)
    UPDATE budgets b SET held=held-s.maximum, spent=spent+s.actual
    FROM settled s WHERE b.project=s.project RETURNING b.project`)
  return result.rows.length===1
}
