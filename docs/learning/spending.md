# Why a ₹3 answer needs ₹8 available

The gateway cannot know the final cost when it sends a request. It must cover the most expensive allowed outcome first. In this exercise Mock A has an ₹8 ceiling and Mock B a ₹5 ceiling. Both normally report a ₹3 charge. These are simulated flat rates.

## Follow a request

1. Authenticate the virtual key and validate the request. Use the organization and project from the stored key.
2. [Redis](../../backend/src/access/traffic.ts) atomically checks the project traffic limits. A denial returns 429. An unavailable check returns 503.
3. [PostgreSQL](../../backend/src/database.ts) conditionally increases held funds only when cap minus spent minus held covers the attempt. In the same statement it inserts a unique attempt row. Competing updates serialize on the same budget row. A failed insert rolls back the hold. An insufficient budget returns 402. A failed reservation returns 503.
4. Commit before contacting the provider. No database transaction stays open for the stream. A [matching simulated receipt](../../backend/src/meter.ts) can record the actual charge once. The simulator confirms its fixed charge in response headers, even if the client later disconnects.
5. The [worker](../../backend/migrations/006_scoped_settlement.sql) locks a reported attempt, marks it processed and moves the actual charge into spending while releasing its entire hold. All three changes commit together. A worker outage leaves money reserved.

The invariant is **held + spent ≤ cap**. The gateway records a server-generated request ID and a distinct attempt ID for each provider. Replaying the same usage report cannot add a second charge. A fresh client POST is a new request.

## Two gateways and one ₹50 project

Start the local [Compose stack](../../README.md). Run the exercise with the settlement worker running.

```sh
docker compose run --rm --no-deps gateway node --import tsx --test backend/tests/budget.integration.ts
```

The [exercise](../../backend/tests/budget.integration.ts) forks independent Express processes with separate connection pools, real Redis and PostgreSQL, a test identity and controlled HTTP simulators. It sends ten requests to each process. A barrier holds every provider response until all twenty decisions are observable.

| Moment | Held | Spent | Available |
|---|---:|---:|---:|
| Before requests | ₹0 | ₹0 | ₹50 |
| Six provider calls, fourteen denials | ₹48 | ₹0 | ₹2 |
| Six ₹3 reports settled | ₹0 | ₹18 | ₹32 |

The barrier matters. If a fast answer returns funds mid-test, more than six requests can be admitted without breaking the cap.

## Lost replies and owner review

With ₹15, an ₹8 primary times out before output. The gateway retains that reservation and holds another ₹5 for one backup. The backup settles at ₹3, leaving ₹4 available. If the primary later costs ₹2, final spending is ₹5 and ₹10 is available. With ₹10 initially, the backup never starts. No provider switch occurs after output begins.

Missing, malformed, mismatched or excessive receipts leave the hold pending. After the request deadline plus five seconds, refresh **Project budget**. The first 50 unresolved attempts are listed. An owner can submit an actual amount up to the hold and a receipt reference. The server records the owner's identity and the evidence reference. The operator must verify the evidence independently. Time alone never releases funds. Repeating the same amount and reference succeeds without a second settlement. Conflicting submissions return 409.

Under `/v1/organizations/{org}/projects/{project}/budget`, GET returns balances and pending attempts to owners, assigned developers and auditors. Owners use PUT with `cap` or POST to `/attempts/{id}/resolve` under the budget path with `actual` and `evidence`. Amounts in the API are integer units of ₹0.0001. For example, ₹8 is 80000. A cap cannot be lowered below held plus spent.

## Traffic limits

Each project shares 60 requests and 6,000 simulated token units per 60-second window, plus 20 concurrent upstream streams. Up to 60 [public FAQ readers](faq.md) may share those streams. Each reader consumes request and token allowance. The Lua script uses Redis time to prune abandoned leases, and the gateway releases the lease on connection close. Crash recovery relies on expiry at the request deadline plus one second. Rate counters are transient across Redis data loss. Money stays in PostgreSQL.

The simulator counts whitespace-delimited words. Each admitted chat consumes twice the input word count plus 64 units, covering two attempts with up to 32 output words each. This conservative allowance stays consumed for the window even if billing admission fails. It measures traffic separately from money.

## Scope

New projects have one lifetime ₹50 cap. The version is `sim-inr-v1`. There is no conversion or automatic monthly reset. Before paid use, verify each model's tokenizer, output ceiling, billable fields, versioned rates, conversion rules and provider evidence. The standalone stream inspector remains unmetered and local.
