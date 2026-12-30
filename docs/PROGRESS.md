# Progress

One complete phase (2), six partial phases and three pending. See the [roadmap](ROADMAP.md) for task status.

| Phase | Evidence | Remaining check |
|---|---|---|
| 1 | [Review](integration-review.md) | Live limits |
| 2 | [Completed · CI 9ddac78](https://github.com/rehanshaik108834-collab/Token-Plus/actions/runs/52686117903) | Passed locally and on GitHub |
| 3 | [Partial · Tenant access](learning/tenant-access.md) | Live sign-in |
| 4 | [Embedded SQL](../tests/budgets.test.ts) | Gateway enforcement under contention |
| 5 | Sample FAQ | Safe merging |
| 6 | [Simulator fallback](../tests/stream.test.ts) | Live provider switch |
| 7 | Pending | Refund recovery |
| 8 | Pending | Confirmed text draft |
| 9 | React inspector | Isolated console |
| 10 | Pending | Benchmark and deploy |

## Phase 2 evidence

- d45161e and f83cde3 added SQL migrations, worker shutdown, readiness and structured errors.
- cfb180a and 880d058 brought up PostgreSQL, Redis, both mocks, Express and the independent worker. Replaying migrations preserved an existing hold. The client received data before completion. Restarting the worker during a stream left the response intact and settled one seeded usage report.
- 9ddac78 passed type checking, both tests, the React build, a fresh Docker build and the [recovery exercise](../scripts/check-stack.mjs) in CI. Both server processes also exited with code zero on local shutdown.

## Phase 3 evidence

- c6046ed verified signed access tokens using local keys. 122f094 tested restricted SQL reads and writes on a reused connection after commit and rollback.
- f195185 verified recipient checks, invitation replay rejection and auditor restrictions in PostgreSQL. e0351ec tested project key digests, cross-organization denial, rotation and revocation.
- 07201e3 verified expired and revoked keys return 401. The Compose recovery exercise streamed a simulated answer with a fresh demo key through a worker restart. The accounting fixture remains separate from chat.
- 06ab0ee enforces same-organization project assignments. 64f3f8b verified that unassigned developers cannot see a private project or manage its keys. fc72cc9 confirmed the owner could find and revoke an active key after developer removal without retrieving its secret.
- be3e0bd restricted runtime privileges. 3f72824 separated local logins. d87a579 added [PostgreSQL permission checks](../backend/tests/runtime.integration.ts) for both containers. e0d4b8e verified explicit password loading. Migration replay and worker recovery passed with separate logins.
- 370b60e verified batches of 100, 1 and 0 with active and permanent tenants preserved. cb4496d verified automatic cleanup on worker restart alongside settlement. 24392c9 tested [overlapping sweeps](../backend/tests/cleanup.integration.ts) on 200 distinct expired fixtures in PostgreSQL.
- a9b2b22 isolated Redis request counters by authenticated project. 17df776 verified key sharing, ignored client-supplied scope headers and a 503 during a Redis outage. 6da9784 verified [two settlements with identical IDs](learning/tenant-access.md#what-if-two-organizations-use-the-same-ids) through a worker restart. The test amounts were 3 and 6, with both holds released.
- 8cd267d tested authenticated encryption and tenant binding. a49a453 isolated vault material from the worker. 2d4db50 verified [owner credential operations](learning/tenant-access.md#why-hash-one-key-and-encrypt-the-other) using synthetic Groq and Gemini keys. bddb88b tested request logs and preserved the prior ciphertext when a write returned 503. No live credential was validated.
- [Integration test](../backend/tests/members.integration.ts) uses a test identity. Live sign-in is unverified.

## Next milestone

Verify live sign-in and owner membership through the identity provider. Live provider verification and gateway accounting remain prerequisites for paid calls.
