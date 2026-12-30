import {randomUUID} from 'node:crypto'
import type pg from 'pg'
import {reserve,recordUsage,type Scope} from './database.ts'
import {scoped} from './access/tenant.ts'

// The simulator charges fixed INR amounts, in ten-thousandths of a rupee.
const rates=[{provider:'mock-a',maximum:80000},{provider:'mock-b',maximum:50000}]
export async function admit(pool:pg.Pool,scope:Scope,requestId:string,index:number,deadlineMs:number){
  const id=randomUUID()
  const {provider,maximum}=rates[index]
  const accepted=await scoped(pool,scope.org,db=>reserve(db,scope,id,maximum,{
    requestId,provider,rate:'sim-inr-v1',reviewMs:deadlineMs+5000
  }))
  if(!accepted) return
  return {
    id,
    async confirm(headers:Headers){
      const amount=headers.get('x-simulated-charge')
      if(headers.get('x-attempt-id')!==id || !amount || !/^\d{1,6}$/.test(amount) || Number(amount)>maximum) return
      await scoped(pool,scope.org,db=>recordUsage(db,scope,id,Number(amount)))
    },
    async cancelBeforeDispatch(){
      await scoped(pool,scope.org,db=>recordUsage(db,scope,id,0))
    }
  }
}
