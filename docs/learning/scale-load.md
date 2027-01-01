# Comparing one and two Express gateways

These historical measurements used ten connections per replica. To repeat them set `GATEWAY_DB_POOL_MAX=10` for both configurations. The [equal-budget comparison](pools.md) explains the current two-gateway default of five each.

The [client](../../backend/tests/scale-load.ts) runs in its own container. It connects to Caddy by service name with TLS server name and Host set to localhost, trusting the rehearsal CA. Both configurations pay the cost of TLS, routing, authentication, Redis limits, PostgreSQL reservations and a complete streamed answer. The simulator waits 40 ms between words. The FAQ cache is bypassed.

## Reproduce

Use the [local release setup](../RELEASE.md) with a fresh tag built from this checkout. Keep the disposable project, 40 ms mock delay and 5000 ms deadline. Stop other tests first. In PowerShell, stop on a nonzero exit.

```powershell
$env:COMPOSE_FILE='compose.yaml;compose.release.yaml;compose.profile.yaml'
docker compose up --no-build -d --scale gateway=1 --wait --wait-timeout 150
node scripts/measure-scale.mjs 1 --count-timeouts
$env:COMPOSE_FILE+=';compose.scale.yaml'
docker compose up --no-build -d --scale gateway=2 --wait --wait-timeout 150
node scripts/measure-scale.mjs 2 --count-timeouts
```

Use the same image digest throughout. Repeat in reverse order to check for host drift. Restore the base release files and one gateway before rollback. The [runner](../../scripts/measure-scale.mjs) matches stream IDs with gateway logs and uses in-container timestamps for resource samples.

## Reading the test

Each client lane starts another request after the previous stream ends. This is a closed-loop workload. Slow responses reduce offered traffic. After 80 warm-up streams, ten organizations each send 40 requests per level. Each level uses fresh keys. The client checks the provider, answer, completion marker and cache bypass. It reconciles every request ID to a processed 30,000-unit receipt in the correct organization and checks total spending and zero holds before cleanup. Default mode stops on any failed request. The commands above mount the client read-only and count explicit HTTP 503 admission timeouts with matching request IDs and retry hints. The log counts must match and only successful answers may have receipts. All other errors or incorrect balances invalidate a run.

Throughput counts completed answers per second including the final drain. Latency statistics include only completed answers. First text starts at client dispatch and ends at the first parsed nonempty text event. Full latency includes the entire response. P95 is the nearest-rank time by which 95% of requests reached the milestone. Neither measure isolates the 15 ms gateway overhead target.

## Contention and resources

The quiet run uses four organizations with a single lane each. The mixed run repeats those four lane patterns alongside six organizations with ten lanes each. Each lane requests five answers. The first four tenant P95 entries refer to the quieter group. With five observations each, P95 is the maximum. This short comparison can reveal delays but cannot establish long-term fairness.

The profile overlay samples cumulative process CPU time and resident memory at approximately 100 ms intervals. Average cores are CPU microseconds divided by elapsed microseconds between the first and last in-window samples. RSS is the highest sampled resident memory per gateway. The database pool sampler reports the highest number of occupied connections and queued callers seen on each gateway. Short peaks can fall between samples. Each replica adds a separate connection pool and CPU allowance. Profiling itself adds work.

## Local measurements

**Two gateways helped most at 100 concurrent streams.** They delivered 97–100 answers/s with no refusals at that level. The two single-gateway runs delivered 43–59 answers/s. One rejected 39 requests. At 40 concurrent streams the direction of the throughput difference changed between pairs. These are local observations with simulated traffic and variable host load.

The [raw results](../scale-results.json) are in execution order on Docker Desktop with Engine 29.6.1. All four runs used application image `88c7797255b7` with the least-connections Caddy configuration and updated test client mounted separately. Each table row covers 400 attempted requests. Times in ms exclude refusals. Throughput counts completed streams only.

| Run | Gateways | Concurrent | HTTP 503 | Answers/s | First mean | First P95 | First P99 | Full P95 |
|---|---|---|---|---|---|---|---|---|
| 1 | 1 | 10 | 0 | 14.9 | 57.71 | 160.43 | 207.09 | 768.53 |
| 1 | 1 | 40 | 0 | 58.06 | 58.6 | 126.64 | 168.48 | 733.81 |
| 1 | 1 | 100 | 39 | 42.64 | 1343.87 | 2248.27 | 2509.22 | 2865.45 |
| 2 | 2 | 10 | 0 | 14.99 | 56.85 | 145.45 | 227.69 | 756.52 |
| 2 | 2 | 40 | 0 | 47.29 | 167.24 | 357.14 | 401.93 | 976.05 |
| 2 | 2 | 100 | 0 | 100.28 | 277.93 | 430.33 | 476.43 | 1037.67 |
| 3 | 2 | 10 | 0 | 15.07 | 54.52 | 106.84 | 325.05 | 716.51 |
| 3 | 2 | 40 | 0 | 42.95 | 230.39 | 489.82 | 570.39 | 1129.3 |
| 3 | 2 | 100 | 0 | 97.02 | 311.31 | 486.44 | 538.69 | 1127.55 |
| 4 | 1 | 10 | 0 | 14.57 | 67.56 | 175.18 | 237.35 | 791 |
| 4 | 1 | 40 | 0 | 34.75 | 490.46 | 1237.8 | 1300.34 | 1875.4 |
| 4 | 1 | 100 | 0 | 59.31 | 841.02 | 1651.48 | 1924.56 | 2263.1 |

### Cost at 100 concurrent streams

| Run | Average cores across gateways | Peak RSS per gateway (MiB) | Peak occupied connections per pool | Peak callers waiting per pool |
|---|---|---|---|---|
| 1 | 1.09 | 143 | 10 | 38 |
| 2 | 2.01 | 135 / 136 | 10 / 10 | 26 / 24 |
| 3 | 2.09 | 140 / 138 | 10 / 10 | 29 / 29 |
| 4 | 1.12 | 139 | 10 | 26 |

Every pool reached ten occupied connections. Running two gateways used roughly twice the gateway CPU and memory. Peaks may occur at different times. Compare equal total connection budgets before attributing gains to any particular resource.

### Tenant impact and correctness

The four runs attempted 6,480 requests including 320 warm-ups. All 6,441 completed answers matched one processed receipt each. All 39 admission timeouts had zero charges. No funds remained held. In the first 100-stream test, one tenant lost 13 of 40 requests while four tenants lost none. During both two-gateway tests, the slowest first text across the four quiet tenants rose from 45 to 583 ms and 58 to 618 ms when busy neighbors joined. A longer fixed-rate test is needed to assess fairness.

### Failures during diagnosis

The [original round-robin results](https://github.com/rehanshaik108834-collab/Token-Plus/blob/890b7a6/docs/scale-results.json) used the same application image. After a [CI outage failure](https://github.com/rehanshaik108834-collab/Token-Plus/actions/runs/53102697974), the [survivor test](scaling.md) reproduced proxy selection errors and prompted a switch to least connections. Four subsequent single-gateway trials stopped at the first failing batch. These are separate from the four complete runs. The client rejects incomplete batches, so no successful latency percentiles were computed for those failures.

| Workload | Failed requests | Observation |
|---|---|---|
| 100 streams | 159/400 and 109/400 | Gateway admission timed out. The last trial occurred after the proxy changes. The two-second wait limit stayed in place. |
| Mixed tenants | 2/320 | HTTP 502 with upstream TCP resets. Caddy now retires idle connections after two seconds. The precise cause of the resets is unconfirmed. |
| Mixed tenants | 117/320 | HTTP 503 coincided with the only upstream missing a readiness deadline. Caddy now requires two consecutive failures before ejection. |

The changes leave POST retries disabled. One more missed check delays genuine outage detection by roughly two seconds. Short successful repeats cannot rule out future overload. The historical burst failures still need their own traces.
