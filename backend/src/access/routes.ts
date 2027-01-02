import {recordChange,credentialCapacity} from './security-events.ts'
import {demoRoutes} from '../demo.ts'
import {activity} from '../activity.ts'
import {agent,inbox,decide,decision,contextSchema} from '../agent/tools.ts'
import type {Tool} from '../agent/client.ts'
import type {createClient} from 'redis'
import type {Vault} from './vault.ts'
import type {chatLimit} from './traffic.ts'
import {Router, type RequestHandler} from 'express'
import type pg from 'pg'
import {randomUUID} from 'node:crypto'
import {authenticate,digest,secret,issue} from './keys.ts'
import {z} from 'zod'
import {scoped,directory} from './tenant.ts'
import {VerificationLanes,type admission,type AdmissionQueue} from './admission.ts'
import type {Identity,Verify} from './identity.ts'

export type Access = { providerTransport?:import('../routing/provider-chat.ts').Transport; orders?:Tool; pool:pg.Pool; redis?:ReturnType<typeof createClient>; vault?:Vault; allowChat:ReturnType<typeof chatLimit>; verify?:Verify; bootstrap?:string; allowDemo?:(ip:string)=>Promise<boolean> }
const name=z.string().trim().min(1).max(80)
const invitation=z.strictObject({
  subject:z.string().min(1).max(255),
  role:z.enum(['developer','reviewer','auditor'])
})
export class Denied extends Error {
  constructor(readonly status:number,reason:string){super(reason)}
}
function parse<T>(schema:z.ZodType<T>,input:unknown) {
  const result=schema.safeParse(input)
  if(!result.success) throw new Denied(400,'invalid_request')
  return result.data
}
export type Context={before?:unknown;search?:unknown;db:pg.PoolClient;org:string;actor:Identity;role?:string;body:unknown;params:Record<string,string>}

export function management(access:Access,external:ReturnType<typeof Router>,deadlineMs:number,gates:ReturnType<typeof admission>){
  const routes=Router()
  const lanes=new VerificationLanes()
  async function identify(header?:string){
    if(!access.verify) throw new Denied(503,'identity_unconfigured')
    const token=header?.match(/^Bearer (\S+)$/i)?.[1]
    if(!token) throw new Denied(401,'access_token_required')
    return access.verify(token).catch(()=>{throw new Denied(401,'invalid_token')})
  }
  routes.get('/me',async(req,res)=>{
    const actor=await identify(req.get('authorization'))
    res.json({subject:actor.subject,canCreate:actor.subject===access.bootstrap,
      organizations:await directory(access.pool,actor)})
  })
  function action(roles:string[],task:(ctx:Context)=>Promise<unknown>):RequestHandler {
    return async(req,res,next)=>{
      try {
        const actor=await identify(req.get('authorization'))
        const params=req.params as Record<string,string>
        const org=params.org===undefined?randomUUID():parse(z.uuid(),params.org)
        const result=await scoped(access.pool,org,async db=>{
          let role:string|undefined
          if(roles.length){
            const {rows}=await db.query(
              'SELECT role FROM memberships WHERE org_id=$1 AND issuer=$2 AND subject=$3 FOR SHARE',
              [org,actor.issuer,actor.subject])
            role=rows[0]?.role
            if(!role || !roles.includes(role)) throw new Denied(403,'forbidden')
          }
          // The membership share lock above also blocks assignment changes until commit.
          if(role==='developer' && params.project!==undefined){
            const grant=await db.query(`SELECT 1 FROM project_grants WHERE org_id=$1
              AND project_id=$2 AND issuer=$3 AND subject=$4`,
              [org,parse(z.uuid(),params.project),actor.issuer,actor.subject])
            if(!grant.rowCount) throw new Denied(403,'project_forbidden')
          }
          return task({db,org,actor,role,body:req.body,params,before:req.query.before,search:req.query.search})
        })
        if(result===undefined) res.sendStatus(202)
        else res.json(result)
      } catch(error){ next(error) }
    }
  }
  demoRoutes(routes,access)
  routes.post('/demo',async(req,res)=>{
    if(!access.allowDemo) throw new Denied(503,'demo_unavailable')
    const allowed=await access.allowDemo(req.ip??'unknown').catch(()=>{
      throw new Denied(503,'demo_unavailable')
    })
    if(!allowed) throw new Denied(429,'demo_limit')
    const org=randomUUID()
    const project=randomUUID()
    const demo=await scoped(access.pool,org,async db=>{
      await db.query("INSERT INTO organizations VALUES ($1,'Demo',now()+interval '15 minutes')",[org])
      await db.query("INSERT INTO projects VALUES ($1,$2,'Sandbox')",[org,project])
      await db.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,500000)',[org,project])
      const issued=await issue(db,org,project)
      if(!issued) throw Error('Demo project missing')
      return {org,...issued}
    })
    res.json(demo)
  })
  routes.post(['/chat/completions','/meals/drafts'],async(req,res,next)=>{
    const start=Date.now()
    res.locals.deadline=start+deadlineMs
    const until=start+Math.min(deadlineMs,gates.waitMs)
    const controller=new AbortController()
    res.once('close',()=>controller.abort())
    if(res.destroyed) return
    const reject=(reason:string):never=>{
      res.locals.admission=reason
      res.set('Retry-After','1')
      throw new Denied(reason==='tenant_queue_full'?429:503,reason)
    }
    async function enter(queue:AdmissionQueue,tenant:string){
      const result=await queue.enter(tenant,until,controller.signal)
      if(typeof result!=='string') return result
      if(result==='cancelled') return
      return reject(result==='tenant'?'tenant_queue_full':result==='timeout'?'admission_timeout':'gateway_busy')
    }
    const header=req.get('authorization')
    const fingerprint=digest(header?.replace(/^Bearer /i,'Bearer ')??'')
    async function verify(){
      const slot=await enter(gates.keys,lanes.lane(fingerprint))
      if(!slot) return
      try{
        if(res.destroyed) return
        res.locals.step('key lookup')
        const scope=await authenticate(access.pool,header,()=>res.locals.step('key connection')).catch(()=>{
          throw new Denied(503,'key_verification_unavailable')
        })
        if(!scope){
          lanes.forget(fingerprint)
          throw new Denied(401,'invalid_key')
        }
        const meals=req.path.toLowerCase().startsWith('/meals/')
        if(scope.purpose!==(meals?'meals':'chat')||(meals&&scope.demo)) throw new Denied(403,'key_scope_denied')
        lanes.remember(fingerprint,scope.org)
        res.locals.step('key verified')
        return scope
      }finally{slot.release()}
    }
    res.locals.step('admission started')
    const initial=await verify()
    if(!initial||res.destroyed) return
    const permit=await enter(gates.requests,initial.org)
    if(!permit) return
    try{
      // Recheck after queueing so revocation and changed sharing settings win.
      const scope=permit.queued?await verify():initial
      if(!scope||res.destroyed){permit.release();return}
      if(Date.now()>=until) reject('admission_timeout')
      res.locals.scope=scope
      res.locals.step('request admitted')
      res.once('close',permit.release)
      next()
    }catch(error){permit.release();throw error}
  })
  const owner=['owner']
  const developers=['owner','developer']
  routes.post('/organizations',action([],async({db,org,actor,body})=>{
    if(actor.subject!==access.bootstrap) throw new Denied(403,'invite_only')
    const input=parse(z.strictObject({name}),body)
    await db.query('INSERT INTO organizations(org_id,name) VALUES ($1,$2)',[org,input.name])
    await db.query("INSERT INTO memberships VALUES ($1,$2,$3,'owner')",[org,actor.issuer,actor.subject])
    return {org}
  }))
  const base='/organizations/:org'
  routes.get(base+'/projects/:project/activity',action([...developers,'auditor'],ctx=>
    activity(ctx.db,access,ctx.org,ctx.params.project,ctx.search)))
  const approvals=base+'/projects/:project/refunds'
  routes.get(base+'/projects/:project/runs',action([...developers,'reviewer','auditor'],async({db,org,params,actor,role})=>{
    return (await db.query(`SELECT id,calls,cost,COALESCE(stopped,CASE WHEN expires<=now() THEN 'time_limit' ELSE 'active' END) AS state
      FROM agent_runs WHERE org_id=$1 AND project=$2 AND ($3 OR (issuer=$4 AND subject=$5))
      ORDER BY expires DESC LIMIT 20`,[org,parse(z.uuid(),params.project),role!=='developer',actor.issuer,actor.subject])).rows
  }))
  routes.get(approvals,action([...developers,'reviewer','auditor'],ctx=>{
    parse(z.uuid(),ctx.params.project)
    return inbox(ctx)
  }))
  routes.post(approvals+'/:operation',action(['owner','reviewer'],async ctx=>{
    parse(z.uuid(),ctx.params.project)
    parse(z.uuid(),ctx.params.operation)
    const {decision:state}=parse(decision,ctx.body)
    if(!await decide(ctx,state)) throw new Denied(409,'decision_unavailable')
    return {state}
  }))
  if(external&&access.orders){
    external.get('/mcp',(_,res)=>{res.sendStatus(405)})
    external.post('/mcp',(req,res,next)=>{
      if(req.get('origin')&&req.get('origin')!=='http://'+req.get('host')) throw new Denied(403,'invalid_origin')
      const meta=req.body?.method!=='tools/call'
      if(!meta){
        const args=parse(contextSchema,req.body?.params?.arguments)
        Object.assign(req.params,{org:args.org,project:args.project})
      }
      return action(meta?[]:developers,async ctx=>{
        if(!meta&&!(await ctx.db.query('SELECT 1 FROM projects WHERE org_id=$1 AND id=$2',[ctx.org,ctx.params.project])).rowCount)
          throw new Denied(404,'project_missing')
        return agent(ctx,access.orders!)
      })(req,res,next)
    })
  }
  routes.get(base+'/security-events',action([...owner,'auditor'],async({db,org,before})=>{
    const cursor=parse(z.string().regex(/^[1-9][0-9]{0,18}$/)
      .refine(value=>value.length<19||value<='9223372036854775807').optional(),before)
    const {rows}=await db.query(`SELECT id,occurred_at,actor_issuer,actor_subject,action,
      project_id,key_id,replacement_id,provider FROM security_events
      WHERE org_id=$1 AND ($2::bigint IS NULL OR id<$2) ORDER BY id DESC LIMIT 51`,[org,cursor])
    return {events:rows.slice(0,50),next:rows.length>50?rows[49].id:null}
  }))
  async function requireCapacity(ctx:Context){
    if(!await credentialCapacity(ctx)) throw new Denied(429,'credential_write_limit')
  }
  const credentials=base+'/providers/:provider'
  const providerName=z.enum(['groq','gemini'])
  const apiKey=z.strictObject({apiKey:z.string().min(12).max(512).regex(/^[!-~]+$/)})
  routes.get(credentials,action(owner,async({db,org,params})=>{
    const provider=parse(providerName,params.provider)
    const result=await db.query('SELECT 1 FROM provider_secrets WHERE org_id=$1 AND provider=$2',[org,provider])
    return {provider,configured:!!result.rowCount}
  }))
  routes.put(credentials,action(owner,async ctx=>{
    const {db,org,params,body}=ctx
    const provider=parse(providerName,params.provider)
    const input=parse(apiKey,body)
    if(!access.vault) throw new Denied(503,'vault_unavailable')
    await requireCapacity(ctx)
    const ciphertext=access.vault.seal(org,provider,input.apiKey)
    const result=await db.query(`INSERT INTO provider_secrets(org_id,provider,ciphertext)
      SELECT org_id,$2,$3 FROM organizations WHERE org_id=$1 AND demo_until IS NULL
      ON CONFLICT (org_id,provider) DO UPDATE SET ciphertext=excluded.ciphertext`,
      [org,provider,ciphertext])
    if(!result.rowCount) throw new Denied(403,'provider_forbidden')
    await recordChange(ctx,{action:'provider.set',provider})
    return {provider,configured:true}
  }))
  routes.delete(credentials,action(owner,async ctx=>{
    const {db,org,params}=ctx
    const provider=parse(providerName,params.provider)
    const removed=await db.query('DELETE FROM provider_secrets WHERE org_id=$1 AND provider=$2',[org,provider])
    if(removed.rowCount) await recordChange(ctx,{action:'provider.remove',provider})
    return {provider,configured:false}
  }))
  routes.post(base+'/invitations',action(owner,async({db,org,actor,body})=>{
    const input=parse(invitation,body)
    const token=secret()
    await db.query("INSERT INTO invitations VALUES ($1,$2,$3,$4,$5,now()+interval '24 hours')",
      [org,digest(token),actor.issuer,input.subject,input.role])
    return {token}
  }))
  routes.post(base+'/accept',action([],async({db,org,actor,body})=>{
    const {token}=parse(z.strictObject({token:z.string().length(43)}),body)
    const {rows}=await db.query(`DELETE FROM invitations WHERE org_id=$1 AND digest=$2
      AND issuer=$3 AND subject=$4 AND expires_at>now() RETURNING role`,
      [org,digest(token),actor.issuer,actor.subject])
    if(!rows.length) throw new Denied(403,'invalid_invite')
    const added=await db.query('INSERT INTO memberships VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [org,actor.issuer,actor.subject,rows[0].role])
    if(!added.rowCount) throw new Denied(409,'already_member')
    return {role:rows[0].role}
  }))
  routes.get(base+'/projects',action([...developers,'reviewer','auditor'],async({db,org,actor,role})=>{
    if(role==='developer'){
      return (await db.query(`SELECT p.id,p.name FROM projects p JOIN project_grants g
        ON p.org_id=g.org_id AND p.id=g.project_id
        WHERE g.org_id=$1 AND g.issuer=$2 AND g.subject=$3 ORDER BY p.name`,
        [org,actor.issuer,actor.subject])).rows
    }
    return (await db.query('SELECT id,name FROM projects ORDER BY name')).rows
  }))
  const assignments=base+'/projects/:project/developers'
  routes.post(assignments,action(owner,async({db,org,params,actor,body})=>{
    const project=parse(z.uuid(),params.project)
    const {subject,operation}=parse(z.strictObject({
      subject:invitation.shape.subject,operation:z.enum(['grant','remove'])
    }),body)
    const values=[org,project,actor.issuer,subject]
    // Serialize grants and removals against the developer's in-flight key changes.
    const target=await db.query(`SELECT 1 FROM projects p JOIN memberships m USING(org_id)
      WHERE p.org_id=$1 AND p.id=$2 AND m.issuer=$3 AND m.subject=$4
      AND m.role='developer' FOR UPDATE OF m`,values)
    if(!target.rowCount) throw new Denied(404,'project_or_developer_missing')
    if(operation==='remove'){
      await db.query(`DELETE FROM project_grants WHERE org_id=$1 AND project_id=$2
        AND issuer=$3 AND subject=$4`,values)
      return {assigned:false}
    }
    await db.query('INSERT INTO project_grants VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',values)
    return {assigned:true}
  }))
  routes.post(base+'/projects',action(owner,async({db,org,body})=>{
    const input=parse(z.strictObject({name}),body)
    const id=randomUUID()
    await db.query('INSERT INTO projects VALUES ($1,$2,$3)',[org,id,input.name])
    await db.query('INSERT INTO budgets(org_id,project,cap) VALUES ($1,$2,500000)',[org,id])
    return {id}
  }))
  const faq=base+'/projects/:project/faq'
  routes.get(faq,action(owner,async({db,org,params})=>{
    const {rows}=await db.query('SELECT share_faq AS enabled,faq_version AS version FROM projects WHERE org_id=$1 AND id=$2',
      [org,parse(z.uuid(),params.project)])
    if(!rows.length) throw new Denied(404,'project_missing')
    return rows[0]
  }))
  routes.put(faq,action(owner,async({db,org,params,body})=>{
    const {enabled}=parse(z.strictObject({enabled:z.boolean()}),body)
    const {rows}=await db.query(`UPDATE projects SET share_faq=$3,faq_version=gen_random_uuid()
      WHERE org_id=$1 AND id=$2 RETURNING share_faq AS enabled,faq_version AS version`,
      [org,parse(z.uuid(),params.project),enabled])
    if(!rows.length) throw new Denied(404,'project_missing')
    return rows[0]
  }))
  const budget=base+'/projects/:project/budget'
  routes.get(budget,action([...developers,'auditor'],async({db,org,params})=>{
    const project=parse(z.uuid(),params.project)
    const {rows}=await db.query(`SELECT cap,held,spent,cap-held-spent AS available
      FROM budgets WHERE org_id=$1 AND project=$2`,[org,project])
    if(!rows.length) throw new Denied(404,'budget_missing')
    const pending=await db.query(`SELECT id,request_id AS "requestId",provider,maximum,created_at AS "createdAt",
      checks,check_error AS "lastError",check_after AS "nextCheck",review_after<=now()-interval '5 minutes' AS overdue,
      CASE WHEN billing_ref IS NULL OR rate_version IS DISTINCT FROM 'sim-inr-v1' THEN 'manual'
        WHEN checks=3 THEN 'dead_letter' WHEN claim IS NOT NULL AND check_after>now() THEN 'checking'
        ELSE 'queued' END AS state
      FROM attempts WHERE org_id=$1 AND project=$2 AND actual IS NULL AND review_after<=now()
      ORDER BY review_after,id LIMIT 50`,[org,project])
    return {...rows[0],unitsPerINR:10000,pending:pending.rows}
  }))
  routes.put(budget,action(owner,async({db,org,params,body})=>{
    const project=parse(z.uuid(),params.project)
    const {cap}=parse(z.strictObject({cap:z.number().int().min(0).max(2_000_000_000)}),body)
    const result=await db.query(`UPDATE budgets SET cap=$3 WHERE org_id=$1 AND project=$2
      AND spent+held<=$3`,[org,project,cap])
    if(!result.rowCount) throw new Denied(409,'cap_unavailable')
    return {cap}
  }))
  routes.post(budget+'/attempts/:attempt/retry',action(owner,async({db,org,actor,params})=>{
    const changed=await db.query(`UPDATE attempts SET checks=0,check_error=NULL,check_after=now(),
      claim=NULL,requeued_by=$4 WHERE org_id=$1 AND project=$2 AND id=$3 AND actual IS NULL
      AND checks=3 AND billing_ref IS NOT NULL AND rate_version='sim-inr-v1'`,
      [org,parse(z.uuid(),params.project),parse(z.uuid(),params.attempt),JSON.stringify([actor.issuer,actor.subject])])
    if(!changed.rowCount) throw new Denied(409,'retry_unavailable')
    return {queued:true}
  }))
  routes.post(budget+'/attempts/:attempt/resolve',action(owner,async({db,org,actor,params,body})=>{
    const project=parse(z.uuid(),params.project)
    const attempt=parse(z.uuid(),params.attempt)
    const {actual,evidence}=parse(z.strictObject({
      actual:z.number().int().min(0).max(80000),
      evidence:z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9._:-]+$/)
    }),body)
    const changed=await db.query(`UPDATE attempts SET actual=$4,evidence=$5,resolved_by=$6
      WHERE org_id=$1 AND project=$2 AND id=$3 AND review_after<=now()
      AND actual IS NULL AND maximum>=$4`,
      [org,project,attempt,actual,evidence,JSON.stringify([actor.issuer,actor.subject])])
    if(!changed.rowCount){
      const repeat=await db.query(`SELECT 1 FROM attempts WHERE org_id=$1 AND project=$2
        AND id=$3 AND actual=$4 AND evidence=$5`,[org,project,attempt,actual,evidence])
      if(!repeat.rowCount) throw new Denied(409,'resolution_conflict')
    }
    return {recorded:true}
  }))
  const keys=base+'/projects/:project/keys'
  routes.get(keys,action(developers,async({db,org,params})=>{
    const project=parse(z.uuid(),params.project)
    const result=await db.query(`SELECT id,purpose,expires_at AS "expiresAt" FROM virtual_keys
      WHERE org_id=$1 AND project_id=$2 AND revoked_at IS NULL AND expires_at>now()
      ORDER BY expires_at,id`,[org,project])
    return result.rows
  }))
  routes.post(keys,action(developers,async ctx=>{
    const {db,org,params,body}=ctx
    const {purpose}=parse(z.strictObject({purpose:z.enum(['chat','meals']).default('chat')}),body??{})
    const project=parse(z.uuid(),params.project)
    await requireCapacity(ctx)
    const result=await issue(db,org,project,purpose)
    if(!result) throw new Denied(404,'project_missing')
    await recordChange(ctx,{action:'key.issue',keyId:result.id})
    return result
  }))
  for(const operation of ['rotate','revoke']){
    routes.post(keys+'/:id/'+operation,action(developers,async ctx=>{
      const {db,org,params}=ctx
      const project=parse(z.uuid(),params.project)
      const keyId=parse(z.uuid(),params.id)
      if(operation==='rotate') await requireCapacity(ctx)
      const result=await db.query(`UPDATE virtual_keys SET revoked_at=now()
        WHERE org_id=$1 AND project_id=$2 AND id=$3 AND revoked_at IS NULL AND expires_at>clock_timestamp() RETURNING purpose`,
        [org,project,keyId])
      if(!result.rowCount) throw new Denied(404,'key_missing')
      if(operation==='revoke'){
        await recordChange(ctx,{action:'key.revoke',keyId})
        return {revoked:true}
      }
      const replacement=await issue(db,org,project,result.rows[0].purpose)
      if(!replacement) throw new Denied(404,'project_missing')
      await recordChange(ctx,{action:'key.rotate',keyId,replacement:replacement.id})
      return replacement
    }))
  }
  return routes
}
