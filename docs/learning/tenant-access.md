# Phase 3 walkthrough

Imagine two companies using Token Plus. Both call their project Support. If a developer at company A pastes company B's project ID into a request, what stops the request?

1. **Authentication** answers who is calling. For people, [identity.ts](../../backend/src/access/identity.ts) checks an access token's signature, issuer, audience, type and expiry. The issuer and subject together identify a person. A valid token alone grants no membership.
2. **Authorization** answers what that person can do. [The routes](../../backend/src/access/routes.ts) look up their role in the requested organization. Only the configured bootstrap subject can create organizations. Owners can invite developers, reviewers and auditors. Owners create projects. Owners, reviewers and auditors see the organization's project list. Developers start with no projects. They can see and manage keys only for assigned projects.
3. **Row-level security** gives a second check. [The transaction](../../backend/src/access/tenant.ts) takes one connection from the pool, switches to a restricted role and sets the organization locally. PostgreSQL filters the access tables even if a query omits its organization filter. Commit or rollback clears the scope before reuse. A composite foreign key requires the project and organization to match.
4. **Single-use invitations** use a conditional delete. The database returns a role only if the token digest, organization, issuer, recipient and 24-hour deadline match. Membership creation is in the same transaction. An incorrect recipient cannot consume the invitation.
5. **Virtual keys** identify an application. [The key code](../../backend/src/access/keys.ts) generates 32 random bytes and stores a SHA-256 digest. The organization prefix selects a lookup scope. The digest of the whole key must match before the gateway trusts the stored project. Changing the prefix invalidates the digest. Rotation revokes and replaces together. Revocation blocks subsequent requests and leaves an already admitted stream alone.
6. **Demo expiry** limits access to 15 minutes. Redis counts demo creations per source IP in a 60-second window with a limit of ten. PostgreSQL checks expiry on each chat request. Expired rows still need cleanup.

## Try it locally

Start the [Compose stack](../../README.md). In PowerShell run the following without printing or saving the key.

```powershell
$api = 'http://127.0.0.1:4210/v1'
$demo = Invoke-RestMethod -Method Post -Uri "$api/demo"
$headers = @{ Authorization = "Bearer $($demo.key)" }
$body = '{"model":"support","stream":true,"messages":[{"role":"user","content":"Return policy?"}]}'
Invoke-RestMethod -Method Post -Uri "$api/chat/completions" -Headers $headers -ContentType 'application/json' -Body $body
```

Expect a simulated answer. Repeat the last line without `-Headers $headers` to see HTTP 401. After 15 minutes the original header also yields 401.

## Management API

Set OIDC_ISSUER and OIDC_JWKS_URL to trusted HTTPS endpoints, OIDC_AUDIENCE to the API audience and OWNER_SUBJECT to the first owner's subject before starting Compose. Supply a signed RS256 at+jwt bearer access token. Without identity configuration management returns 503. There is no browser login yet.

| Method and path under /v1 | Input |
|---|---|
| POST /organizations | name |
| POST /organizations/{org}/invitations | subject and role |
| POST /organizations/{org}/accept | token from the invitation |
| GET or POST /organizations/{org}/projects | GET lists projects. POST takes name |
| POST /organizations/{org}/projects/{project}/developers | Owner supplies subject and operation (grant or remove) |
| GET /organizations/{org}/projects/{project}/keys | Active key IDs and expiry dates only |
| POST /organizations/{org}/projects/{project}/keys | Empty object. Save the returned key once. It expires after 30 days |
| POST /organizations/{org}/projects/{project}/keys/{id}/rotate or /revoke | Empty object |

Run `pnpm check` and `pnpm test`. After building and starting Compose, run `docker compose run --rm --no-deps gateway node --import tsx --test backend/tests/members.integration.ts`. The integration test uses disposable organizations and a test-only identity function. Separate tests verify locally signed tokens. Neither exercises a live identity provider.

## Walk through a developer leaving a project

An owner invites a developer, then grants them Support using `{"subject":"dev","operation":"grant"}`. The developer can rotate a Support key. Even with the ID of a second project, they receive 403 on that project's key operations. Hiding a button would leave direct API requests unchecked.

When the owner sends `{"subject":"dev","operation":"remove"}`, the developer loses management access. Both assignment changes and key changes lock the same membership row. If a key operation holds a shared lock first, removal waits until it finishes. If removal commits first, the developer's next grant check fails.

An application key can outlive the person who issued it. After removal, list active key IDs as owner. Revoke exposed keys or rotate them and update the applications that use them. Rotation invalidates the old key immediately. Coordinate the switch to avoid downtime.

## Interview question

Why check roles if the database filters by organization? Two users inside the same organization can see the same project, but only one might be allowed to rotate its key. The application decides permissions. The database limits which organization's rows can participate.

Keep this stack local. The development connection can assume a privileged role outside scoped transactions. Production still needs separate migration and runtime credentials, tenant boundaries for accounting and jobs, and encrypted provider credentials. The standalone inspector on port 4100 uses mocks without authentication.
