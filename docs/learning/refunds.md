# Why one lost reply must not create two refunds

Imagine a customer with ₹750 left on a damaged order. A worker asks the store to refund it. The store commits the change, then the worker crashes. From the gateway's point of view the same silence could mean the request never arrived. The receipt in the store is the evidence that distinguishes these outcomes.

## Try it locally

1. Start the [identity stack](../../README.md#try-browser-sign-in) and follow the [invitation walkthrough](tenant-access.md#sign-in-to-the-local-console). Grant a developer access to a new project. Use separate browser profiles for the developer and owner.
2. In the developer's **Refund inbox**, choose a reason and request ₹750. The deterministic sandbox agent starts a run, reads the signed-in customer's sample order and proposes a refund. Each account gets one sample order per project. There are no paid model calls or payment rails.
3. In the owner's console choose **Refresh refunds**. Check the order ID, amount, reason and deadline. Approve or reject. The requester cannot decide their own case. Reviewers can also decide, and auditors have read-only access.
4. Refresh again. Open **Activity history** for decisions, attempts and status checks. Open **Recent agent runs** to see call counts, credits and stop reasons. Once the entire order is refunded, another request against it has no refundable balance.

## What the agent can do

The gateway exposes a [stateless MCP endpoint](../../packages/contracts/src/mcp.ts) at `POST /mcp` using a console bearer token. It supports JSON-RPC initialization, ping, tool listing and tool calls with JSON responses. See the [MCP tool specification](https://modelcontextprotocol.io/specification/2025-06-18/server/tools). Tool arguments always include organization and project UUIDs named `org` and `project`. Use the returned run UUID for later calls.

| Tool | Other arguments | Result |
|---|---|---|
| start_run | None | Run ID and deadline |
| read_order | run | Customer order ID and remaining paise |
| request_refund | run, order, amount in paise, reason | Operation ID awaiting review |
| refund_status | run, operation | Status for that same run |

The gateway derives the customer from the verified issuer and subject. It checks project membership on every tool call. The [order service](../../services/orders/src/app.ts) accepts a read credential from the gateway. A separate worker credential can apply or look up refunds. The service has its own PostgreSQL role and schema on the local database. Both application roles lack direct balance access.

The [run rules](../../backend/src/agent/tools.ts) allow two minutes, ten calls and twelve simulated credits. Reads and status checks cost one credit. A proposal costs two. Five consecutive identical failed executions stop the run. A pending proposal permits status checks only. Row locks serialize concurrent calls within one run. These limits apply per run. They do not cap the number of runs or charge the model budget. Protocol errors and disallowed tool names are rejected before execution.

## Approval and recovery

The inbox uses `GET /v1/organizations/{org}/projects/{project}/refunds`. POST to the same path plus `/{operation}` with only `{"decision":"approved"}` or `{"decision":"rejected"}`. Changing an amount requires a new proposal. A conditional database update allows one decision. The approved row itself is the job, so a crash between approval and queue publication cannot lose work. The approval deadline is 15 minutes from the proposal.

The [worker](../../backend/src/agent/jobs.ts) locks one due row with `FOR UPDATE SKIP LOCKED`. Competing workers move past that row. Before submission it checks the deadline, requester permissions and reviewer role. It commits a numbered attempt and a checking state before contacting the store. The order service locks the customer order, validates the remaining balance and saves the receipt in the same transaction as the balance change. The operation ID is the idempotency key. A replay returns the recorded success.

| Evidence | Worker action |
|---|---|
| Paid receipt | Mark paid |
| Confirmed unchanged on first submission | Recheck permissions and expiry and retry once under the same ID |
| Confirmed unchanged on second submission | Stop as failed |
| Missing reply or crash | Look up the same operation after the claim expires |
| Three inconclusive checks | Flag for supervisor review without another submission |
| Permission removed or approval expired before dispatch | Stop without submitting |

Review is a manual investigation state. There is no force-pay button. The worker can still look up a prior submission after expiry. The history is append-only for application roles during the workspace lifetime. A database administrator can remove sandbox fixtures.

## Reproduce the failure

Use an isolated local stack. Both checks temporarily stop the worker. In PowerShell run the following from the repository root with the identity stack already running.

```powershell
$env:COMPOSE_FILE='compose.yaml;compose.identity.yaml'
node scripts/check-refunds.mjs
node scripts/check-login.mjs
```

The [fault exercise](../../backend/tests/agent.integration.ts) starts a temporary HTTP order service with a test-only failure function. A [child worker](../../backend/tests/crash.fixture.ts) exits after receiving the HTTP headers, before recording the reply. Another worker checks the receipt. The test verifies a balance of zero paise and one successful receipt after a ₹750 refund. Other cases cover duplicate decisions, forbidden tools, changed amounts, role removal, expiry, unknown outcomes, retry exhaustion and all four run limits. The [Chrome exercise](../../scripts/check-login.mjs) uses the deployed Compose orders container and two Keycloak sessions. Chat continues while the worker is offline.
