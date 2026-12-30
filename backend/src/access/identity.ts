import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

export type Identity = { issuer: string; subject: string }
export type Verify = (token: string) => Promise<Identity>

export function verifier(issuer: string, audience: string, keys: JWTVerifyGetKey): Verify {
  return async token => {
    const { payload } = await jwtVerify(token, keys, {
      issuer, audience, algorithms: ['RS256'], typ: 'at+jwt',
      requiredClaims: ['exp', 'sub', 'iat']
    })
    if (typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 255)
      throw Error('Invalid subject')
    return { issuer, subject: payload.sub }
  }
}

// The issuer and key URL come only from operator configuration.
export function configuredVerifier(env: NodeJS.ProcessEnv): Verify | undefined {
  const { OIDC_ISSUER: issuer, OIDC_AUDIENCE: audience, OIDC_JWKS_URL: jwks } = env
  if (!issuer && !audience && !jwks) return
  if (!issuer || !audience || !jwks ||
      [issuer, jwks].some(s => new URL(s).protocol !== 'https:'))
    throw Error('Provide an HTTPS issuer, HTTPS JWKS URL and API audience')
  return verifier(issuer, audience, createRemoteJWKSet(new URL(jwks)))
}
