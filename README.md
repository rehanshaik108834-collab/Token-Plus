# Token Plus

[Roadmap](docs/ROADMAP.md) · [Progress](docs/PROGRESS.md) · [Architecture](docs/ARCHITECTURE.md) · [Learning notes](docs/learning/streaming.md) · [Interview questions](docs/interview-preparation/gateway.md)

An Express and TypeScript gateway for controlling AI usage. This checkpoint is a **local simulation**. It uses sample answers, requires no provider keys and has no production authentication. Keep it on localhost.

## Run the stream inspector

Use Node 22.23 or later and pnpm 11.2.2. From the repository root run:

```sh
pnpm install --frozen-lockfile
node scripts/demo.mjs
```

Open <http://127.0.0.1:5173> and send “What is your return policy?” The response streams through Express on port 4100 from Mock A on port 4101. Stop the demo with Ctrl+C and run `node scripts/demo.mjs --backup-only`. Send again to see the fallback to Mock B on port 4102.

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
| services/orders | Reserved workspace for the sandbox order service |
| tests | Integration checks |

## Next checks

See the [integration review](docs/integration-review.md). Live routing, tenant access, gateway budget wiring, Redis, order approvals, Nutrivo changes, deployment and benchmarks are pending. Never commit provider keys or real customer records.
