# Sharing the PostgreSQL connection budget

The [gateway](../../backend/src/server.ts) now defaults to ten application connections on a single process. The [two-replica release](../../compose.scale.yaml) uses five each. This keeps the combined gateway allowance at ten when scaling out. The worker, orders, test client and optional profiling observers use separate connections. Leave capacity for them, administration, deployments and other clients when choosing a database limit.

Set `GATEWAY_DB_POOL_MAX` per process to override the Compose defaults. The server accepts decimal integers from 5 to 20. Key verification uses at most 60% of that limit, rounded down and capped at six. A pair with five connections each can therefore verify six keys concurrently in total, just like a single gateway with ten. All operations share the pool. These settings do not reserve dedicated connections for a route. On replica loss, the surviving gateway keeps its own smaller pool until the stack is reconfigured.

## Experiment

The [client](../../backend/tests/scale-load.ts) primes ten synthetic keys, then schedules five 100-request bursts 2.5 seconds apart. Every burst uses ten uncached requests per organization. The simulator waits 40 ms between words. Arrivals do not wait for the previous burst to finish. Only explicit admission timeouts with matching IDs and retry hints can count as refusals. Other failures invalidate the trial. The [runner](../../scripts/measure-scale.mjs) reconciles the request logs, and the client checks exact receipt IDs, amounts, processed status and balances.

Rows A–H compare configurations in forward and reverse order. I–L evaluate a discarded queue that serialized reservations per project inside each gateway before pool checkout. M checks the final two-gateway default after rebuilding. The [raw measurements](../pool-results.json) include application image digests, CPU, memory, pool usage and transaction timings. The same host ran Docker, the load generator and PostgreSQL. Timer lag was substantial. These short tests are sensitive to host load.

Each row covers 500 measured requests. Time columns are P95 milliseconds. First text and stage timings include successful answers only. Key queue is time before verification begins. Key pool and hold pool measure time to borrow a connection for verification and reservation. Peak locks is the highest sampled count of profiled sessions waiting on locks across the database. Both observers see the same database, so their counts cannot be added. Launch lag measures client scheduling delay.

| Trial | Gateways × pool | Timeouts | First text | Key queue | Key pool | Hold pool | Peak locks | Launch lag |
|---|---|---|---|---|---|---|---|---|
| A | 1 × 10 | 0 | 1575.34 | 839 | 82 | 91 | 5 | 160 |
| B | 2 × 5 | 0 | 1512.93 | 1111 | 95 | 98 | 9 | 196 |
| C | 2 × 10 | 6 | 2690.78 | 1259 | 255 | 253 | 9 | 275 |
| D | 1 × 20 | 40 | 4955.46 | 1587 | 87 | 80 | 6 | 298 |
| E | 1 × 20 | 63 | 3684.4 | 1625 | 104 | 104 | 8 | 328 |
| F | 2 × 10 | 0 | 1932.13 | 699 | 179 | 173 | 15 | 296 |
| G | 2 × 5 | 0 | 1607.73 | 1249 | 133 | 138 | 8 | 322 |
| H | 1 × 10 | 64 | 3377.94 | 1693 | 207 | 194 | 7 | 346 |
| I | 1 × 10 | 48 | 2983.36 | 1661 | 186 | 197 | 0 | 171 |
| J | 2 × 5 | 0 | 1408.95 | 1069 | 94 | 111 | 2 | 131 |
| K | 2 × 5 | 0 | 1661.42 | 598 | 63 | 72 | 3 | 438 |
| L | 1 × 10 | 116 | 3131.74 | 1668 | 248 | 311 | 0 | 168 |
| M | 2 × 5 | 12 | 2440.04 | 1476 | 136 | 141 | 9 | 312 |

## Decisions

- **Use five connections per replica by default.** B and G completed all requests. The rebuilt pair M rejected 12. C and F used twice the aggregate pool capacity and rejected six in total. The smaller pool keeps database demand bounded. The variability and unequal number of trials prevent a reliable speedup or timeout-reduction claim. Pool size and verification concurrency changed together.
- **Keep ten for a single gateway.** Increasing to twenty gave 103 refusals across D and E, compared with 64 across A and H. Even the successful requests spent considerable time waiting to enter verification. Borrowing a connection accounts for only part of that time.
- **Drop the extra queue.** I and L had zero sampled lock waits but rejected 164 requests combined. J and K completed all requests. Waiting before PostgreSQL shifted pressure into the application and did not reliably help. The discarded code is absent from the release. Its measurements include a separate budgetTurn field.
- **Keep the two-second admission deadline.** Across all variants 6,151 of 6,500 measured requests completed and 349 timed out before admission. All 130 warm-ups succeeded. Only successful answers had charges and all holds cleared. These checks do not resolve the historical burst errors or measure the separate 15 ms overhead target.

## Query plans

The [plan check](../../backend/tests/pool-plans.ts) executes the actual key lookup, budget reservation and receipt update as the scoped runtime role in a rollback-only transaction. It verifies the hold and receipt, then checks that the synthetic organization disappeared. The normal tiny fixture used sequential scans with execution times of 0.131, 1.535 and 0.359 ms respectively in the final run. This is a small warm example without competing client load.

A second pass discouraged sequential scans within the transaction to identify existing index paths. PostgreSQL selected the organization and digest unique index, organization and project primary keys, budget primary key and the partial awaiting_usage index. No new index was added. Recheck normal plans at representative table sizes before changing the schema. The script prints only aggregate information because full plans can contain bound values.

## Reproduce on a disposable stack

Follow the [release setup](../RELEASE.md) with a freshly built tag and no other load. Use the same tag throughout. In PowerShell, stop on any nonzero status. The commands below start with the two-gateway default. For a single gateway remove the scale overlay and set `--scale gateway=1` and the measurement argument to 1. To repeat A–H set the per-process environment value from each row before bringing up the stack. Recreate the disposable project between topologies with `docker compose down` without volume removal so the pair always has ordinals 1 and 2.

```powershell
$env:COMPOSE_FILE='compose.yaml;compose.release.yaml;compose.profile.yaml;compose.scale.yaml'
$env:GATEWAY_DB_POOL_MAX='5'
docker compose up --no-build -d --scale gateway=2 --wait --wait-timeout 150
node scripts/measure-scale.mjs 2 --pools
docker compose run --rm --no-deps -T -e TP_BENCH=tp-drill10 gateway node --import tsx backend/tests/pool-plans.ts
docker compose stop
```

Clear the per-process override when returning to normal defaults. Next, test sustained arrivals on a separate load host and compare cold and warm connections while holding the aggregate verification cap fixed.
