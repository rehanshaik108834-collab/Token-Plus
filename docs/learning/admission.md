# Handling overload without spending a tenant's budget

A busy support bot can send more requests than PostgreSQL and the providers can serve immediately. Waiting inside the database pool gives the gateway little control over who goes next. Token Plus now limits how much work it accepts at two points on the chat and meal draft routes.

## Walk through a request

1. **Protect key verification.** After JSON parsing, the request gets a deadline. At most six requests per gateway can verify keys at once. Another 120 can wait. [Verification rotates](fairness.md) among recently verified organizations and one shared line for unknown keys, preserving arrival order within each line. The gateway still verifies every credential in PostgreSQL.
2. **Share capacity between verified organizations.** There are 64 active request slots and 64 waiting places per gateway. One organization can use at most 32 active slots and 16 waiting places, across its projects. The scheduler keeps arrival order within each organization. On release it gives one waiting request a turn, moves that organization to the back and skips organizations already at their limit. New tenants can use capacity that a capped organization cannot claim.
3. **Recheck after waiting.** If a verified request had to wait for a request slot, the gateway verifies its key again. A revoked key fails before reaching Redis or the provider. The request slot remains occupied during revalidation. Both stages share a single two-second admission window, shortened by any smaller route deadline. The gateway checks expiry again before handing off. A database query already in progress can finish after the window.
4. **Reserve only after admission.** Existing Redis project limits, privacy checks and atomic PostgreSQL spending reservations remain in force. Time spent waiting counts against the dispatch deadline. Admission refusals never run these operations. They return a request ID and a one-second retry hint.
5. **Clean up.** Closing a waiting connection removes its timer and queue entry. Closing an admitted response releases its slot once. A key verification already executing keeps its slot until the lookup finishes. Shared FAQ producers retain their own Redis leases and can outlive an individual reader.

The [pool budget](pools.md) allows six simultaneous key checks on a single gateway or three each on the default pair. This leaves some room for other work without guaranteeing dedicated connections. Health and management routes bypass these queues but still share dependencies. These are provisional limits on HTTP work in one process. Redis quotas and PostgreSQL budgets still apply across replicas. This design does not bound all incoming sockets or guarantee fairness before authentication.

## What the client sees

| HTTP | Error | Meaning |
|---|---|---|
| 429 | tenant_queue_full | This organization has filled its waiting places. |
| 503 | gateway_busy | The shared verification or request queue has filled. |
| 503 | admission_timeout | The admission window expired before dispatch. |

For these three errors, wait at least the Retry-After interval, add randomized delay and keep retries bounded. Never interpret a generic provider timeout or an interrupted stream as proof that no charge occurred. The dedicated Prometheus counter starts with `tp_admission_rejections` and uses the rejection reason as a label. Refusals appear in structured logs. They skip database history writes so rejecting work does not enqueue more SQL.

## How we verified it

- [Unit tests](../../backend/tests/admission.test.ts) pin all six verification slots. Of 160 submissions, 120 wait and 34 are rejected immediately. The tests also cover rotation, cancellation, overdue timers and double release.
- The [integration test](../../backend/tests/admission.integration.ts) uses small deterministic limits, two real PostgreSQL tenants sharing a project UUID, Redis and a controlled HTTP provider. While A holds a stream, A's meal draft queues, a further A request gets 429 and B completes. Revoking the queued key causes a 401. A separate check fills the verification queue, disconnects a waiter, forces expiry and verifies recovery. The test checks Redis counters, balances, attempt counts and Prometheus labels.
- With default limits, 200 simultaneous client submissions across ten projects produced **128 complete responses and 72 gateway_busy refusals**. Ten follow-up requests succeeded. Slots can turn over while a burst arrives. The script matched every provider attempt to a successful request ID, verified 138 charges and found zero held units.

## Latency cost

The [raw measurements](../admission-results.ndjson) retain client and gateway timings, memory, receipts and settlement. Each row below represents three matched comparisons with 100 direct and 100 gateway calls per pair. Values are gateway p95 minus direct p95 in milliseconds. All 1,800 measured streams completed. Including warm-ups and extra cases these three suites settled 1,260 charges. The surge test is separate.

| Arrival pattern | Pair 1 | Pair 2 | Pair 3 |
|---|---:|---:|---:|
| 100 simultaneous, first run | 1035.28 | 957.69 | 945.60 |
| 40 scheduled per second | 127.20 | 37.74 | 33.13 |
| 100 simultaneous, repeat | 1072.16 | 925.84 | 882.95 |

In the repeat, total admission p95 was 1047, 934 and 862 ms. Waiting for a reservation database connection took 135, 39 and 32 ms at p95. These are separate distributions. They cannot be added or subtracted to calculate the time spent by one request. This pass bounds waiting and makes overload explicit. It does not establish a speedup. All nine pairs exceeded the 15 ms target. These deliberate admission errors cannot explain historical 503s from before this change.

## Repeat on the disposable release stack

Follow the [release rehearsal](../RELEASE.md) with a fresh image, then run the normal comparison and these separate checks in PowerShell.

```powershell
docker compose run --rm --no-deps -e TP_BENCH=local -e TP_BACK_TO_BACK=1 gateway node --import tsx backend/tests/benchmark.ts
docker compose run --rm --no-deps -e TP_BENCH=local -e TP_BACK_TO_BACK=1 -e TP_STEADY_RPS=40 gateway node --import tsx backend/tests/benchmark.ts
docker compose run --rm --no-deps -e TP_BENCH=local -e TP_SURGE=1 gateway node --import tsx backend/tests/benchmark.ts
docker compose run --rm --no-deps gateway node --import tsx --test backend/tests/admission.integration.ts
```

The surge check requires both successful and refused requests. Exact counts vary with scheduling. Unexpected errors, missing receipts, unmatched attempts and uncleared holds fail the run. Tune limits against sustained uncached arrivals and per-tenant latency on a dedicated host before public rollout.
