import type pg from 'pg'
import type {Access} from './access/routes.ts'
import {Denied} from './access/routes.ts'
import {z} from 'zod'

const search=z.union([z.uuid(),z.string().regex(/^[a-f0-9]{32}$/),z.literal('')])
export async function activity(db:pg.PoolClient,access:Access,org:string,project:string,filter:unknown){
  const query=search.safeParse(filter??'')
  if(!query.success||!z.uuid().safeParse(project).success) throw new Denied(400,'invalid_search')
  const args=[org,project]
  const budget=(await db.query('SELECT cap,held,spent FROM budgets WHERE org_id=$1 AND project=$2',args)).rows[0]
  if(!budget) throw new Denied(404,'project_missing')
  const totals=(await db.query(`SELECT count(*)::int requests,
    count(*) FILTER(WHERE outcome<>'complete')::int errors,
    count(*) FILTER(WHERE cache='hit')::int hits,
    percentile_disc(0.95) WITHIN GROUP (ORDER BY elapsed) AS p95
    FROM request_history WHERE org_id=$1 AND project=$2 AND recorded>=now()-interval '24 hours'`,args)).rows[0]
  const providers=(await db.query(`SELECT provider,count(*)::int calls,
    coalesce(sum(actual) FILTER(WHERE processed),0)::int spent,
    count(*) FILTER(WHERE actual IS NULL)::int missing
    FROM attempts WHERE org_id=$1 AND project=$2 AND created_at>=now()-interval '24 hours'
    GROUP BY provider`,args)).rows
  const history=(await db.query(`SELECT h.id,h.trace,h.recorded,h.route,h.cache,h.outcome,h.elapsed,h.status,h.events,h.fault,
    COALESCE((SELECT json_agg(json_build_object('provider',provider,'actual',actual,'maximum',maximum,
      'settled',processed,'id',a.id,'inputTokens',a.input_tokens,'outputTokens',a.output_tokens,
      'rateVersion',a.rate_version) ORDER BY created_at) FROM attempts a
      WHERE (a.org_id,a.project,a.request_id)=(h.org_id,h.project,h.id)), '[]') attempts
    FROM request_history h WHERE org_id=$1 AND project=$2
    AND ($3::text='' OR h.id=$4::uuid OR h.trace=$3)
    ORDER BY recorded DESC LIMIT 30`,[...args,query.data,z.uuid().safeParse(query.data).success?query.data:null])).rows
  const names=['mock-a','mock-b',...['groq','gemini'].filter(name=>providers.some(p=>p.provider===name))]
  const routes=await Promise.all(names.map(async(provider,i)=>{
    const data=await access.redis?.hGetAll('tp:circuit:v1:'+org+':'+(i<2?'mock-'+i:provider)).catch(()=>undefined)
    const health=!data?'unknown':!data.epoch?'idle':data.until?
      Number(data.until)>Date.now()?'paused or probing':'probe due':data.errors?'degraded':'available'
    return {provider,calls:0,spent:0,missing:0,...providers.find(p=>p.provider===provider),health}
  }))
  const alerts:string[]=[]
  if(budget.spent+budget.held>=budget.cap) alerts.push('Budget exhausted. New paid attempts are blocked.')
  else if((budget.spent+budget.held)*5>=budget.cap*4) alerts.push('At least 80% of the project budget is spent or held.')
  if((await db.query('SELECT 1 FROM attempts WHERE org_id=$1 AND project=$2 AND actual IS NULL LIMIT 1',args)).rowCount) alerts.push('Missing usage receipts. Reservations are still held.')
  if(routes.some(r=>r.health==='paused or probing')) alerts.push('A provider is on cooldown or testing recovery.')
  return {budget,totals,history,routes,alerts}
}
