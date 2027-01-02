# Token Plus roadmap

See [progress](PROGRESS.md) for evidence. A checked item means its stated scope has been verified. Close a phase only when all its checks pass.

## 1. Integration feasibility

- [x] Review Nutrivo photo schema and document provider risks
- [ ] Verify cost ceiling, model support and eligibility on both live accounts

## 2. Foundation

- [x] Set up pnpm, strict TypeScript, Express, React and the shared contract
- [x] Start PostgreSQL, Redis, two simulators, gateway and worker with Compose
- [x] Apply versioned migrations twice without changing data
- [x] Add structured errors, request logs, graceful shutdown and readiness
- [x] Prove progressive delivery while restarting an independent worker
- [x] Run type checks, automated tests and separate builds in CI

## 3. Tenant access

- [x] Verify signed access tokens locally and enforce organization roles
- [x] Test PostgreSQL row isolation and single-use invitations
- [x] Issue, rotate and revoke project keys and reject expired demo sessions
- [x] Limit developer project visibility and key operations to owner assignments
- [x] Verify removal and active key inventory without exposing secrets
- [x] Verify browser sign-in, organization roles and sign-out with a running local Keycloak server
- [x] Separate Compose runtime credentials and restrict migration access to the admin socket
- [x] Remove expired demos automatically and verify concurrent cleanup and restart
- [x] Verify SQL connection reuse, per-project Redis counters and settlement jobs with identical IDs
- [x] Encrypt provider credentials for invited organizations and test owner-only replacement and deletion

## 4. Spending and traffic

- [x] Verify basic holds and duplicate settlement in PGlite
- [x] Reserve for each gateway attempt and reconcile missing usage
- [x] Test two gateways competing for ₹50 with 20 requests at ₹8 each
- [x] Enforce a shared Redis request counter per project
- [x] Verify limits across multiple gateways and enforce token and concurrency limits

## 5. FAQ chatbot

- [x] Stream sample store answers
- [x] Mask configured data and exclude private results from sharing
- [x] Merge 50 public requests and handle slow readers and disconnects

## 6. Provider routing

- [x] Fail over between two simulators
- [x] Check Groq and Gemini request and response formats with synthetic events
- [x] Test throttling, circuit recovery, partial output and late usage
- [ ] Verify live Groq to Gemini failover with separate holds

## 7. Agent and refunds

- [x] Expose authorized MCP tools and approval inbox
- [x] Verify one ₹750 change across retries, lost replies and worker crashes
- [x] Enforce tool count, repeat, time and spending limits

## 8. Nutrivo

- [x] Use text drafts with explicit confirmation and preserve photos
- [x] Evaluate held-out examples for accuracy, clarification rate and cost with both simulators

## 9. Console and demo

- [x] Show request IDs and simulated provider paths
- [x] Connect workspace creation, invitations, developer assignments and key management
- [x] Show project balances, cap editing and missing receipt review
- [x] Connect refund inbox and approval history
- [x] Connect usage history, alerts and traces
- [x] Test isolated public demos with no live access
- [x] Verify local Prometheus and Grafana dashboards against gateway traffic

## 10. Release

- [x] Compare 100 warm streams against a direct baseline in three runs. [Analyze the missed 15 ms p95 target](BENCHMARK.md)
- [x] Check sustained FAQ traffic, local HTTPS streaming, mock failover, network isolation and resource limits
- [x] Verify local database recovery and image rollback. Document the [API](API.md) and [rehearsal](RELEASE.md)
- [x] [Measure stage latency](learning/performance.md), compare pool sizes and verify settled balances during repeated 100-stream tests
- [x] Reproduce slow receipt failover, prevent the extra call and test reservation rejection and idempotent receipt retry
- [x] [Profile connection queues, PostgreSQL locks and timer delays](learning/queueing.md) under bursts and scheduled uncached arrivals
- [x] [Bound waiting and protect tenant capacity](learning/admission.md) with deadline, disconnect, revocation, overload and ledger tests
- [x] [Run two gateways behind Caddy](learning/scaling.md) and verify shared spending, FAQ reuse, rate limiting, failure recovery and scale-down
- [x] [Benchmark one and two gateways over HTTPS](learning/scale-load.md) in both orders with resource samples and quiet-tenant probes
- [x] Reproduce proxy 503s with a replica offline and check 600 concurrent survivor probes using least connections
- [x] [Rotate verification by recently verified organization](learning/fairness.md) and compare quiet and busy tenants under scheduled bursts in both orders
- [x] [Compare PostgreSQL pools](learning/pools.md) at equal aggregate application limits, inspect plans and verify uncharged admission timeouts
- [x] [Trace gateway, PostgreSQL, Redis, simulated provider and settlement work](learning/tracing.md) and verify Grafana and Prometheus alerts
- [x] [Audit credential changes](learning/security.md), test concurrent rotation and enforce per-actor write limits with emergency revocation available
- [x] [Exercise Redis, PostgreSQL, worker and mock provider outages](learning/resilience.md) and verify orders recovery and strict budget accounting
- [x] [Reconcile missing simulator receipts](learning/reconciliation.md) with bounded retries, overdue warnings, owner review and recovery checks
- [ ] Review dependency advisories and define credential history retention before public deployment
- [ ] Measure sustained tenant latency on a dedicated load host with cold and warm keys. Investigate remaining admission timeouts and upstream resets.
- [ ] Identify the cause of historical burst 503s if reproduced and reduce queue delays under sustained uncached traffic
- [ ] Verify off-host recovery and reconcile outstanding operations before resuming writes
- [ ] Verify hosting eligibility, region, capacity, network rules, cold starts and public HTTPS from another network
- [ ] Publish the verified hosted deployment walkthrough

## 11. Groq and Gemini integration

- [x] Build provider-specific requests, normalize streamed text and validate cumulative usage
- [x] [Run local HTTP fixtures](learning/provider-http.md) with tenant BYOK, masked input and separate circuit state
- [x] Record token counts and synthetic rate versions with separate worst-case fixture holds
- [x] Test silent timeout, interrupted streams, provider throttling and insufficient fallback funds
- [ ] Verify account-specific pricing, token ceilings and eligibility before adding a live dispatch path
- [ ] Verify authorized live streams, failover and invoice reconciliation
