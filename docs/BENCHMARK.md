# Time to first text

See the [pool comparison](learning/pools.md) for equal connection budgets, admission timeouts, database lock observations and query plans.

See the [tenant fairness measurements](learning/fairness.md) for scheduled bursts, queue wait and first text by traffic group.

See the [one versus two gateway comparison](learning/scale-load.md) for HTTPS throughput, first text, completion times and resource costs under concurrency. That experiment measures end-to-end latency separately from the direct-provider comparison below.

See the [follow-up performance and reliability tests](learning/performance.md) for per-stage measurements and receipt verification. The results below preserve the original rehearsal.

**The 15 ms target was missed in all three pairs.** These observations describe local simulated traffic. They do not establish sustainable production capacity. The gateway delivered correct answers during the paced test, but failed requests in a separate burst test remain a release risk.

## Final network retest

The final segmented network passed a fresh paced comparison with **719.18, 307.02 and 742.40 ms** added p95. All 600 measured requests succeeded. Gateway peak memory since the rollback drill was 117.61 MiB. Two additional repeats without the fixed pause also passed all 1,200 measured calls with deltas of 2152.02, 1939.47, 1212.29 ms and 1733.07, 1635.58, 1114.67 ms. These diagnostics overlapped other local regression work. They did not reproduce the 503s. The client still waits for the previous streams and their trace records.

See the [raw observations](benchmark-results.json) for each warm-up, batch duration, throughput, trace timing and memory sample in the four successful comparisons. A null peak means it was not sampled separately. The first comparison below used the original network.

## Method

The [Node client](../backend/tests/benchmark.ts) ran in a separate container on Docker Desktop, Linux amd64, Intel Core i7-13620H, 16 logical CPUs visible, 7.61 GiB Docker memory, Node 22.23.5. The gateway had a 2 CPU quota and 384 MiB memory limit. Mock A used a 40 ms delay. This rc10c measurement preceded subdivision of the Docker network. Neither path used Caddy or public TLS.

The client sent the same UTF-8 JSON body to Mock A directly and to the gateway.

```json
{"model":"support","stream":true,"messages":[{"role":"user","content":"What is your return policy?"}]}
```

Each batch launched 100 concurrent calls. The gateway used 10 synthetic projects with 10 callers each. Key verification, Redis limits, privacy checks and PostgreSQL reservations remained active. No-store bypassed FAQ caching and sharing. Each stream had to contain the expected answer from Mock A and finish with [DONE]. The clock started before fetch and stopped on the first nonblank text field. Batch duration includes draining the response. There was a 1.5 s pause before each batch, outside its duration. This is a burst test with recovery time.

Both paths warmed up with 100 requests each, zero errors, direct p95 779.24 ms and gateway p95 2291.59 ms. Order then alternated. Each p95 is the 95th sorted sample of 100. The difference compares percentiles, so it cannot be interpreted as the time spent by an individual request inside Express.

| Pair | Direct p95 ms | Gateway p95 ms | Added ms | Seconds direct / gateway | Completed per second direct / gateway | Errors / calls |
|---|---:|---:|---:|---|---|---|
| 1 | 78.10 | 560.21 | 482.11 | 0.697 / 1.138 | 143.48 / 87.85 | 0 / 200 |
| 2 | 853.92 | 2555.08 | 1701.16 | 1.626 / 2.700 | 61.49 / 37.04 | 0 / 200 |
| 3 | 469.25 | 2393.45 | 1924.20 | 1.462 / 2.918 | 68.39 / 34.27 | 0 / 200 |

Gateway cgroup peak was 114.54 MiB over the container lifetime. Client RSS sampled after measured batches was 100–107 MiB. Ten slow readers with 80 ms pauses per chunk recorded 182.26 ms p95 in 0.999 s. After priming, ten cache hits recorded 100.06 ms p95 in 0.105 s. Both groups had zero errors. Hosted cold starts remain unmeasured.

## What the traces tell us

All 100 gateway traces were collected per measured pair. The p95 timestamps in ms since gateway arrival were cumulative.

| Pair | Key verified | Reservation made | First upstream output |
|---|---:|---:|---:|
| 1 | 150 | 371 | 466 |
| 2 | 212 | 768 | 2405 |
| 3 | 647 | 1434 | 1886 |

Delays appear both before reservation and while waiting for upstream output. Direct p95 also varied substantially. These milestones cannot distinguish pool wait, row lock wait, CPU scheduling and network delay. Measure those separately under a fixed CPU allocation before resizing the pool or changing transaction boundaries.

## Debugging record

- Sharing a single CPU quota with the client produced 11 failures in 100 gateway warm-up requests. Separating the client produced three complete pairs with added p95 of 2164.74, 2403.29 and 1516.91 ms. Early trace reads missed asynchronous writes.
- We combined BEGIN and the fixed role selection into one PostgreSQL round trip, kept parameter binding for tenant values, raised the gateway quota to two CPUs and waited for traces. A back-to-back burst then produced 41 HTTP 503 responses in 100 calls. The exact failing dependency was not captured. The client now prints the first error response for this synthetic workload.
- The table reports the repeated, paced test. Changes in pacing, machine load and CPU quota prevent attributing any improvement to one optimization. Reproduce sustained uncached bursts with dependency timings before claiming this failure resolved. Keep the spending and access controls enabled.

## Sustained traffic

With the segmented networks, [k6](../infra/release/load.js) ran five virtual users for 60 seconds with a 1.2 s pause per iteration. Five demos and 245 FAQ streams passed all 250 checks. There were zero HTTP failures, throughput was 4.12 requests/s and p95 HTTP duration was 69.8 ms. The workload allowed normal caching. It measures whole responses on the internal gateway, independently of the direct comparison.
