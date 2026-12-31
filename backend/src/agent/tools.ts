import {createHash} from 'node:crypto'
import {z} from 'zod'
import {refund,mcp} from '../../../packages/contracts/src/mcp.ts'
import type {Context} from '../access/routes.ts'
import type {Tool} from './client.ts'

const scope=z.strictObject({org:z.uuid(),project:z.uuid()})
const session=scope.extend({run:z.uuid()})
const tools={start_run:scope,read_order:session,request_refund:session.extend(refund.shape),
  refund_status:session.extend({operation:z.uuid()})}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const contextSchema=scope.passthrough()
export function agent(ctx:Context,call:Tool){
  const {db,actor,org,body,params}=ctx
  const project=params.project
  const customer=hash([actor.issuer,actor.subject])
  const identity={org,project,customer}
  return mcp(body,tools,async(name,args)=>{
    if(name==='start_run'){
      const row=await db.query('INSERT INTO agent_runs(org_id,project,issuer,subject) VALUES ($1,$2,$3,$4) RETURNING id AS run,expires',
        [org,project,actor.issuer,actor.subject])
      return row.rows[0]
    }

    const keys=[org,project,args.run]
    const run=(await db.query(`SELECT *,expires<=clock_timestamp() AS expired FROM agent_runs
      WHERE org_id=$1 AND project=$2 AND id=$3 AND issuer=$4 AND subject=$5 FOR UPDATE`,
      [...keys,actor.issuer,actor.subject])).rows[0]
    if(!run) return {error:'invalid_run'}
    const cost=name==='request_refund'?2:1
    const polling=name==='refund_status'
    const stop=(polling&&run.stopped==='awaiting_approval'?null:run.stopped)||(run.expired?'time_limit':run.calls>=10?'call_limit':run.cost+cost>12?'spend_limit':null)
    if(stop){
      await db.query('UPDATE agent_runs SET stopped=$4 WHERE org_id=$1 AND project=$2 AND id=$3',[...keys,stop])
      return {stopped:stop}
    }
    const fingerprint=hash([name,args.order,args.amount,args.reason,args.operation])
    const order=polling?null:await call('read_order',identity).catch(()=>null)
    if((await db.query('SELECT clock_timestamp()>=$1::timestamptz AS expired',[run.expires])).rows[0].expired){
      await db.query("UPDATE agent_runs SET stopped='time_limit' WHERE org_id=$1 AND project=$2 AND id=$3",keys)
      return {stopped:'time_limit'}
    }
    let data:any=order?.id?order:{error:'order_unavailable'}
    if(polling){
      const r=await db.query(`SELECT state,operation,attempt FROM refunds WHERE org_id=$1 AND project=$2
        AND run=$3 AND operation=$4`,[...keys,args.operation])
      data=r.rows[0]??{error:'missing'}
    }
    if(order?.id&&name==='request_refund'){
      if(order.id!==args.order||order.balance<args.amount) data={error:'order_ineligible'}
      else {
        const created=await db.query(`INSERT INTO refunds(org_id,project,run,customer,order_id,amount,reason)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING operation,state`,
          [...keys,customer,args.order,args.amount,args.reason])
        data=created.rows[0]
        await db.query("INSERT INTO refund_history VALUES ($1,$2,$3,'pending',$4)",
          [org,project,data.operation,JSON.stringify(actor)])
      }
    }
    const failures=data.error?(run.fingerprint===fingerprint?run.failures+1:1):0
    const stopped=failures>=5?'repeat_limit':data.operation||run.stopped==='awaiting_approval'?'awaiting_approval':null
    await db.query(`UPDATE agent_runs SET calls=calls+1,cost=cost+$4,failures=$5,fingerprint=$6,stopped=$7
      WHERE org_id=$1 AND project=$2 AND id=$3`,[...keys,cost,failures,fingerprint,stopped])
    return {...data,stopped,calls:run.calls+1,cost:run.cost+cost}
  })
}

export async function inbox({db,org,params,role,actor}:Context){
  return (await db.query(`SELECT f.operation,f.amount,f.reason,f.order_id,f.attempt,
    CASE WHEN f.state='pending' AND f.expires<=now() THEN 'expired' ELSE f.state END AS state,
    f.expires,(r.issuer=$3 AND r.subject=$4) AS mine,
    (SELECT json_agg(json_build_object('at',at,'actor',actor,'state',state) ORDER BY at)
    FROM refund_history WHERE operation=f.operation) AS history
    FROM refunds f JOIN agent_runs r ON (r.org_id,r.project,r.id)=(f.org_id,f.project,f.run)
    WHERE f.org_id=$1 AND f.project=$2 AND ($5 OR (r.issuer=$3 AND r.subject=$4))
    ORDER BY (f.state IN ('pending','review')) DESC,f.created DESC LIMIT 100`,
    [org,params.project,actor.issuer,actor.subject,role!=='developer'])).rows
}
export const decision=z.strictObject({decision:z.enum(['approved','rejected'])})
export async function decide({db,org,params,actor}:Context,state:string){
  const result=await db.query(`UPDATE refunds f SET state=$4,reviewer=$5,authority=$6
    FROM agent_runs r WHERE (r.org_id,r.project,r.id)=(f.org_id,f.project,f.run)
    AND f.org_id=$1 AND f.project=$2 AND f.operation=$3 AND f.state='pending'
    AND clock_timestamp()<f.expires AND (r.issuer,r.subject)<>($6,$5) RETURNING f.operation`,
    [org,params.project,params.operation,state,actor.subject,actor.issuer])
  if(!result.rowCount) return false
  await db.query('INSERT INTO refund_history VALUES ($1,$2,$3,$4,$5)',[org,params.project,params.operation,state,JSON.stringify(actor)])
  return true
}
