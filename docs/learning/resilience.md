# When chat works but orders are down

The first [recovery drill](../../scripts/check-resilience.mjs) reconciled every chat balance. Checking all containers uncovered a separate failure. When PostgreSQL shut down, the orders connection pool emitted an error on an idle connection. No request was waiting to catch it, so Node terminated the service.

The [orders process](../../services/orders/src/server.ts) now handles the pool event, emits a short diagnostic and lets the pool replace disconnected clients. It never retries a refund from this handler. The drill verifies that orders can query its table before and after the outage and that both the gateway and orders keep their original process start times.

## Follow one synthetic budget

The gateway reserves the most an attempt can cost. A receipt gives the actual cost. The worker settles the receipt by moving the charge to spent and releasing the rest. An attempt with no receipt keeps its full reservation until reviewed.

| Checkpoint | Held | Spent | Attempts | Settled | Missing receipt |
|---|---:|---:|---:|---:|---:|
| Stop worker, start stream, then stop Redis | ₹8 | ₹0 | 1 | 0 | 0 |
| Restore Redis and restart PostgreSQL with worker still down | ₹8 | ₹0 | 1 | 0 | 0 |
| Resume settlement | ₹0 | ₹3 | 1 | 1 | 0 |
| Restart worker again, stop primary, answer through backup | ₹8 | ₹6 | 3 | 2 | 1 |
| Stop backup too | ₹21 | ₹6 | 5 | 2 | 3 |
| Restore both providers and finish another request | ₹21 | ₹9 | 6 | 3 | 3 |
| Set the cap to ₹30 and try again | ₹21 | ₹9 | 6 | 3 | 3 |

The first stream continues after Redis stops. New chat and demo requests return 503. During the database outage, key verification returns 503 before dispatch. The gateway stays alive while its readiness endpoint returns 503. Orders has its own readiness check. With both providers offline the request returns 503 after two attempts.

At every checkpoint the script sums unprocessed reservations and settled receipts independently and compares both totals with the budget row. The final request returns 402 because ₹9 confirmed plus ₹21 uncertain leaves zero available. The three uncertain attempts remain held until the disposable tenant is deleted. Production review would require billing evidence before releasing those holds.

## Reproduce in PowerShell

Use Docker Desktop with an isolated project named `tp-resilience`. These commands stop and start its services. Run in a fresh terminal from the repository root. The optional network override reserves 10.231.76.0/24. Use just `compose.yaml` if automatic Docker networking is available.

```powershell
$env:COMPOSE_PROJECT_NAME='tp-resilience'
$env:COMPOSE_FILE='compose.yaml;infra/resilience-network.yaml'
$env:TP_DEV_IMAGE='token-plus:recovery20'
$env:GATEWAY_PORT='4230'
$env:MOCK_DELAY='400'
$env:DEADLINE_MS='30000'
docker compose build gateway
if ($LASTEXITCODE) { throw 'Build failed' }
try {
  docker compose up --no-build -d --wait --wait-timeout 150
  if ($LASTEXITCODE) { throw 'Startup failed' }
  node scripts/check-resilience.mjs
  if ($LASTEXITCODE) { throw 'Recovery failed' }
} finally {
  docker compose stop
}
```

The exercise uses graceful container stops on a single host, persistent PostgreSQL storage and simulated provider charges. It does not test host loss, data corruption, a database failure before receipt persistence, or a live provider invoice.
