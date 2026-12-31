import type pg from 'pg'
import type {Tool} from './client.ts'

// Commit the attempt before the network call. A crash leaves a lookup job,
// never an instruction to blindly submit the same refund again.
export async function processRefund(pool:pg.Pool,call:Tool,onlyOrg?:string){
  const db=await pool.connect()
  try{
    await db.query('BEGIN')
    const f=(await db.query(`SELECT *,expires<=clock_timestamp() AS expired FROM refunds
      WHERE ($1::uuid IS NULL OR org_id=$1) AND ((state IN ('approved','retry','checking') AND due<=now()) OR
        (state='pending' AND expires<=now())) ORDER BY due LIMIT 1 FOR UPDATE SKIP LOCKED`,[onlyOrg??null])).rows[0]
    if(!f){await db.query('COMMIT');return false}
    const audit=(state:string)=>db.query("INSERT INTO refund_history VALUES ($1,$2,$3,$4,'worker')",[f.org_id,f.project,f.operation,state])
    const lookup=f.state==='checking'
    if(!lookup&&(f.expired||!(await db.query('SELECT 1 FROM refund_authority WHERE operation=$1 UNION ALL SELECT 1 FROM demo_authority WHERE operation=$1',[f.operation])).rowCount)){
      const state=f.expired?'expired':'revoked'
      await db.query('UPDATE refunds SET state=$2 WHERE operation=$1',[f.operation,state])
      await audit(state)
      await db.query('COMMIT')
      return true
    }
    if(lookup&&f.checks>=3){
      await db.query("UPDATE refunds SET state='review' WHERE operation=$1",[f.operation])
      await audit('review')
      await db.query('COMMIT')
      return true
    }
    const attempt=f.attempt+(lookup?0:1)
    const checks=lookup?f.checks+1:0
    await db.query(`UPDATE refunds SET state='checking',due=now()+interval '4 seconds',
      attempt=$2,checks=$3 WHERE operation=$1`,[f.operation,attempt,checks])
    await audit((lookup?'lookup ':'submit ')+attempt)
    await db.query('COMMIT')
    const args={org:f.org_id,project:f.project,order:f.order_id,customer:f.customer,reason:f.reason,
      operation:f.operation,amount:f.amount,expires:f.expires.getTime(),attempt}
    const receipt=await call(lookup?'lookup_refund':'apply_refund',args).catch(()=>null)
    const result=receipt?.attempt===attempt?receipt.result:receipt?.result==='denied'?'denied':'unknown'
    const state=result==='paid'?'paid':result==='denied'?'denied':
      result==='unchanged'?(attempt===1?'retry':'failed'):checks>=3?'review':'checking'
    await db.query('BEGIN')
    const updated=await db.query(`UPDATE refunds SET state=$2,due=now()+interval '300 milliseconds'
      WHERE operation=$1 AND state='checking' AND attempt=$3 AND checks=$4`,[f.operation,state,attempt,checks])
    if(updated.rowCount) await audit(state)
    await db.query('COMMIT')
    return true
  }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
}
