# Follow a request from the gateway to settlement

A successful answer can hide a provider outage. The trace below came from the local fallback test. The gateway stopped waiting for Mock A after about 301 ms and began using Mock B. A kept working for about 802 ms. Worker settlement ran while B was still streaming. Adding those times together would double count overlapping work.

![Grafana showing a real simulated timeout, backup stream and worker settlement](trace-example.png)

## Try it locally

Use Docker Desktop, Node 22, pnpm 11.2.2 and Chrome. The example uses synthetic data. Keep Grafana, Prometheus and Jaeger on loopback. They have no tenant authentication. Run from the repository root with ports 4210 and 4291–4293 free. In PowerShell, stop on any nonzero exit.

```powershell
pnpm install --frozen-lockfile
$env:COMPOSE_PROJECT_NAME='tp-observe18'
$env:COMPOSE_FILE='compose.yaml;compose.monitor.yaml'
$env:TP_DEV_IMAGE='token-plus:observe18'
$env:MOCK_DELAY='40'
$env:DEADLINE_MS='5000'
docker compose up --build -d --wait --wait-timeout 180
docker compose exec -T prometheus promtool test rules /etc/prometheus/alerts.test.yml
node scripts/check-monitor.mjs --browser
```

If Docker has exhausted its automatic network pools, check for subnet conflicts with Docker, local routes and VPNs. The tested optional [network file](../../infra/monitor/local-network.yaml) uses 10.231.75.0/24. Append `;infra/monitor/local-network.yaml` to COMPOSE_FILE before startup when using that subnet. This was the configuration used for the screenshot.

1. Copy the trace ID printed by the [check](../../scripts/check-monitor.mjs). Alternatively, run **Primary timeout** in the [demo](http://127.0.0.1:4210/demo) and open request activity. The API returns the same ID in X-Trace-ID.
2. Open the [Grafana gateway dashboard](http://127.0.0.1:4292/d/tp-gateway/token-plus-gateway). Enter the ID in **Trace ID**, press Enter and scroll to the trace. Allow several seconds for the exporter and worker. [Jaeger](http://127.0.0.1:4293) also supports direct ID lookup.
3. Compare an FAQ miss with a subsequent cache hit. Only a miss should start a new provider attempt and charge. Trace data is best effort. Use PostgreSQL activity and receipts for financial decisions.
4. Run `docker compose stop` in the same shell to stop the stack. Jaeger stores at most 2,000 traces in memory and loses them on restart. The attempt ledger and its trace reference have separate lifetimes.

## How the trace crosses processes

The gateway creates a fresh root. It ignores external trace headers. The [shared tracing package](../../packages/tracing/src/index.ts) uses asynchronous request context to time PostgreSQL connection acquisition separately from transactions. It also measures Redis traffic limits, circuit checks and FAQ joins. The gateway sends a traceparent to the internal simulators so their server spans appear below the respective provider calls.

The [settlement migration](../../backend/migrations/015_trace_settlement.sql) saves an optional traceparent on the attempt during its atomic reservation. The worker receives it only for a claimed and charged row. Old rows with null context still settle. The original boolean settlement function remains available. This avoids waiting for request history to appear, giving the worker direct table access or relying on an in-process map. This trace covers provider usage settlement. Refund jobs have separate audit records.

The exporter sends batches to Jaeger over the internal Compose network when the monitoring overlay is enabled. The queue holds at most 2,048 spans per process. Collector outages can lose spans. A local outage check stopped Jaeger, completed one stream, and verified one 30,000-unit charge with zero holds. The automated test checks trace structure and rejects leaked sample prompts, output text, credentials, tenant identifiers and SQL. Keep real customer data out of this local stack.

## Reading alerts

[Prometheus](http://127.0.0.1:4291/alerts) evaluates the [rules](../../infra/monitor/alerts.yml) every five seconds. Both use a two-minute counter increase of at least three sustained for ten seconds. These are local warning thresholds. No external notification channels are configured.

| Alert | First checks |
|---|---|
| AdmissionTimeouts | Compare the admission events with postgres.acquire and postgres.transaction. Look for key queue pressure and pool saturation before increasing limits. |
| ProviderFailures | Check the provider label, failed provider.stream spans, circuit state and backup calls. Check uncertain charges before any manual retry. |

P50, P95 and P99 are histogram estimates for scoped requests through response close. They include provider time. Admission rejections are tracked separately. The browser check creates three simulated primary failures, confirms a firing provider alert, checks the dashboard queries and verifies a rendered trace. The rule fixtures exercise firing and recovery for both alerts.
