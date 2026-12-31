# When a slow database looks like a slow provider

A customer asks about returns. Mock A sends a valid answer and a receipt. If the gateway waits for the receipt update before reading the answer, a locked PostgreSQL row can consume the primary timeout. The gateway then buys a second answer from Mock B.

## Test the failure first

The [routing test](../../backend/tests/routing.integration.ts) holds a real row lock on the primary attempt after reservation. It lets A answer while holding the lock until the client sees text. The previous implementation returned B after about two seconds. With the change, the test reads A, releases the lock and checks the full stream, backup call count and final balance. A genuine upstream timeout can still switch providers before the first output.

## Separate authorization from recording usage

1. **Reserve first.** Before sending anything upstream, PostgreSQL must reserve the maximum possible charge. On a locked budget, the [budget test](../../backend/tests/budget.integration.ts) forces a 250 ms lock timeout. The gateway returns 503 with `reservation_unavailable`. Neither provider runs and no hold leaks. A fresh request after unlocking settles once.
2. **Overlap independent work.** On response headers the gateway starts storing usage and reading the stream. A slow local write no longer hides a responsive provider. The dispatch function waits for the write attempt before returning from a started stream. A client can see the end marker before the worker settles. The ledger remains authoritative.
3. **Retry only the same write.** After a recognized transient error the gateway waits 50 ms and tries once more with the same tenant, project, attempt ID and validated amount. PostgreSQL updates only an unknown amount. Replaying a receipt after a lost commit acknowledgement cannot overwrite an existing value. This code never retries a provider call. A missing receipt or two failed writes leave the maximum reserved for reconciliation.
4. **Verify the ledger separately.** The test locks an attempt until the first transaction rolls back, releases it for the retry and replays the receipt. The project spends exactly the expected amount. The load client checks one matching Mock A receipt per 100-stream gateway request and polls all ten balances after the run. Each project has 40 uncached calls, one slow reader, one cache fill and one cache hit. That means 42 charges of 30,000 units, or 1,260,000 units spent, and zero held.

## Measure before resizing a pool

A database pool lends out a fixed number of connections. Waiting in line happens before PostgreSQL starts the transaction. A SQL lock wait happens inside the transaction. The gateway records the time it acquires a connection for key verification and reservation. The benchmark subtracts timestamps **within each request** before computing stage p95. Transaction times include queries, locks, network and scheduling. They cannot isolate lock duration on their own.

For server errors on authenticated project requests, structured logs include the outcome, last stage and pool queue length at response close. Management logs keep their original field list. The queue length is a snapshot. A zero value does not exclude earlier contention. Inspect `receipt_retry`, `usage_pending` and `history_write_failed` alongside request IDs. The new stage labels contain no prompts, keys or receipt amounts.

## Local measurements

Use the [rehearsal commands](../RELEASE.md) with a fresh candidate tag. Hardware, request body and gateway limits follow the [original method](../BENCHMARK.md). Each row has three pairs of 100 direct and 100 gateway streams, after warm-up. Values are gateway p95 minus direct p95 in milliseconds. All rows except the last omit the optional 1.5 s pause. Each batch still drains its responses and waits for traces.

| Change | Pair 1 | Pair 2 | Pair 3 |
|---|---:|---:|---:|
| Original ed4c6cb | 1653.91 | 1839.68 | 1557.23 |
| Stage timing added | 2127.70 | 1493.45 | 875.53 |
| Concurrent receipt recording, 10 connections | 1196.76 | 580.74 | 1875.95 |
| Same code, 20 connections | 1850.95 | 732.50 | 1400.99 |
| Final, 10 connections and bounded receipt retry | 2007.38 | 1619.35 | 504.65 |
| Final with pauses | 524.07 | 778.59 | 1133.57 |

The 20-connection experiment did not consistently reduce waits and increased the median of the three deltas. We retained ten connections. The final unpaced median of 1619.35 ms was close to the original 1653.91 ms. Local variability is too high to claim a sustained throughput improvement. **Every pair missed 15 ms.** The controlled lock test establishes the reliability improvement.

In the final unpaced measured batches, p95 reservation queue times were 1248, 1132 and 289 ms. Reservation transaction p95 was 231, 266 and 63 ms. Redis limit checks were 31, 20 and 16 ms. Waiting for an available connection remains a larger delay than the limit check. Increasing timeouts would conceal some overload without reducing work.

An intermediate run completed its streams but logged pending usage. Earlier rows therefore describe delivery only. Both final suites passed all 1,200 measured streams combined and settled 840 simulated charges including warm-up, slow clients and cache fills. A separate 60-second k6 test with five users and normal FAQ caching passed 250 requests at 4.13 requests/s and 70.14 ms full-response p95. Local HTTPS and isolation checks also passed.

See [machine-readable measurements](../performance-results.ndjson) for throughput, memory, errors, per-stage timings and durations. Each series starts with its environment and gateway cgroup peak in bytes. The two final series share a gateway lifetime. Raw results contain synthetic traffic only.

## What remains uncertain

The original 41 HTTP 503s were not reproduced in these measured pairs. We can now distinguish several causes and reproduce the locked-budget response deliberately. The old run lacked these diagnostics. Do not attribute those errors to a specific cause. A useful next experiment is to correlate queue depth, PostgreSQL lock samples and Node event-loop lag on a dedicated host under steady uncached arrivals. Public hosting and paid traffic remain deferred.
