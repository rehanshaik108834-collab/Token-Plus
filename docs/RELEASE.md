# Phase 10 release rehearsal

**Local and simulated only.** Run against a new disposable Compose project. Use Linux containers on amd64, Compose with `!reset` support, Node 22, pnpm 11.2.2 and a clean checkout. Allow the Docker engine enough memory for all containers. Do not connect customer databases, live credentials or the local Keycloak realm.

## Prepare and verify

Use PowerShell from the repo root. Reserve a private /24 that does not overlap your host or VPN. The overlay splits it into six /27 networks. Change `TP_SUBNET_PREFIX` if necessary. Keep the loopback bindings and localhost hostname. For a fresh checkout, build the previous image from a detached Git worktree at d23af1b. Skip that build if you already retained the verified rollback tag.

```powershell
git worktree add --detach ../tp-previous d23af1b
docker build -t token-plus:rollback-d23af1b ../tp-previous
$env:COMPOSE_PROJECT_NAME='tp-drill10'
$env:COMPOSE_FILE='compose.yaml;compose.release.yaml'
$env:TP_IMAGE='token-plus:rc11-local'
$env:TP_SUBNET_PREFIX='10.231.74'
$env:MOCK_DELAY='40'
$env:DEADLINE_MS='5000'
docker compose build gateway
docker compose up -d --wait --wait-timeout 120
docker compose ps -a
node scripts/check-isolation.mjs
node scripts/check-edge.mjs
```

Stop on any nonzero exit. The migration container must exit successfully before serving traffic. Caddy may take a few seconds to issue a local certificate. The HTTPS test trusts its local CA for that process only. It checks readiness, private paths, missing credentials, incremental text and backup routing. To present the UI, use the [local browser demo](learning/activity.md) or a dedicated browser profile that trusts the rehearsal CA. See the [API guide](API.md).

Only Caddy publishes ports. It can reach the gateway on ingress. The gateway and worker use the tools network for orders. Orders has a separate path to PostgreSQL. The simulators share only the providers network with the gateway and the billing worker. Internal networks limit reachability, while database roles and tool authorization still enforce access. The local stack uses test credentials and proxy-wide demo creation limits. Keep it private.

## Optional two-gateway exercise

Run the [horizontal scaling walkthrough](learning/scaling.md) to check HTTPS traffic distribution, shared budgets and limits, outage detection and rejoining. Return to one gateway before benchmarking, profiling or rolling back. The scale overlay uses two fixed upstream names.

## Measure separately

For the [one and two gateway benchmark](learning/scale-load.md), use the profile overlay and the dedicated client described there. Restore the base single-gateway release for the tests below.

Run with no builds or other load tests in progress. The Node client creates temporary synthetic organizations, bypasses the FAQ cache and verifies every stream. k6 checks sustained demo traffic with ordinary FAQ caching. Its HTTP duration measures the full response. See [measurements](BENCHMARK.md).

```powershell
docker compose run --rm --no-deps -e TP_BENCH=local gateway node --import tsx backend/tests/benchmark.ts
docker compose exec -T gateway cat /sys/fs/cgroup/memory.peak
$path=(Resolve-Path infra/release).Path
docker run --rm --network tp-drill10_ingress --mount "type=bind,source=$path,target=/checks,readonly" grafana/k6:0.57.0 run --quiet /checks/load.js
```

To repeat without the 1.5 s inter-batch delay, add `-e TP_BACK_TO_BACK=1` before `gateway` in the Node benchmark command. The client still drains each batch and waits for its traces.

The updated benchmark checks the recorded charge on every 100-stream gateway batch, then waits for ten settled budgets. See the [performance walkthrough](learning/performance.md) for expected totals and diagnostics. Use a new tag for each candidate.

For separate 40 requests/s runs and optional local diagnostics, follow the [queueing experiment](learning/queueing.md).

Run the [overload test](learning/admission.md) separately to check rejection reasons, recovery and charge matching under a 200-request surge.

## Rehearse recovery

Run `node scripts/check-recovery.mjs` **only in tp-drill10**. It stops the database, restarts it, checks a pending hold and verifies that the same worker process settles the recorded usage once. The worker waits 0.5, 1, 2 and then 4 seconds between failed attempts. It rechecks the database for unprocessed work after each failure. Investigate repeated settlement_retry events even when the process looks healthy.

The drill encrypts a synthetic pg_dump archive with a temporary key, rejects modified ciphertext and restores into a new database on the same cluster. It checks spending and row security, then removes the test copy. This is a bounded in-memory test using existing roles. It leaves no durable backup. The drill switches the gateway and worker to the previous tag without rerunning migrations, probes HTTPS and restores the candidate in a finally block. The schema did not change in this release. Do not roll an older binary onto an incompatible schema.

After testing, run `docker compose stop` in this same shell to stop the rehearsal while preserving its volumes. Use a fresh shell for the normal development stack.

## Before public release

- Verify account eligibility, free capacity, expiry, region, storage, transfer, DNS, certificates, cold starts and streaming from a second network. Record the image digest, host architecture and previous release. Rehearse migrations against a disposable copy and verify GitHub Actions.
- Replace local provisioning, isolate the invited identity deployment and configure trusted proxy handling with per-visitor abuse limits. Verify only required public ports, private metrics and restricted administration on the actual host.
- Store encrypted backups off-host with separate protected keys, retain the vault key and role provisioning, test restoring to a fresh host and record recovery time and possible data loss. After data loss keep the worker, refunds and paid dispatch stopped until attempts and operation IDs reconcile with external records. Never release unknown holds based on elapsed time.
- Run the [demo script](learning/activity.md) over public HTTPS. Verify failover, stream timing, tenant separation and spending in the hosted environment. Keep real AI calls disabled until separately authorized.
