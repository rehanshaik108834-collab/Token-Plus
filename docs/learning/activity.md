# Read a gateway trace and test a failure

Start the [Compose stack](../../README.md#try-browser-sign-in). Open the [interactive demo](http://127.0.0.1:4210/demo) without signing in. Each start creates a 15-minute workspace with a sample ₹50 budget. The key lives in page memory. Reloading the page starts a new visit. Each workspace has a separate project, order, Redis counters and circuit state. Only the two local simulators handle requests.

## A three-minute walkthrough

1. Choose **Primary timeout** and run the sample request. Mock A takes too long and Mock B answers. Expand the request to inspect its timeline and the two attempt IDs. Wait for settlement and refresh activity. ₹3 is spent and ₹8 remains held because A did not confirm its cost.
2. Copy the request ID or trace ID and use **Find**. A trace connects the decision to reserve money with the selected provider, HTTP status and output. Search filters history only. The project totals remain unchanged.
3. Choose **Broken stream**. One piece arrives before the provider stops. The timeline records an incomplete answer even though the HTTP response started with 200. No backup continues a partial answer.
4. Run a normal request twice within a minute. The second can reuse the completed answer. A cache hit adds a request without another reservation. A fault always bypasses FAQ sharing.
5. Lower the cap to the amount already spent and held. A fresh uncached request should be denied. The cap cannot fall below existing commitments. A demo cap ranges from ₹0 to ₹100.
6. Request the sample ₹750 refund. Review and approve it. Refresh the refund after a few seconds. The order service deliberately confirms that the first attempt changed nothing. The worker retries under the original operation ID. The order balance is separate from the AI budget. There is one sample decision per workspace.

## What each number means

The [console](http://127.0.0.1:4210/console) shows activity for the selected project. Owners, auditors and assigned developers can open it. The [API](../../backend/src/activity.ts) returns the latest 30 rows or an exact ID match at `GET /v1/organizations/{org}/projects/{project}/activity?search={id}`. The demo uses `/v1/demo/activity` with its temporary bearer key. The authenticated scope determines the tenant.

- **Budget** shows the lifetime cap, settled spend and outstanding reservations from PostgreSQL. Alerts appear on refresh for 80% committed, exhaustion, missing receipts and paused or probing circuits. These are in-app alerts. A new request can be denied before 100% if its ceiling exceeds the amount available.
- **Requests** count authenticated chat and meal calls recorded in the last 24 hours, including denials. An interrupted response or client disconnect counts as incomplete. Provider calls use the attempt ledger. One request may have zero, one or two attempts. The selected project's charges come from the ledger even if trace recording fails.
- **p95 latency** measures time through response close, including provider delays and streaming. It does not measure gateway overhead. A direct baseline is a separate release test.
- **Health** reflects the shared organization circuit in Redis. Idle means there is no recent state. It is not a provider uptime check.

## Implementation and privacy

The [telemetry middleware](../../backend/src/telemetry.ts) creates an OpenTelemetry span and writes Pino request logs. The gateway stores the trace ID and a timeline of named steps after the response closes. An asynchronous history write can lag or fail independently of the budget transaction. No prompt, answer, credential or full request body is copied into the timeline. Demo expiry removes its history and sandbox order through cascading foreign keys. Set an explicit retention policy for permanent project history before hosted use.

The demo accepts an allowlisted `X-Demo-Fault` only with a valid demo key. It applies to one request. A throttle may leave that workspace's circuit paused. An invited key cannot enable failure injection or use demo controls. The public demo runs locally until Phase 10 deployment.

## Local monitoring

The [distributed trace walkthrough](tracing.md) covers Jaeger, the trace panel, P50/P95/P99 metrics, alert thresholds and the browser check. Use a fresh image when adding the monitoring overlay.

From the repository root with the identity stack running, use the following commands. Keep these viewer endpoints on loopback.

```sh
docker compose -f compose.yaml -f compose.identity.yaml -f compose.monitor.yaml up --build -d --wait
node scripts/check-monitor.mjs
```

Open [Grafana](http://127.0.0.1:4292/d/tp-gateway) or [Prometheus](http://127.0.0.1:4291). Prometheus scrapes the internal gateway listener every five seconds. Grafana shows request volume, p95, total calls by route and scrape health. These aggregate metrics use bounded route and outcome labels. They cannot distinguish tenants. The [monitor test](../../scripts/check-monitor.mjs) queries each panel through Grafana's provisioned data source.

Run `node scripts/check-demo.mjs` on an isolated identity stack with both Compose files selected. This [exercise](../../scripts/check-demo.mjs) pauses the worker to test expired jobs. The [browser workflow](../../scripts/check-login.mjs) also checks trace search for a signed-in project.
