# When a busy organization delays its neighbors

This experiment predates the [shared connection budget](pools.md). To reproduce the two-gateway figures, explicitly set `GATEWAY_DB_POOL_MAX=10` per replica. Current defaults give each replica five connections and three verification slots.

A customer asks a support question just after six companies send bursts of requests. Even if the support team has its whole budget available, its request still has to get a turn to verify its key. The old scheduler put every key in one line until PostgreSQL identified the organization. The existing tenant rotation started after that wait.

## What changed

A [gateway](../../backend/src/access/routes.ts) remembers the organization of a key that successfully passed authentication and route scope checks. The local [scheduling map](../../backend/src/access/admission.ts) holds up to 4,096 digests of normalized authorization headers. Hints expire 60 seconds after the last successful check. The oldest verified entry is evicted at capacity. Expired entries are ignored and removed on lookup or evicted as new entries arrive.

When all six verification slots are busy, the queue rotates among known organizations and one shared line for unknown keys. Requests within a line stay in arrival order. Multiple recognized keys from the same organization share one turn. The gateway never uses the organization claimed in an unverified key to choose a line. A miss, expiry or process restart simply returns that key to the shared line.

Every request still authenticates in PostgreSQL, including a second verification after waiting for a downstream request slot. A rejected credential clears its hint. Rotation does not preempt work, reserve database connections or guarantee space when the shared 120-place waiting queue fills. Redis quotas, budget reservations, the two-second admission window and the ten-connection application pool are unchanged.

## How to reproduce

Use the [local HTTPS benchmark setup](scale-load.md) with the 40 ms simulator. Use a disposable database and the same current checkout for the runner, proxy and mounted client throughout. Build the old gateway from [a20ebad](https://github.com/rehanshaik108834-collab/Token-Plus/tree/a20ebad) in a separate worktree and the candidate from [9c962e3](https://github.com/rehanshaik108834-collab/Token-Plus/tree/9c962e3). Set `TP_IMAGE` to the selected local tag before each run. Run original, updated, updated, original. Stop on any nonzero exit.

```powershell
$env:COMPOSE_FILE='compose.yaml;compose.release.yaml;compose.profile.yaml'
docker compose up --no-build -d --scale gateway=1 --wait --wait-timeout 150
node scripts/measure-scale.mjs 1 --fairness
```

For the additional two-replica exercise use the candidate, append `;compose.scale.yaml`, set the scale to two and pass `2 --fairness`. Return to one replica before any release rollback.

The [client](../../backend/tests/scale-load.ts) first measures four quiet organizations alone, then repeats a mixed workload twice with fresh organizations. Each batch primes each key once. At six two-second intervals, six busy organizations each launch eight requests. Four quiet organizations each send one request scheduled 20 ms later. The next burst is scheduled independently of previous completions. Client timer lag can exceed that 20 ms offset. A warm-up reaches one replica, so the second replica can still see a cold key.

## Local results

Each row covers 24 quiet and 288 busy requests. All values below are per-batch P95 in milliseconds. Key wait comes from stored events between admission start and key lookup. First text is measured by the HTTPS client. Lag measures late request launches. The [raw data](../fairness-results.json) also include quiet-only controls, per-tenant timeouts and process samples.

| Batch | Gateway | Quiet key wait | Quiet first text | Busy first text | Launch lag |
|---|---|---|---|---|---|
| 1.1 | Original | 734 | 1563.76 | 1181.22 | 54 |
| 1.2 | Original | 531 | 1152.73 | 710.06 | 32 |
| 2.1 | Updated | 201 | 940.88 | 1194.33 | 53 |
| 2.2 | Updated | 242 | 1114.74 | 1025.65 | 54 |
| 3.1 | Updated | 124 | 645.89 | 963.34 | 49 |
| 3.2 | Updated | 166 | 885.18 | 739.33 | 27 |
| 4.1 | Original | 703 | 1516.08 | 960.6 | 70 |
| 4.2 | Original | 414 | 1230.46 | 544.04 | 26 |
| 5.1 | Updated pair | 38 | 436.68 | 597.52 | 53 |
| 5.2 | Updated pair | 49 | 347.25 | 455.37 | 46 |

With one gateway the quiet-only key wait was 1 ms at P95 in every run. Under competing traffic it ranged from 414 to 734 ms originally and from 124 to 242 ms after rotation. Quiet first text improved in all four matched comparisons. Busy first text was slower in all four. Rotation changes who waits. It does not add capacity. The two-replica rows use twice the aggregate connection budget and are separate observations.

Across five runs, 3,240 measured requests and 120 warm-ups completed. Each had one matching processed 30,000-unit receipt. No timeouts or outstanding holds remained. The [unit tests](../../backend/tests/admission.test.ts) exercise grouping, expiry and eviction. The [integration test](../../backend/tests/admission.integration.ts) checks queue membership, cancellation, revocation, counters and balances against PostgreSQL and Redis.

These are short single-host mock workloads. They do not establish a latency guarantee. A longer run with cold keys, equal total database connections across replica counts and sustained overload is still needed.
