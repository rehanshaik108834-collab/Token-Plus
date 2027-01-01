import type {Context} from './routes.ts'

type Change =
  | {action:'key.issue'|'key.revoke';keyId:string}
  | {action:'key.rotate';keyId:string;replacement:string}
  | {action:'provider.set'|'provider.remove';provider:'groq'|'gemini'}

export async function recordChange({db,org,actor,params}:Context,change:Change){
  await db.query(`INSERT INTO security_events
    (org_id,actor_issuer,actor_subject,action,project_id,key_id,replacement_id,provider)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [org,actor.issuer,actor.subject,change.action,params.project,
      'keyId' in change?change.keyId:null,'replacement' in change?change.replacement:null,
      'provider' in change?change.provider:null])
}

// Separate statements give a waiting writer a fresh READ COMMITTED snapshot.
export async function credentialCapacity({db,org,actor}:Context){
  const values=[org.toLowerCase(),actor.issuer,actor.subject]
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
    [JSON.stringify(['credential-write',...values])])
  const result=await db.query(`SELECT 1 FROM security_events
    WHERE org_id=$1 AND actor_issuer=$2 AND actor_subject=$3
      AND occurred_at>statement_timestamp()-interval '1 minute'
      AND action IN ('key.issue','key.rotate','provider.set')
    LIMIT 1 OFFSET 29`,values)
  return result.rowCount===0
}
