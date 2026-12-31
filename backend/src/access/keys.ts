import {createHash,randomBytes,randomUUID} from 'node:crypto'
import type pg from 'pg'
import {z} from 'zod'
import {scoped} from './tenant.ts'

export const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
export const secret=()=>randomBytes(32).toString('base64url')

export async function issue(db:pg.PoolClient,org:string,projectId:string,purpose:'chat'|'meals'='chat'){
  const id=randomUUID()
  const key='tp_'+org+'.'+secret()
  const {rows}=await db.query(`INSERT INTO virtual_keys(org_id,project_id,id,digest,expires_at,purpose)
    SELECT p.org_id,p.id,$3,$4,least(now()+interval '30 days',o.demo_until),$5
    FROM projects p JOIN organizations o USING(org_id)
    WHERE p.org_id=$1 AND p.id=$2 RETURNING expires_at`,[org,projectId,id,digest(key),purpose])
  if(rows.length) return {id,key,projectId,expiresAt:rows[0].expires_at}
}

export async function authenticate(pool:pg.Pool,header?:string,acquired?:()=>void){
  const key=header?.match(/^Bearer (tp_[\da-f-]{36}\.[\w-]{43})$/i)?.[1]
  if(!key) return
  const org=key.slice(3,39)
  if(!z.uuid().safeParse(org).success) return
  return scoped(pool,org,async db=>{
    // Reuse a statement per connection. Every execution checks the current
    // tenant, key status and expiration. Never cache the authorization result.
    const {rows}=await db.query({name:'tp-key-lookup-v1',values:[org,digest(key)],
      text:`SELECT k.project_id,k.id,k.purpose,o.demo_until,p.faq_version,p.share_faq FROM virtual_keys k
      JOIN organizations o USING(org_id)
      JOIN projects p ON p.org_id=k.org_id AND p.id=k.project_id
      WHERE k.org_id=$1 AND digest=$2 AND revoked_at IS NULL AND expires_at>now()
      AND (demo_until IS NULL OR demo_until>now())`})
    if(rows.length) return {org,purpose:rows[0].purpose,projectId:rows[0].project_id,keyId:rows[0].id,faqVersion:rows[0].faq_version,shareFaq:rows[0].share_faq,demo:!!rows[0].demo_until}
  },acquired)
}
