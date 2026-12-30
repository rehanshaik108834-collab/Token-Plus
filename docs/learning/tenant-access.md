# Phase 3 walkthrough

Imagine two companies using Token Plus. Both call their project Support. If a developer at company A pastes company B's project ID into a request, what stops the request?

1. **Authentication** answers who is calling. For people, [identity.ts](../../backend/src/access/identity.ts) checks an access token's signature, issuer, audience, type and expiry. The issuer and subject together identify a person. A valid token alone grants no membership.
2. **Authorization** answers what that person can do. [The routes](../../backend/src/access/routes.ts) look up their role in the requested organization. Only the configured bootstrap subject can create organizations. Owners can invite developers, reviewers and auditors. Owners create projects. Owners, reviewers and auditors see the organization's project list. Developers start with no projects. They can see and manage keys only for assigned projects.
3. **Row-level security** gives a second check. [The transaction](../../backend/src/access/tenant.ts) takes one connection from the pool, switches to a restricted role and sets the organization locally. PostgreSQL filters the access tables even if a query omits its organization filter. Commit or rollback clears the scope before reuse. A composite foreign key requires the project and organization to match.
4. **Single-use invitations** use a conditional delete. The database returns a role only if the token digest, organization, issuer, recipient and 24-hour deadline match. Membership creation is in the same transaction. An incorrect recipient cannot consume the invitation.
5. **Virtual keys** identify an application. [The key code](../../backend/src/access/keys.ts) generates 32 random bytes and stores a SHA-256 digest. The organization prefix selects a lookup scope. The digest of the whole key must match before the gateway trusts the stored project. Changing the prefix invalidates the digest. Rotation revokes and replaces together. Revocation blocks subsequent requests and leaves an already admitted stream alone.
6. **Demo expiry** limits access to 15 minutes. Redis counts demo creations per source IP in a 60-second window with a limit of ten. PostgreSQL checks expiry on each chat request. A separate worker removes expired demos in batches.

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

## Sign in to the local console

Run `docker compose -f compose.yaml -f compose.identity.yaml up -d --build --wait` from the repository root. Keycloak may need another two minutes to import its realm. Check [discovery](http://127.0.0.1:4280/realms/token-plus/.well-known/openid-configuration), then open [the console](http://127.0.0.1:4210/console). Use these exact loopback addresses. The redirect URI and issuer are fixed for this test.

| Test identity | Password | Starting access |
|---|---|---|
| owner | `Local-owner-only!` | Can create organizations |
| developer | `Local-developer-only!` | No memberships until invited |

These public fixtures are exclusively for synthetic data on a trusted local machine. Keep the development realm off public networks. Do not use personal credentials or real provider keys.

1. Sign in as owner. Create an organization and project.
2. Open a separate private browser session as developer and copy the account ID.
3. As owner, invite that account ID with the developer role. Share the organization ID and one-time invitation token with the developer.
4. Accept in the developer session. The organization appears with no projects. As owner, grant the developer access to the selected project. Use **Refresh projects** in the developer window. Issue an application key.
5. Remove project access and refresh again. The project disappears. Rotate or revoke any application keys that should no longer be trusted. Sign out of both sessions.

With Chrome installed, `node scripts/check-login.mjs` runs the [browser exercise](../../scripts/check-login.mjs) and removes its temporary organization. Stop the local stack with `docker compose -f compose.yaml -f compose.identity.yaml down` to retain database and vault volumes.

### What happens during sign-in?

The [Keycloak browser adapter](https://www.keycloak.org/securing-apps/javascript-adapter) directs the user to the identity server. The password goes to Keycloak. The browser obtains an authorization code and exchanges it using a temporary PKCE verifier. S256 binds the code exchange to the browser that started the login. The adapter keeps access and refresh tokens in memory.

Express verifies the signed access token against the realm's public keys and checks the issuer, API audience, lifetime, bearer type and console client. GET /v1/me uses the verified issuer and subject to look up memberships in PostgreSQL under a read-only role. An organization role comes from the database. A username alone grants no project permissions.

Sign-out ends the browser's Keycloak session. Previously issued access tokens can remain valid until expiry, set to five minutes in the local realm. Reloading the console clears in-memory tokens. Sign in again to resume an existing provider session.

This is real OpenID Connect running locally. Hosted deployment needs HTTPS, private accounts, registered callback and logout URLs and its own identity configuration. The local HTTP exception is limited to the specific Compose issuer, keys endpoint and audience.

## Management API

Set OIDC_ISSUER and OIDC_JWKS_URL to trusted HTTPS endpoints, OIDC_AUDIENCE to the API audience and OWNER_SUBJECT to the first owner's subject before starting Compose. Supply a signed RS256 at+jwt bearer access token. Without identity configuration management returns 503. The optional Compose identity configuration above uses a dedicated Keycloak token profile.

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

Run `pnpm check` and `pnpm test`. After building and starting Compose, run `docker compose run --rm --no-deps gateway node --import tsx --test backend/tests/members.integration.ts`. The integration test uses disposable organizations and a test-only identity function. Separate tests verify locally signed tokens. The separate Chrome exercise uses the running identity provider.

## Walk through a developer leaving a project

An owner invites a developer, then grants them Support using `{"subject":"dev","operation":"grant"}`. The developer can rotate a Support key. Even with the ID of a second project, they receive 403 on that project's key operations. Hiding a button would leave direct API requests unchecked.

When the owner sends `{"subject":"dev","operation":"remove"}`, the developer loses management access. Both assignment changes and key changes lock the same membership row. If a key operation holds a shared lock first, removal waits until it finishes. If removal commits first, the developer's next grant check fails.

An application key can outlive the person who issued it. After removal, list active key IDs as owner. Revoke exposed keys or rotate them and update the applications that use them. Rotation invalidates the old key immediately. Coordinate the switch to avoid downtime.

## Interview question

Why check roles if the database filters by organization? Two users inside the same organization can see the same project, but only one might be allowed to rotate its key. The application decides permissions. The database limits which organization's rows can participate.

## Why give each process its own database login?

Imagine a bug in a request handler tries to raise a customer's spending limit. An Express role check helps decide whether the person has permission. PostgreSQL separately checks whether the gateway process itself may change that column. The gateway login needs an explicit tenant transaction. Owner authorization controls cap edits in Express. PostgreSQL prevents reducing the cap below committed funds and restricts direct changes to spent totals.

| Process | Allowed in local Compose | Example denial |
|---|---|---|
| Migration job | Administer the database over a local socket and provision logins | The admin role cannot log in over the Compose network |
| Gateway | Switch to tp_access in a scoped transaction for tenant tables | Directly change spent totals or create a table |
| Worker | Invoke settlement and expired demo cleanup functions | Read virtual keys, change actual usage or increase a cap |

The [settlement migration](../../backend/migrations/006_scoped_settlement.sql) removes direct table permissions from the worker. The [Compose configuration](../../compose.yaml) mounts the database admin socket into the migration job. Each runtime gets a separate read-only password volume. Replaying migrations reuses the generated credentials. Keep the socket and volumes private.

To repeat the [permission tests](../../backend/tests/runtime.integration.ts) on a running Compose stack, run both commands.

```sh
docker compose exec -T -e TEST_SERVICE=gateway gateway node --import tsx --test backend/tests/runtime.integration.ts
docker compose exec -T -e TEST_SERVICE=worker worker node --import tsx --test backend/tests/runtime.integration.ts
```

A denied statement must return PostgreSQL error 42501. A broken connection or an unrelated query error fails the test.

Keep this stack local. The migration job still has administrator privileges. The gateway chooses the tenant context, so authorization checks remain essential. Worker settlement uses synthetic accounting records. Production still needs verified live pricing and managed secrets. The standalone inspector on port 4100 uses mocks without authentication.

## Why separate expiry from cleanup?

At 10:00 a visitor starts a 15-minute demo. At 10:15 the gateway rejects new calls with that key, even if the worker is offline. The database may still contain the demo. Cleanup reclaims that storage on a later sweep. An already admitted stream can finish.

1. **Scheduling**. The [worker](../../backend/src/worker.ts) starts a sweep on boot and waits 60 seconds after a partial batch or an error. A full batch triggers another sweep after one second. A second connection keeps the settlement loop independent.
2. **Batching**. The [database function](../../backend/migrations/005_demo_cleanup.sql) selects up to 100 expired organizations in expiry order. A partial index excludes permanent organizations. PostgreSQL removes related project and key rows through cascading foreign keys.
3. **Least privilege**. The worker can execute this specific function. It cannot choose an organization to delete. The function runs under a restricted role with an expiry policy, a fixed search path and no login. It returns only a count.
4. **Concurrency**. A row lock marks an organization as claimed until commit or rollback. SKIP LOCKED lets a second transaction work on other expired rows immediately. A rollback leaves those rows eligible for a future sweep.
5. **Idempotency**. Repeating a completed cleanup leaves the same surviving data if no additional demos have expired. This makes retry safe after a lost response.

The [batch test](../../backend/tests/expiry.test.ts) expects counts of 100, 1 and 0 for 101 expired demos. The [stack exercise](../../scripts/check-stack.mjs) pauses the scheduler, seeds 200 temporary fixtures and runs [two overlapping transactions](../../backend/tests/cleanup.integration.ts) with worker credentials. It also checks cleanup on restart alongside settlement. Run the recovery exercise only against an isolated local stack.

## What if two organizations use the same IDs?

Imagine two stores ask the same question through projects with the same UUID. A Redis key based on the prompt or project alone could let one store consume the other's allowance.

The [chat limiter](../../backend/src/access/traffic.ts) counts validated chat requests under `tp:v2:chat:{<organization UUID>:<project UUID>}`. Both IDs come from the authenticated key's database record. All keys for one project share the counter. A Redis script increments it and starts a 60-second expiry on the first request. The local default allows 60 requests per window. The next request gets 429. If the check fails, chat returns 503 before contacting a provider. The [traffic limiter](spending.md#traffic-limits) also checks token and stream limits. It stores no prompts or answers. Demo creation still uses its own IP limit because the visitor has no organization yet.

The [integration test](../../backend/tests/members.integration.ts) uses a limit of one. Two concurrent requests in A receive one success and one denial. A second key for A cannot borrow B's allowance by sending different organization and project headers. B still succeeds with the same project ID and question. Disconnecting the test client verifies the Redis failure path.

For accounting, a budget belongs to an organization and project together. An attempt adds a third ID. The [settlement function](../../backend/migrations/006_scoped_settlement.sql) locks one ready attempt, marks that exact row processed and updates only its matching budget in one statement. The worker gets a boolean result. It cannot supply a destination project or directly modify the tables.

| Organization | Project | Attempt | Initial hold | Actual | Final held | Final spent |
|---|---|---|---:|---:|---:|---:|
| A | Same ID | Same ID | 8 | 3 | 0 | 3 |
| B | Same ID | Same ID | 8 | 6 | 0 | 6 |

The [recovery test](../../scripts/check-stack.mjs) seeds these amounts while the worker is stopped. The [budget test](../../tests/budgets.test.ts) also verifies B's hold stays unchanged until its own usage arrives. The gateway still uses simulated providers. The [two-gateway exercise](spending.md) verifies per-attempt charging. Future response caching will need separate isolation checks.

## Why hash one key and encrypt the other?

A developer's application sends its virtual key to Token Plus. The gateway can hash the presented value and compare it with a stored digest. It never needs to recover the original virtual key.

A provider credential travels in the opposite direction. A future adapter will need the original credential to authenticate with Groq or Gemini. The [vault](../../backend/src/access/vault.ts) keeps a recoverable encrypted copy using [Node's authenticated encryption API](https://nodejs.org/api/crypto.html) and AES-256-GCM. Each write uses a fresh random 12-byte nonce. The organization ID, provider and format version are authenticated alongside the ciphertext. Copying a row to another provider or organization causes authentication to fail. The server never returns a decrypted provider credential over HTTP.

### Owner operations

Use the management bearer token and `/v1/organizations/{org}/providers/{provider}` with `groq` or `gemini`. Keep credentials out of URLs, chat messages and commits. Use synthetic values locally.

| Method | Behavior |
|---|---|
| PUT | Save or replace with a JSON body such as `{"apiKey":"synthetic-example-only"}`. A successful write leaves virtual keys unchanged. |
| GET | Return only provider and configured status. This indicates a stored record. It does not validate the key with the provider. |
| DELETE | Remove the stored credential. Repeating the request leaves it absent. Revoke the upstream key separately in the provider account. |

The [internal lookup](../../backend/src/access/providers.ts) checks the organization, project, active virtual key and demo status. Chat still goes to simulators. No live adapter consumes these credentials yet.

### Local storage and recovery

Compose provisions a 32-byte binary vault key in the gateway login volume. The migration job can write the volume. The gateway mounts it read-only. The worker has no mount. Keep a protected backup of the key separate from database backups. Losing it makes existing ciphertext unusable. Local provisioning refuses to create a replacement when provider records exist. A non-Compose gateway can use TP_VAULT_KEY_FILE pointing to a raw 32-byte file. Missing configuration disables writes with 503. An unreadable or incorrectly sized configured file stops startup.

Rotating a provider key replaces one record. Rotating the encryption key requires a separate re-encryption procedure. Before deployment, use managed secrets, HTTPS and tested key recovery. See the [OWASP storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html).
