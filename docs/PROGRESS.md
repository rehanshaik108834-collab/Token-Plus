# Progress

Seven complete phases (2 through 5 and 7 through 9) and four partial phases (1, 6, 10 and 11). See the [roadmap](ROADMAP.md) for task status.

| Phase | Evidence | Remaining check |
|---|---|---|
| 1 | [Review](integration-review.md) | Live limits |
| 2 | [Completed · CI 9ddac78](https://github.com/rehanshaik108834-collab/Token-Plus/actions/runs/52686117903) | Passed locally and on GitHub |
| 3 | [Complete · Tenant access](learning/tenant-access.md#sign-in-to-the-local-console) | Local Keycloak and Chrome verified |
| 4 | [Complete · Spending and traffic](learning/spending.md) | Simulated rates verified under contention |
| 5 | [Complete · FAQ chatbot](learning/faq.md) | 50 readers across two gateways verified with a simulator |
| 6 | [Partial · Local routing verified](learning/routing.md) | Live Groq to Gemini switch deferred |
| 7 | [Complete · Sandbox agent and refunds](learning/refunds.md) | Crash recovery and single balance change verified locally |
| 8 | [Complete · Local Nutrivo integration](learning/nutrivo.md) | Separate client branch for review. Live models remain deferred |
| 9 | [Complete · Console and local demo](learning/activity.md) | Local monitoring verified. Public hosting remains in Phase 10 |
| 10 | [Partial · Local release rehearsal](RELEASE.md) | Uncached bursts, off-host recovery and public hosting |
| 11 | [Partial · Provider HTTP integration](learning/provider-http.md) | Live transport, pricing, eligibility and provider verification |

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
- bef86b7 verified membership discovery with a read-only SQL role. 1ff4f0b imported the local Keycloak realm. a4f14ee and 68b08f9 verified [two real browser sessions](../scripts/check-login.mjs), PKCE, invitations, project grants and removal, application keys, synthetic provider credentials and logout. Hosted identity deployment remains a release concern.

## Phase 4 evidence

- 219265c and 46b576b added tenant-scoped metering, separate primary and backup reservations, and evidence-based review.
- 7c77c19 verified six calls and fourteen denials under a ₹50 cap. Before any reply ₹48 was held. After six receipts ₹18 was spent. Timeout, partial output, two outages and duplicate resolution checks passed.
- 4d80235 tested shared request, token and concurrency limits across gateway processes.
- 765ee05 verified owner cap editing, developer chat and a second denial through the [browser exercise](../scripts/check-login.mjs). All charges use test prices.

## Phase 5 evidence

- The [two-gateway exercise](../backend/tests/faq.integration.ts) served 50 complete answers through one simulator call. The ledger recorded one ₹3 charge. Replay added no charge. Private input, policy changes, tenant boundaries, cancellation and interrupted streams were checked.
- [Unit tests](../backend/tests/faq.test.ts) cover split placeholders and a stalled socket double. Chrome exercised Stop, repeat and private requests at both slow and normal simulator speeds.
- The local regression run for phases 2–4 included migration replay, worker recovery, SQL permissions, tenant access, cleanup, login and spending. In the budget race, six holds reserved ₹48, fourteen requests were denied and ₹18 settled.

## Phase 6 evidence

- Two gateways shared throttling and recovery state. The [routing tests](../backend/tests/routing.integration.ts) verified one recovery permit among 16 contenders, tenant isolation, stale result rejection and no switch after partial output.
- After a primary timeout the user saw only the backup response. The worker settled the backup's ₹3 and a late ₹2 receipt from the primary. The final simulated balance showed ₹5 spent and no remaining hold.
- [Offline protocol tests](../backend/tests/contracts.test.ts) used synthetic Groq and Gemini events. No paid request was made. Live account eligibility, pricing and failover remain open in phases 1 and 6.

## Phase 7 evidence

- The [MCP exercise](../backend/tests/agent.integration.ts) verified authorization, rejection of changed amounts, concurrent approvals, time and credit limits, total calls and repeated failures. A missing receipt triggered review. An expired approval and a revoked reviewer each prevented submission.
- The test interrupted a worker after a confirmed failure and separately after a successful retry. The same operation ID produced one ₹750 change, one paid receipt and zero remaining paise. Two confirmed failures stopped at attempt two.
- [Chrome](../scripts/check-login.mjs) exercised a developer request and owner approval with the worker stopped. Chat streamed during the outage. Restarting the worker completed the sandbox refund. Both runtime database roles were denied direct store access.

## Phase 8 evidence

- The [meal integration test](../backend/tests/meals.integration.ts) covered chat and meal key separation, rotation, cache bypass, private input refusal, independent metering, project budget denial and revocation.
- The [cross-app test](../scripts/check-nutrivo.mjs) used a disposable MongoDB database and [Nutrivo feature branch](https://github.com/rehanshaik108834-collab/Nutrivo/tree/feature/token-plus-meals). Concurrent confirmations saved one text meal. Expired, incomplete, altered and cross-user requests failed. Chrome saved a confirmed text meal and a photo with a stubbed Gemini response. Three previews produced three simulated charges.
- On 16 separate synthetic examples, Mock A matched 16 and Mock B matched 11. See the [evaluation and limitations](learning/nutrivo.md#simulator-comparison). The comparison covers deterministic parsing only.

## Phase 9 evidence

- The [demo exercise](../scripts/check-demo.mjs) verified a primary timeout, interrupted output, missing receipt, provider throttling and a double outage. It checked attempts, held funds, settled costs, trace search and an exhausted budget. Two demo workspaces and one invited workspace stayed isolated.
- The worker retried one confirmed unchanged refund. After expiry, the second demo key failed and the order was removed. Chrome verified trace lookup, a cache hit, a rejected refund and the budget alert. The [signed-in test](../scripts/check-login.mjs) searched a meal trace.
- The [membership test](../backend/tests/members.integration.ts) now uses the CI gateway deadline and requires the terminal stream marker. A shorter test deadline previously interrupted an otherwise healthy slow response.
- The optional [monitoring exercise](../scripts/check-monitor.mjs) verified all four Grafana panels through Prometheus. Request history is asynchronous. The authoritative spending record is separate.

## Phase 10 evidence

- [Three matched pairs](BENCHMARK.md) completed with zero errors across 600 measured requests. Added p95 time to first text was 482.11, 1701.16 and 1924.20 ms. The final segmented network repeated all 600 without errors at 719.18, 307.02 and 742.40 ms added p95. All missed the 15 ms target. A separate burst returned 41 HTTP 503 responses. Reliability under consecutive bursts remains open.
- Five k6 users completed 250 HTTP requests with no failures. This workload allows FAQ caching.
- [Recovery drill](../scripts/check-recovery.mjs) verified worker survival, single settlement, authenticated backup restoration in the same PostgreSQL cluster and gateway/worker rollback to d23af1b and back. Both versions passed the local HTTPS checks.
- [Local HTTPS and isolation](RELEASE.md) checked streaming, simulated failover, blocked private routes, TCP isolation and configured resource limits. The [API guide](API.md) distinguishes the demo from invited access.

### Performance and reliability follow-up

- [Step-by-step analysis](learning/performance.md) and [raw measurements](performance-results.ndjson). A locked receipt used to trigger an unnecessary backup. The primary now streams through the lock while its full hold stays in force.
- A forced budget lock returned 503 before any upstream call. A forced receipt timeout recovered with a single local write retry. Replaying that receipt left the balance unchanged.
- The final unpaced and paced comparisons passed 1,200 measured streams and verified 840 simulated charges including other test traffic. All ten projects per run ended with zero held. The separate cached k6 workload passed 250 checks.
- Median unpaced added p95 changed from 1653.91 to 1619.35 ms. The results remain variable and above 15 ms. A 20-connection experiment did not consistently help, so the pool stays at ten.
- Local regression checks passed, including management log privacy, tenant budgets, routing, worker restart, Chrome sign-in, demo isolation and all four monitoring panels. Docker timeouts and an interrupted demo required rerunning the affected checks. The original timeouts were retained.

### Queueing and arrival-rate follow-up

- [Local profiling](learning/queueing.md) recorded database lock waits, connection queues and event-loop delay. Eight comparisons passed 4,800 measured streams and verified 3,360 charges including additional test traffic. See the [batch data](profile-results.ndjson).
- With a prepared key lookup at 40 scheduled arrivals per second, added p95 was 16.51, 14.75 and 17.95 ms. At 100 concurrent streams with profiling off it was 1102.02, 423.98 and 640.20 ms. The 15 ms burst target remains unmet.
- The burst queue peaked at 86–90 callers in profiled runs. Ten of 560 probes observed lock waits. We retained bound tenant parameters and the ten-connection pool. The profiler is disabled by default.

### Backpressure and overload protection

- [Bounded admission](learning/admission.md) covers chat and meal drafts. Verification is shared, followed by round-robin scheduling between authenticated organizations. Tests cover key revocation while queued, cancellation, expiry and retry hints.
- [Local surge](admission-results.ndjson) accepted 128 of 200 submissions and refused 72 before dispatch. All ten follow-up calls succeeded. The ledger matched 138 successful requests with zero remaining holds.
- All 1,800 measured streams in the separate comparisons completed. Repeat burst added p95 was 1072.16, 925.84 and 882.95 ms. Waiting now occurs mainly during admission. The 15 ms target remains open.

### Local horizontal scaling

- The [two-gateway rehearsal](learning/scaling.md) served eight competing requests through Caddy, split 4/4. One reservation succeeded, seven were denied and the ledger settled one charge.
- Sixty FAQ requests split 30/30 with a single upstream call and a shared limit on request 61. Interrupted text produced no second attempt.
- After the readiness checks stabilized, the surviving gateway handled four streams. The restored pair split four more 2/2. All eight charges settled with no remaining holds.
- Scale-down, network isolation, local TLS and single-replica image rollback passed. On a repeat scale-down Docker Desktop returned an inspection error. Retrying restored one healthy gateway and the HTTPS and isolation checks passed again. This one-host test does not establish a throughput gain or continuity during a host outage.

### Local gateway capacity comparison

After a CI outage failure, [least-connections routing](learning/scaling.md) passed all 600 concurrent survivor probes. Under round robin 28 of 600 had failed with one replica offline. POST retries remain disabled.

The [updated HTTPS benchmark](learning/scale-load.md) measured 6,480 attempts including warm-up. All 6,441 completed answers matched one receipt each, 39 admission timeouts were uncharged and zero holds remained. At 100 concurrent streams, one gateway completed 42.64 and 59.31 answers/s. Two completed 100.28 and 97.02, using roughly twice the gateway CPU. Separate failed batches and proxy changes are recorded with the results. The 15 ms overhead target, sustained fairness and overload reliability remain open.

### Tenant fairness under competing traffic

The [fixed-rate experiment](learning/fairness.md) checked 3,240 measured requests and 120 warm-ups. All settled once with no holds. In four mixed batches per version, quiet tenants' P95 key wait fell from 414–734 ms to 124–242 ms with one gateway. Busy tenants waited longer for first text. Revocation and cancellation tests passed. A separate two-gateway run and 600 survivor probes passed. Scheduling hints are local to each gateway.

### PostgreSQL pool budget

The [pool study](learning/pools.md) compares a single gateway with two replicas sharing ten application connections. Each scaled gateway now defaults to five connections and three simultaneous verification slots. Across 13 trials, 6,151 measured answers completed and 349 timed out before admission. The final two-gateway repeat completed 488/500. All charges reconciled. The extra reservation queue was discarded. Sustained overload remains open.

### Distributed observability

The [monitoring rehearsal](learning/tracing.md) connected one gateway request to both simulated providers and the settlement worker in a 19-span Grafana trace. A cache hit skipped new provider and worker work. The browser displayed the trace, all metric queries returned data, the provider warning fired live, and rule fixtures verified firing and recovery for both warnings. With Jaeger stopped, a stream settled once with no outstanding holds. Export remains optional and local.

### Credential security

The [credential tests](learning/security.md) verified isolated history for owners and auditors, rejected expired rotations and produced one winner for two simultaneous rotations. After one provider save, 29 of 31 concurrent creations succeeded. Both remaining calls returned 429. Revocations and provider removal still worked. The gateway ran as UID 1000 and both runtime database checks passed. All 202 package resolutions included SHA-512 integrity metadata. External dependency advisory review remains open.

### Dependency recovery

The [local recovery drill](learning/resilience.md) exposed an orders crash during PostgreSQL shutdown. After the fix, both gateway and orders recovered without process restarts. Redis downtime blocked new work while an active stream finished. A pending receipt survived database restart and settled once. Across six simulated attempts, ₹9 settled and ₹21 stayed reserved for three missing receipts. At a ₹30 cap the next request returned 402 without another attempt. Refund recovery tests also passed.

### Automated receipt recovery

The [reconciliation drill](learning/reconciliation.md) recovered a missing ₹3 simulated receipt from an ₹8 hold with one provider attempt and one settlement. PostgreSQL tests verified competing workers, expired claims, invalid evidence, backoff, exhausted checks, overdue warnings and owner decisions that race a lookup. Chrome verified that both users saw the overdue hold while only the owner could retry and record confirmed zero usage. Release isolation passed with one and two gateways. Live billing evidence and external paging remain unverified.

## Phase 11 evidence

The [support chat rehearsal](learning/provider-http.md) used two provider formats on a loopback server, synthetic credentials, PostgreSQL, Redis and the settlement worker. One Groq success followed by a silent timeout and a Gemini success settled 71 test units and kept 4,864 held. A partial response prevented fallback. A tight cap prevented the second dispatch. TypeScript, 28 unit tests and the provider, membership, routing and budget integration suites passed locally. Normal deployments still use the simulators.

## Next milestone

The historical 503s remain unexplained. Tune provisional overload limits with sustained uncached traffic and per-tenant latency on a dedicated host. Public hosting is deferred by request. Off-host verification remains open. Paid dispatch remains disabled. Phases 1 and 6 still need live account verification.
