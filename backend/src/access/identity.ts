import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

export type Identity = { issuer: string; subject: string }
export type Verify = (token: string) => Promise<Identity>

export function verifier(issuer: string, audience: string, keys: JWTVerifyGetKey, keycloak=false): Verify {
  return async token => {
    const { payload } = await jwtVerify(token, keys, {
      issuer, audience, algorithms: ['RS256'], typ: keycloak?'JWT':'at+jwt',
      requiredClaims: ['exp', 'sub', 'iat']
    })
    if(keycloak && (payload.typ!=='Bearer' || payload.azp!=='tp-console'))
      throw Error('Expected a console access token')
    if (typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 255)
      throw Error('Invalid subject')
    return { issuer, subject: payload.sub }
  }
}

// The issuer and key URL come only from operator configuration.
export function configuredVerifier(env: NodeJS.ProcessEnv): Verify | undefined {
  const { OIDC_ISSUER: issuer, OIDC_AUDIENCE: audience, OIDC_JWKS_URL: jwks } = env
  if(env.TP_LOCAL_OIDC==='1'){
    if(issuer!=='http://127.0.0.1:4280/realms/token-plus'||audience!=='token-plus-api'||
      jwks!=='http://identity:8080/realms/token-plus/protocol/openid-connect/certs')
      throw Error('Invalid local identity configuration')
    return verifier(issuer,audience,createRemoteJWKSet(new URL(jwks)),true)
  }
  if (!issuer && !audience && !jwks) return
  if (!issuer || !audience || !jwks ||
      [issuer, jwks].some(s => new URL(s).protocol !== 'https:'))
    throw Error('Provide an HTTPS issuer, HTTPS JWKS URL and API audience')
  return verifier(issuer, audience, createRemoteJWKSet(new URL(jwks)))
}
