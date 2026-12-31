import {createHash} from 'node:crypto'
import {z} from 'zod'
import type {Router} from 'express'
import {activity} from './activity.ts'
import {authenticate} from './access/keys.ts'
import {scoped} from './access/tenant.ts'
import {Denied,type Access} from './access/routes.ts'

const command=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('budget'),cap:z.number().int().min(0).max(1000000)}),
  z.strictObject({action:z.literal('request')}),
  z.strictObject({action:z.enum(['approve','reject']),operation:z.uuid()})
])

export function demoRoutes(routes:Router,access:Access){
  routes.route('/demo/activity').all(async(req,res)=>{
    if(!['GET','POST'].includes(req.method)) throw new Denied(405,'unsupported_method')
    const scope=await authenticate(access.pool,req.get('authorization'))
    if(!scope) throw new Denied(401,'demo_expired')
    if(!scope.demo) throw new Denied(403,'demo_only')
    const {org,projectId:project}=scope
    if(!access.redis?.isReady) throw new Denied(503,'demo_unavailable')
    const count=await access.redis.eval("local n=redis.call('INCR',KEYS[1]) if n==1 then redis.call('EXPIRE',KEYS[1],60) end return n",
      {keys:['tp:demo:activity:'+org],arguments:[]})
    if(Number(count)>90) throw new Denied(429,'demo_limit')
    const data=await scoped(access.pool,org,async db=>{
      const keys=[org,project]
      const existing=await db.query(`SELECT demo_until FROM organizations WHERE org_id=$1
        AND demo_until>clock_timestamp() FOR NO KEY UPDATE`,[org])
      if(!existing.rowCount) throw new Denied(401,'demo_expired')
      if(req.method==='POST'){
        const input=command.safeParse(req.body)
        if(!input.success) throw new Denied(400,'invalid_demo_command')
        const cmd=input.data
        if(cmd.action==='budget'){
          const change=await db.query('UPDATE budgets SET cap=$3 WHERE org_id=$1 AND project=$2 AND spent+held<=$3',[...keys,cmd.cap])
          if(!change.rowCount) throw new Denied(409,'cap_below_committed_amount')
        }else if(cmd.action==='request'){
          if(!access.orders) throw new Denied(503,'orders_unavailable')
          if((await db.query('SELECT 1 FROM refunds WHERE org_id=$1',[org])).rowCount) throw new Denied(409,'sample_already_used')
          const customer=createHash('sha256').update(org).digest('hex')
          const order=await access.orders('read_order',{org,project,customer,demo:true})
          if(!order.id||order.balance!==75000) throw new Denied(409,'order_unavailable')
          const run=await db.query(`INSERT INTO agent_runs(org_id,project,issuer,subject,stopped)
            VALUES ($1,$2,'demo','sample-agent','awaiting_approval') RETURNING id`,keys)
          const job=await db.query(`INSERT INTO refunds(org_id,project,run,customer,order_id,amount,reason,expires)
            SELECT org_id,$2,$3,$4,$5,75000,'damaged',demo_until FROM organizations WHERE org_id=$1 RETURNING operation`,
            [...keys,run.rows[0].id,customer,order.id])
          await db.query("INSERT INTO refund_history VALUES ($1,$2,$3,'pending','sample-agent')",[...keys,job.rows[0].operation])
        }else{
          const state=cmd.action==='approve'?'approved':'rejected'
          const changed=await db.query(`UPDATE refunds SET state=$4,authority='demo',reviewer='visitor'
            WHERE org_id=$1 AND project=$2 AND operation=$3 AND state='pending' AND expires>clock_timestamp()`,
            [...keys,cmd.operation,state])
          if(!changed.rowCount) throw new Denied(409,'decision_unavailable')
          await db.query("INSERT INTO refund_history VALUES ($1,$2,$3,$4,'visitor')",[...keys,cmd.operation,state])
        }
      }
      const refund=(await db.query('SELECT operation,state,attempt FROM refunds WHERE org_id=$1 AND project=$2',keys)).rows[0]
      return {...await activity(db,access,org,project,req.query.search),refund,expires:existing.rows[0].demo_until}
    })
    res.json(data)
  })
}
