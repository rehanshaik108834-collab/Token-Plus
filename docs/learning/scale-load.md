# Comparing one and two Express gateways

The [client](../../backend/tests/scale-load.ts) runs in its own container. It connects to Caddy by service name with TLS server name and Host set to localhost, trusting the rehearsal CA. Both configurations pay the cost of TLS, routing, authentication, Redis limits, PostgreSQL reservations and a complete streamed answer. The simulator waits 40 ms between words. The FAQ cache is bypassed.

## Reproduce

Use the [local release setup](../RELEASE.md) with a fresh tag built from this checkout. Keep the disposable project, 40 ms mock delay and 5000 ms deadline. Stop other tests first. In PowerShell, stop on a nonzero exit.

```powershell
$env:COMPOSE_FILE='compose.yaml;compose.release.yaml;compose.profile.yaml'
docker compose up --no-build -d --scale gateway=1 --wait --wait-timeout 150
node scripts/measure-scale.mjs 1
$env:COMPOSE_FILE+=';compose.scale.yaml'
docker compose up --no-build -d --scale gateway=2 --wait --wait-timeout 150
node scripts/measure-scale.mjs 2
```

Use the same image digest throughout. Repeat in reverse order to check for host drift. Restore the base release files and one gateway before rollback. The [runner](../../scripts/measure-scale.mjs) matches stream IDs with gateway logs and uses in-container timestamps for resource samples.

## Reading the test

Each client lane starts another request after the previous stream ends. This is a closed-loop workload. Slow responses reduce offered traffic. After 80 warm-up streams, ten organizations each send 40 requests per level. Each level uses fresh keys. The client checks the provider, answer, completion marker and cache bypass. It reconciles every request ID to a processed 30,000-unit receipt in the correct organization and checks total spending and zero holds before cleanup. A failed stream or charge invalidates the run.

Throughput counts completed answers per second including the final drain. First text starts at client dispatch and ends at the first parsed nonempty text event. Full latency includes the entire response. P95 is the nearest-rank time by which 95% of requests reached the milestone. Neither measure isolates the 15 ms gateway overhead target.

## Contention and resources

The quiet run uses four organizations with a single lane each. The mixed run repeats those four lane patterns alongside six organizations with ten lanes each. Each lane requests five answers. The first four tenant P95 entries refer to the quieter group. With five observations each, P95 is the maximum. This short comparison can reveal delays but cannot establish long-term fairness.

The profile overlay samples cumulative process CPU time and resident memory at approximately 100 ms intervals. Average cores are CPU microseconds divided by elapsed microseconds between the first and last in-window samples. RSS is the highest sampled resident memory per gateway. The database pool sampler reports the highest number of occupied connections and queued callers seen on each gateway. Short peaks can fall between samples. Each replica adds a separate connection pool and CPU allowance. Profiling itself adds work.

## Local measurements

**A second gateway helped most at 100 concurrent streams.** At 10 and 40 streams the two configurations were much closer. These are short, single-host observations with mock providers. They do not predict production capacity.

The [raw results](../scale-results.json) are in execution order on Docker Desktop with Engine 29.6.1. Each row below covers 400 uncached answers. Times are milliseconds. All four runs used image `88c7797255b7`. The two-gateway runs split each 400-request batch 200/200.

| Run | Gateways | Concurrent streams | Answers/s | First mean | First P95 | First P99 | Full P95 |
|---|---|---|---|---|---|---|---|
| 1 | 1 | 10 | 15.5 | 29.51 | 74.68 | 87.44 | 682.17 |
| 1 | 1 | 40 | 54.76 | 84.16 | 275.16 | 418.33 | 884.64 |
| 1 | 1 | 100 | 53.76 | 1074.78 | 1615.55 | 1872.3 | 2264.5 |
| 2 | 2 | 10 | 15.27 | 36.88 | 83.96 | 155.05 | 698.43 |
| 2 | 2 | 40 | 55.54 | 72.86 | 318.22 | 366.08 | 937.2 |
| 2 | 2 | 100 | 81.82 | 444.62 | 870.01 | 910 | 1488.31 |
| 3 | 2 | 10 | 15.54 | 29.19 | 76.1 | 92.24 | 685.2 |
| 3 | 2 | 40 | 55.46 | 73.93 | 333.3 | 429.08 | 944.33 |
| 3 | 2 | 100 | 115.01 | 169.83 | 512.96 | 589.44 | 1145.72 |
| 4 | 1 | 10 | 15.13 | 37.5 | 92.32 | 113.1 | 706.07 |
| 4 | 1 | 40 | 49.75 | 139.38 | 313.38 | 362.86 | 927.9 |
| 4 | 1 | 100 | 64.1 | 728.03 | 1668.82 | 1847.61 | 2272.66 |

At 100 streams the two-gateway throughput exceeded the single gateway by 52% in the first pair and 79% in the reverse pair. P95 first text fell by 46% and 69% respectively. The repeat varied substantially. Two runs per configuration are insufficient for a stable speedup estimate.

### Cost at 100 concurrent streams

| Run | Average cores across gateways | Peak RSS per gateway (MiB) | Peak occupied connections per pool | Peak callers waiting per pool |
|---|---|---|---|---|
| 1 | 1.06 | 139 | 10 | 32 |
| 2 | 2.09 | 135 / 136 | 10 / 10 | 31 / 24 |
| 3 | 1.92 | 137 / 138 | 10 / 10 | 16 / 14 |
| 4 | 1.02 | 145 | 10 | 27 |

Every pool reached ten occupied connections. The extra replica consumed roughly twice the gateway CPU and memory and could use twice the connections. Peaks may occur at different times. These samples alone cannot identify the bottleneck. Compare equal total pool budgets before increasing the replica count further.

### Tenant impact and correctness

The slowest first text among the four quiet tenants rose from 39 to 238 ms and from 43 to 475 ms when busy neighbors joined a single gateway. With two gateways the corresponding pairs were 84 to 265 ms and 297 to 177 ms. The noisy second baseline makes a fairness claim premature. A longer fixed-rate test with a separate quiet-tenant latency target is still needed.

The four runs verified 6,160 measured streams and 320 warm-ups with zero errors. Every stream matched one processed receipt in the expected organization with zero remaining holds. The initial client parsing failure and Docker readiness failure occurred before these runs and are excluded. The historical burst 503s did not recur here. Their cause remains open.
