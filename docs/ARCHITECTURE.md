# Token Plus architecture

A React inspector sends a support question to the Express gateway. The gateway validates the shared schema and streams events from Mock A. Before output starts it may switch once to Mock B. The client requires a completion marker. The Compose gateways share a [circuit breaker](learning/routing.md) for each organization and simulator. A provider on cooldown is skipped before reservation.

The settlement worker runs independently. It claims reported usage in PostgreSQL and converts a hold into spending. The Compose gateway authenticates project keys, checks shared traffic limits and reserves funds before dispatch. See [spending and recovery](learning/spending.md). The standalone loopback inspector has no billing or authentication.

The [sandbox agent](learning/refunds.md) calls the gateway through MCP. The gateway reads sample orders through an internal Express service. PostgreSQL stores the approval and job together. The worker submits or looks up that operation through the internal MCP endpoint. Only the orders role can change the store balance. Gateway and worker have different service tokens.

See [process boundaries](decisions/001-processes.md) and the [integration review](integration-review.md).

## Local runtime

The optional [two-gateway rehearsal](learning/scaling.md) places two copies of the same Express app behind Caddy. Each gateway owns its connections and admission queues. Both use the same PostgreSQL ledger, Redis limits and FAQ entries. The proxy checks readiness independently and never replays a chat request.

Compose builds one Node image for the Express gateway, settlement worker, schema migration job, sandbox orders service and two mock instances. PostgreSQL 17 stores holds and usage. Redis 7 stores short-lived request counters, token counters, stream leases and [public FAQ replay data](learning/faq.md). The current simulation sends no provider credentials.

Run the migration job before starting workers. It serializes migration runners, records each SQL file's digest and refuses edited migrations. Add a new file for each schema change. Use plain DDL without embedded semicolons. The worker claims one usage report at a time with a row lock and settles it in one statement.

GET /health checks the process. GET /ready checks configured dependencies. POST request logs contain request ID, status and duration. Request bodies stay out of the logs. The gateway stops accepting traffic on shutdown and allows connections up to eight seconds to drain.

## Activity and monitoring

[Project activity](learning/activity.md) combines asynchronous request history with the authoritative attempt ledger. Each organization and project has a separate history scope. The authenticated management routes restrict access to owners, auditors and assigned developers. The demo API derives scope from the temporary key. Only an active sandbox can use failure controls or approve the sample retry.

Pino records request metadata. OpenTelemetry spans supply trace identifiers and timing events. The optional [monitoring stack](../compose.monitor.yaml) collects aggregate gateway metrics over the private Compose network. Keep Prometheus and Grafana viewer ports on loopback.
