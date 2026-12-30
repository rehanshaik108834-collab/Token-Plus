import type pg from 'pg'
import type {Provider,Vault} from './vault.ts'
import {scoped} from './tenant.ts'
import type {authenticate} from './keys.ts'

type VerifiedKey=NonNullable<Awaited<ReturnType<typeof authenticate>>>

// For server-side adapters only. Never return this value through a management route.
export async function resolveProviderKey(pool:pg.Pool,vault:Vault,scope:VerifiedKey,provider:Provider){
  if(scope.demo) return
  return scoped(pool,scope.org,async db=>{
    const {rows}=await db.query(`SELECT s.ciphertext FROM provider_secrets s
      JOIN organizations o USING(org_id) JOIN virtual_keys k USING(org_id)
      WHERE s.org_id=$1 AND k.project_id=$2 AND k.id=$3 AND s.provider=$4
      AND o.demo_until IS NULL AND k.revoked_at IS NULL AND k.expires_at>now()`,
      [scope.org,scope.projectId,scope.keyId,provider])
    if(rows.length) return vault.open(scope.org,provider,rows[0].ciphertext)
  })
}
