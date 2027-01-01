import type pg from 'pg'
import {z} from 'zod'

const statement=z.strictObject({ref:z.uuid(),provider:z.enum(['mock-a','mock-b']),amount:z.number().int().nonnegative()})
type Job={ref:string;token:string;source:'mock-a'|'mock-b';ceiling:number}

async function lookup(job:Job,request:typeof fetch){
  try{
    const host=job.source==='mock-a'?'mock-a':'mock-b'
    const response=await request('http://'+host+':4101/billing/lookup',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(2000),
      headers:{'content-type':'application/json'},body:JSON.stringify({ref:job.ref})
    })
    if(!response.ok){
      await response.body?.cancel()
      return {error:response.status===404?'missing':'unavailable'}
    }
    const result=statement.safeParse(await response.json().catch(()=>null))
    if(!result.success||result.data.provider!==job.source||result.data.ref!==job.ref||result.data.amount>job.ceiling)
      return {error:'invalid'}
    return {amount:result.data.amount}
  }catch{return {error:'unavailable'}}
}

export async function reconcile(pool:pg.Pool,request:typeof fetch=fetch){
  const job=(await pool.query<Job>('SELECT * FROM public.claim_usage()')).rows[0]
  if(!job) return false
  // No database connection is held during the provider call.
  const result=await lookup(job,request)
  const {rows}=await pool.query('SELECT * FROM public.finish_usage($1,$2,$3,$4)',
    [job.ref,job.token,result.amount??null,result.error??null])
  if(rows[0]?.tries===3&&result.error)
    console.warn(JSON.stringify({event:'usage_dead_letter',provider:job.source,reason:result.error}))
  return true
}

export async function checkOverdue(pool:pg.Pool){
  const count=Number((await pool.query('SELECT public.overdue_usage() AS count')).rows[0].count)
  if(count) console.warn(JSON.stringify({event:'usage_overdue',count}))
  return count
}
