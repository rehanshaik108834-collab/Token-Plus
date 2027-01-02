# Token Plus

[Roadmap](docs/ROADMAP.md) · [Progress](docs/PROGRESS.md) · [Architecture](docs/ARCHITECTURE.md) · [Learning notes](docs/learning/streaming.md) · [Interview questions](docs/interview-preparation/gateway.md)

An Express and TypeScript gateway for controlling AI usage. This checkpoint is a **local simulation**. It uses sample answers, requires no provider keys and has no production authentication. Keep it on localhost.

See the [API guide](docs/API.md), [local release rehearsal](docs/RELEASE.md) and [benchmark results](docs/BENCHMARK.md). The gateway missed its 15 ms target. Public deployment is still pending.

## Interactive demo

Follow a simulated provider timeout through PostgreSQL, Redis, the backup provider and worker in the [Grafana trace walkthrough](docs/learning/tracing.md). It includes a captured timeline and local verification commands.

Start the [local stack](#try-browser-sign-in) and open the [15-minute demo](http://127.0.0.1:4210/demo). Choose **Primary timeout**, run the request and expand the trace. Check the provider attempts, remaining budget and unresolved charge. The [activity walkthrough](docs/learning/activity.md) also covers the sandbox refund, alerts and optional Grafana dashboard.

## Try browser sign-in

Run `docker compose -f compose.yaml -f compose.identity.yaml up -d --build --wait` and allow Keycloak time to start. Open [the console](http://127.0.0.1:4210/console) and use the [local test accounts and invitation walkthrough](docs/learning/tenant-access.md#sign-in-to-the-local-console). These public test accounts are for synthetic data on localhost only. With Chrome installed, run `node scripts/check-login.mjs` after installing dependencies to exercise both roles. Use the same two Compose files when restarting this stack.

Use the [sandbox refund walkthrough](docs/learning/refunds.md) to request a ₹750 refund as a developer and approve it as a different user. The browser and recovery checks temporarily stop the local worker. Run them on an isolated stack.

Use the [Nutrivo walkthrough](docs/learning/nutrivo.md) to configure a meal-only key, preview text meals and reproduce the offline comparison.

## Run the stream inspector

Use Node 22.23 or later and pnpm 11.2.2. From the repository root run:

```sh
pnpm install --frozen-lockfile
node scripts/demo.mjs
```

Open <http://127.0.0.1:5173> and send “What is your return policy?” The response streams through Express on port 4100 from Mock A on port 4101. Stop the demo with Ctrl+C and run `node scripts/demo.mjs --backup-only`. Send again to see the fallback to Mock B on port 4102.

## Run the Compose stack

See [provider routing](docs/learning/routing.md) for the two-gateway failure exercise, recovery probes and late billing receipts. Paid dispatch remains disabled.

Open the [FAQ lab](http://127.0.0.1:4210/support) in one tab. Ask the default question twice within a minute to see a streamed answer and a cache hit. Use synthetic data only. The [FAQ walkthrough](docs/learning/faq.md) explains privacy, cancellation and the 50-reader test.

See the [Phase 3 walkthrough](docs/learning/tenant-access.md) for a temporary demo key, chat example and role checks. The [BYOK API](docs/learning/tenant-access.md#why-hash-one-key-and-encrypt-the-other) stores encrypted Groq and Gemini credentials for owners. Use synthetic credentials here. Chat still uses mocks.

Use Docker Desktop or Docker Engine with Compose. This development stack uses private database ports and disposable local credentials. The gateway listens on 127.0.0.1:4210. The Vite demo above runs separately.

```sh
docker compose build gateway
docker compose up -d --wait
docker compose ps
```

Check [readiness](http://127.0.0.1:4210/ready) for PostgreSQL schema availability and Redis connectivity. The migration job applies pending SQL and provisions [separate database logins](docs/learning/tenant-access.md#why-give-each-process-its-own-database-login) before exiting. Only the migration job shares the database admin socket. Keep the credential volumes private. Stop the stack with `docker compose down` to retain the database volume.

Compose chat enforces a default simulated ₹50 lifetime project budget, 60 requests and 6,000 simulated token units per 60 seconds, and 20 concurrent upstream streams with up to 60 public FAQ readers. See [the two-gateway budget exercise](docs/learning/spending.md). All project keys share that allowance. See [tenant isolation](docs/learning/tenant-access.md#what-if-two-organizations-use-the-same-ids) for the Redis and settlement tests.

**Upgrading a prototype database**. Migration 006 requires empty legacy budgets and attempts because those rows have no organization identifier. A nonempty prototype will stop the migration and roll back. Preserve the data and map ownership before upgrading, or use a fresh isolated development database.

### Recovery exercise

Use an isolated stack. This test restarts its worker, seeds holds and usage reports for two organizations, and checks [concurrent demo cleanup](docs/learning/tenant-access.md#why-separate-expiry-from-cleanup) on disposable records. In PowerShell run the following from the repository root after building the image.

```powershell
$env:MOCK_DELAY='600'
$env:DEADLINE_MS='40000'
docker compose up -d --wait
node scripts/check-stack.mjs
Remove-Item Env:MOCK_DELAY, Env:DEADLINE_MS
docker compose up -d --wait
```

The test checks migration replay, a Redis ping, error responses, the first streamed event, a completion marker and final balances. It does not prove that live chat traffic is metered.

## Verify

```sh
pnpm check
pnpm test
pnpm --filter @tp/frontend build
```

- The HTTP test checks invalid input, primary streaming, one fallback and a double outage.
- The SQL test uses in-memory PGlite. It checks reservations against a ₹50 sample cap, duplicate usage and unresolved holds. It does not test independent PostgreSQL connections.
- The settlement worker requires a separate development PostgreSQL database via DATABASE_URL. The stream inspector currently runs independently of the accounting module.

## Project map

| Path | Responsibility |
| --- | --- |
| frontend | React stream inspector |
| backend | Express gateway, budget statements and settlement worker |
| packages/contracts | Public input validation |
| services/mock-provider | Simulated streaming responses |
| services/orders | Sandbox order lookup, refund processing and receipt history |
| tests | Integration checks |

## Next checks

The [Groq and Gemini HTTP rehearsal](docs/learning/provider-http.md) uses synthetic keys and local response fixtures. The [integration review](docs/integration-review.md) lists the account checks needed before enabling real traffic. Public hosting, off-host recovery and sustained load testing remain open. Never commit provider keys or real customer records.
