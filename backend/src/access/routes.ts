import {Router, type RequestHandler} from 'express'
import type pg from 'pg'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {z} from 'zod'
import {scoped} from './tenant.ts'
import type {Identity,Verify} from './identity.ts'

export type Access = { pool:pg.Pool; verify?:Verify; bootstrap?:string }
const name=z.string().trim().min(1).max(80)
const invitation=z.strictObject({
  subject:z.string().min(1).max(255),
  role:z.enum(['developer','reviewer','auditor'])
})
export const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
export const secret=()=>randomBytes(32).toString('base64url')
export class Denied extends Error {
  constructor(readonly status:number,reason:string){super(reason)}
}
function parse<T>(schema:z.ZodType<T>,input:unknown) {
  const result=schema.safeParse(input)
  if(!result.success) throw new Denied(400,'invalid_request')
  return result.data
}
type Context={db:pg.PoolClient;org:string;actor:Identity;body:unknown;params:Record<string,string>}

export function management(access:Access){
  const routes=Router()
  function action(roles:string[],task:(ctx:Context)=>Promise<unknown>):RequestHandler {
    return async(req,res,next)=>{
      try {
        if(!access.verify) throw new Denied(503,'identity_unconfigured')
        const token=req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
        if(!token) throw new Denied(401,'access_token_required')
        const actor=await access.verify(token).catch(()=>{throw new Denied(401,'invalid_token')})
        const params=req.params as Record<string,string>
        const org=params.org===undefined?randomUUID():parse(z.uuid(),params.org)
        const result=await scoped(access.pool,org,async db=>{
          if(roles.length){
            const {rows}=await db.query(
              'SELECT role FROM memberships WHERE org_id=$1 AND issuer=$2 AND subject=$3 FOR SHARE',
              [org,actor.issuer,actor.subject])
            if(!roles.includes(rows[0]?.role)) throw new Denied(403,'forbidden')
          }
          return task({db,org,actor,body:req.body,params})
        })
        res.json(result)
      } catch(error){ next(error) }
    }
  }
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
  routes.get(base+'/projects',action([...developers,'reviewer','auditor'],async({db})=>
    (await db.query('SELECT id,name FROM projects ORDER BY name')).rows))
  routes.post(base+'/projects',action(developers,async({db,org,body})=>{
    const input=parse(z.strictObject({name}),body)
    const id=randomUUID()
    await db.query('INSERT INTO projects VALUES ($1,$2,$3)',[org,id,input.name])
    return {id}
  }))
  return routes
}
