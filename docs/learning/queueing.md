# Why arrival timing matters

With a 10-connection pool, 100 simultaneous callers can queue behind each other even when every SQL query is fast. Sending the same 100 requests at 25 ms intervals gives the pool time to reuse connections. These two tests answer different questions.

## What we measured

The [local harness](../../backend/tests/benchmark.ts) compares first non-empty text from Mock A with first text through the gateway. Every pair sends 100 calls per path. Each series starts with one warm-up pair and then alternates the order of three measured pairs. No additional delay separates batches. The client drains streams and reads traces before proceeding. See the [baseline methodology](../BENCHMARK.md) for hardware, payload and controls.

Each cell below is the gateway p95 minus the direct p95, in milliseconds. The [raw results](../profile-results.ndjson) start each series with its ID, client environment, gateway memory peak in bytes, deltas and settlement check. Subsequent lines hold the batch details. The peak is cumulative for the lifetime of a gateway container.

| Series | Configuration | Arrival pattern | Pair 1 | Pair 2 | Pair 3 |
|---|---|---|---:|---:|---:|
| base12 | Original query | Burst | 637.48 | 539.97 | 360.48 |
| opt12 | Combined tenant setup | Burst | 783.50 | 550.21 | 661.84 |
| new12 | Combined setup with stricter input validation | Burst | 1012.89 | 597.58 | 739.17 |
| again12 | Original query restored | Burst | 576.37 | 992.80 | 928.68 |
| steadyA12 | Original query | 40/s | 22.24 | 14.93 | 19.32 |
| prepared12 | Prepared key lookup | Burst | 733.45 | 368.89 | 523.25 |
| prepsteady12 | Prepared key lookup | 40/s | 16.51 | 14.75 | 17.95 |
| off12 | Prepared lookup, profiling off | Burst | 1102.02 | 423.98 | 640.20 |

All 4,800 measured streams completed. The gateway handled half of them. Including warm-ups, slow readers and cache fills, the eight suites settled 3,360 synthetic charges with no remaining holds. These are local short tests on a shared machine. A 40/s series consists of separate batches of 100 scheduled arrivals each, not a long-running capacity test. The load generator measures launch delay and scheduled-to-first-text p95 separately. In the measured gateway batches at 40/s, launch delay p95 stayed below 1 ms.

## How to read the evidence

- **Pool queue.** In the 15 measured profiled bursts the queue peaked at 86–90 callers. In the six measured 40/s gateway batches the sampled peak was zero. The final profiled burst had reservation connection waits of 450, 210 and 312 ms at p95. At 40/s those figures were 1, 0 and 0 ms.
- **Database locks.** Ten of 560 database probes during the measured profiled bursts saw a lock wait. No probe saw more than one lock waiter. Brief waits can fall between probes. An idle transaction can be waiting on the application for its next command. These samples do not measure exact time spent blocked.
- **Event loop.** The largest timer overrun in the measured prepared bursts was 31 ms, compared with 3 ms at 40/s. A delay can reflect CPU scheduling or other work. Profiling adds overhead and the database sample can arrive later than its associated timer tick. Check peakProbeMs before interpreting a correlation.
- **Decision.** Combining transaction setup and the tenant setting in a single command produced mixed results in reverse-order repeats. We kept the parameterized tenant setting. Invalid tenant IDs now fail before acquiring a connection. The key query uses a named prepared statement per PostgreSQL connection. This allows parsing work to be reused and still reads current revocation, expiration and project settings on every lookup. An integration test alternates tenants with the same project ID on a single connection and rechecks a revoked key. The measurements do not establish a repeatable overall speedup.
- **Remaining risk.** Every burst missed the 15 ms target. The historical 41 HTTP 503s remain unexplained. Reproduce sustained overload on a dedicated host before choosing queue limits or claiming capacity.

## Reproduce on the disposable stack

Use the [release rehearsal](../RELEASE.md) variables and a fresh image. Run in a PowerShell session with no other load tests. The profiling overlay adds a local sampler and a single observation connection. It exposes no route. At 25 ms intervals it measures timer overruns, samples active pool use and counts lock waiters and idle transactions on the profiled gateway. It skips quiet ticks and avoids overlapping queries. The sampler never selects SQL text.

```powershell
$env:COMPOSE_FILE='compose.yaml;compose.release.yaml;compose.profile.yaml'
docker compose up -d --wait --wait-timeout 120
foreach ($rate in '', '40') {
  $rows = docker compose run --rm --no-deps -e TP_BENCH=local -e TP_BACK_TO_BACK=1 -e "TP_STEADY_RPS=$rate" gateway node --import tsx backend/tests/benchmark.ts
  if ($LASTEXITCODE) { $rows; throw 'Benchmark failed' }
  $rows
  $rows | node scripts/profile-batches.mjs
  if ($LASTEXITCODE) { throw 'Missing diagnostics' }
}
$env:COMPOSE_FILE='compose.yaml;compose.release.yaml'
docker compose up -d --no-deps --wait gateway
```

Summarize before recreating the gateway because the script matches container logs to each batch's start time and duration. One gateway per test stack keeps the database counts unambiguous. Use the normal release configuration for the final comparison.
