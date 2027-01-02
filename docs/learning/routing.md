# What happens when a provider fails?

Imagine two gateways serving the same organization. Gateway 1 gets HTTP 429 from Mock A. Without coordination, Gateway 2 would immediately send another request to the same busy provider. Both gateways consult one [Redis circuit](../../backend/src/routing/circuit.ts) per organization and provider. This matches the scope of the organization's provider account. Requests from another organization remain independent.

## Follow one request

1. **Check eligibility.** A closed circuit admits calls. An open circuit skips that provider before taking a budget hold. A skipped provider does not increase `X-Attempts`. Only actual dispatches count.
2. **Reserve money.** PostgreSQL must accept the full ceiling before dispatch. An insufficient budget returns 402. A failed routing check returns 503. Neither failure counts against provider health.
3. **Allow one backup.** The primary gets half the remaining deadline. A timeout, network failure, HTTP 408, 429, server error or invalid stream before visible output can trigger the backup. The backup needs a separate hold and gets only the remaining time. Ordinary request errors such as HTTP 400 stop the route.
4. **Keep one answer.** Once the gateway starts writing the first validated text frame it cannot switch providers. A truncated answer ends without a completion marker. An interrupted FAQ answer never becomes a cache hit.
5. **Settle each attempt.** Suppose A times out before headers. Its ₹8 hold remains. B reserves ₹5 and reports ₹3. If A's matching ₹2 receipt reaches the gateway before the original deadline, the gateway records it and discards A's answer. Total spending is ₹5. Missing evidence stays on hold for [owner review](spending.md). The receipt listener lives in the gateway process, so a gateway restart can still require review. A timeout cannot prove the provider stopped work.

## How does recovery work?

A 429 opens the circuit immediately. The gateway parses Retry-After as seconds or an HTTP date, defaults to five seconds and clamps the pause to one second through one hour. Four qualifying failures without a successful completion open the circuit for five seconds. These are local tuning choices. Redis expires idle state, and losing Redis data loses this health history. Budget records remain in PostgreSQL.

After the pause, the circuit becomes **half-open**. The first new request gets a temporary lease to try the provider. Other callers skip it. Success restores normal traffic. Failure reopens the circuit. If the probing gateway crashes, the lease expires after the configured request deadline plus one second. A unique generation ID prevents an older success from undoing a newer pause. Redis runs the check and update atomically.

## Reproduce locally

Start the [Compose stack](../../README.md). Run the following from the repository root.

```sh
pnpm test
docker compose run --rm --no-deps gateway node --import tsx --test backend/tests/routing.integration.ts
```

The [integration exercise](../../backend/tests/routing.integration.ts) uses two gateway processes, two organizations, a controlled local HTTP server, Redis, PostgreSQL and the settlement worker. It checks the provider call counts and final balances. A separate race makes 16 simultaneous requests for a recovery lease.

See the [Phase 11 HTTP rehearsal](provider-http.md) for BYOK, timeout handling and token settlement through a local provider transport.

The [offline contract tests](../../backend/tests/contracts.test.ts) feed synthetic event data to [request builders and decoders](../../backend/src/routing/contracts.ts) based on the [Groq reference](https://console.groq.com/docs/api-reference) and [Gemini reference](https://ai.google.dev/api/generate-content). They check visible text, terminal events and token summaries, including Gemini thought tokens. The 256-token setting is a fixture choice. These helpers have no network transport and do not price or dispatch live traffic. Real provider behavior and billing remain [unverified](../integration-review.md).
