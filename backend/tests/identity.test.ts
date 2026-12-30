import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPair, SignJWT } from 'jose'
import { configuredVerifier, verifier } from '../src/access/identity.ts'

test('accept only signed, current access tokens intended for this API', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const verify = verifier('https://auth.example', 'token-plus', async () => publicKey)
  const token = (aud='token-plus', exp='5m', typ='at+jwt', issuer='https://auth.example') =>
    new SignJWT({role:'owner'}).setProtectedHeader({alg:'RS256',typ})
      .setSubject('user1').setIssuer(issuer).setAudience(aud)
      .setIssuedAt().setExpirationTime(exp).sign(privateKey)
  assert.deepEqual(await verify(await token()),{issuer:'https://auth.example',subject:'user1'})
  for (const bad of [await token('another'), await token(undefined,'-5m'),
    await token(undefined,undefined,'JWT'), await token(undefined,undefined,undefined,'https://other.example'),
    'invalid']) await assert.rejects(verify(bad))
  assert.throws(()=>configuredVerifier({OIDC_ISSUER:'https://auth.example'}))
})
