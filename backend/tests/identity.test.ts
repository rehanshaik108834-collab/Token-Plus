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

test('the local console requires a Keycloak bearer token for this client',async()=>{
  const {publicKey,privateKey}=await generateKeyPair('RS256')
  const verify=verifier('https://id.example','token-plus-api',async()=>publicKey,true)
  const token=(typ:string,azp:string)=>new SignJWT({typ,azp}).setProtectedHeader({alg:'RS256',typ:'JWT'})
    .setSubject('user').setIssuer('https://id.example').setAudience('token-plus-api')
    .setIssuedAt().setExpirationTime('1m').sign(privateKey)
  assert.equal((await verify(await token('Bearer','tp-console'))).subject,'user')
  await assert.rejects(verify(await token('ID','tp-console')))
  await assert.rejects(verify(await token('Bearer','other')))
  assert.throws(()=>configuredVerifier({TP_LOCAL_OIDC:'1',OIDC_ISSUER:'http://wrong.example'}))
})
