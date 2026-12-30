import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {Vault,loadVault} from '../src/access/vault.ts'

test('credentials authenticate their tenant, provider and encrypted contents',async()=>{
  const org=randomUUID(), key=randomBytes(32), vault=new Vault(key)
  const value='synthetic-'+randomUUID()
  const encrypted=vault.seal(org,'groq',value)
  assert.notEqual(vault.seal(org,'groq',value),encrypted)
  assert.equal(new Vault(key).open(org.toUpperCase(),'groq',encrypted),value)
  assert.throws(()=>vault.open(randomUUID(),'groq',encrypted))
  assert.throws(()=>vault.open(org,'gemini',encrypted))
  assert.throws(()=>new Vault(randomBytes(32)).open(org,'groq',encrypted))
  for(const offset of [0,12,28]){
    const raw=Buffer.from(encrypted.slice(3),'base64url')
    raw[offset]^=1
    assert.throws(()=>vault.open(org,'groq','v1.'+raw.toString('base64url')))
  }
  assert.throws(()=>vault.open(org,'groq',encrypted.replace('v1.','v2.')))
  assert.throws(()=>vault.open(org,'groq','v1.'))
  assert.throws(()=>new Vault(randomBytes(31)))
  assert.equal(await loadVault(),undefined)
})
