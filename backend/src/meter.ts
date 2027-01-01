import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import type pg from 'pg'
import {reserveWithReference,recordUsage,type Scope} from './database.ts'
import {scoped} from './access/tenant.ts'
import {traceParent} from '@tp/tracing'

// The simulator charges fixed INR amounts, in ten-thousandths of a rupee.
const rates=[{provider:'mock-a',maximum:80000},{provider:'mock-b',maximum:50000}]
export async function admit(pool:pg.Pool,scope:Scope,requestId:string,index:number,deadlineMs:number,acquired?:()=>void){
  const id=randomUUID()
  const {provider,maximum}=rates[index]
  const accepted=await scoped(pool,scope.org,db=>reserveWithReference(db,scope,id,maximum,{
    requestId,provider,rate:'sim-inr-v1',reviewMs:deadlineMs+5000,parent:traceParent()
  }),acquired)
  if(!accepted) return
  return {
    id,billingRef:accepted,
    async confirm(headers:Headers){
      const amount=headers.get('x-simulated-charge')
      if(headers.get('x-attempt-id')!==id || !amount || !/^\d{1,6}$/.test(amount) || Number(amount)>maximum) return
      // Reuse this attempt only. UPDATE ... WHERE actual IS NULL is safe
      // even when a previous commit succeeded but its reply was lost.
      const save=()=>scoped(pool,scope.org,db=>recordUsage(db,scope,id,Number(amount)))
      try{await save()}catch(error){
        if(!(error instanceof Error)) throw error
        const code='code' in error?String(error.code):''
        if(!/^(08\w{3}|40001|40P01|55P03|57P0[123]|ECONNRESET|ETIMEDOUT)$/.test(code)
          && !/timeout exceeded when trying to connect|Query read timeout|Connection terminated/i.test(error.message)) throw error
        console.warn(JSON.stringify({event:'receipt_retry',id:requestId}))
        await wait(50)
        await save()
      }
    },
    async cancelBeforeDispatch(){
      await scoped(pool,scope.org,db=>recordUsage(db,scope,id,0))
    }
  }
}
