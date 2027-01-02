# Phase 11 · Provider HTTP rehearsal

The [integration test](../../backend/tests/provider-chat.integration.ts) hosts an isolated gateway and a loopback HTTP server. An injected transport replaces the origin of each request with 127.0.0.1 before sending it. The normal gateway does not inject this transport. Its support and Nutrivo routes still use simulators. Saving a key cannot enable a paid call.

## Follow a support request

1. A tenant owner stores synthetic keys through the management API. For each eligible provider the gateway checks that the project key is active and reads only that organization's credential. Public demos never take this path. Provider responses bypass the simulator FAQ cache.
2. The [adapters](../../backend/src/routing/adapters.ts) build a POST for [Groq chat completions](https://console.groq.com/docs/api-reference) or [Gemini streaming generation](https://ai.google.dev/api/generate-content). The masked prompt goes in the body. Groq uses a bearer header. Gemini uses the API key header. The fixture rejects redirects.
3. A project needs enough budget for a whole attempt. The gateway uses the UTF-8 byte length of the masked message plus 64 as an admission estimate. This is a fixture heuristic. Financial reservations use the entire configured ceiling of 4,096 input and 256 output tokens even for shorter estimates.
4. The primary has half the remaining time to produce visible text. Once text reaches the reader the full deadline applies. A silent timeout can use one separately funded backup. A broken stream after text does not append a backup answer or a completion marker.
5. The [decoder](../../backend/src/routing/contracts.ts) requires a valid terminal response and consistent cumulative usage. It counts Gemini thought tokens in output while excluding their text. PostgreSQL stores the usage and charge on the original attempt. The existing worker settles the receipt. Missing evidence leaves the hold for manual review.

## Reproduce the arithmetic

These are invented integer rates for local tests. Each unit is ₹0.0001 in the simulated ledger.

| Fixture | Model | Input / output units per token | Reserved units | Example |
|---|---|---:|---:|---|
| fixture-groq-v1 | openai/gpt-oss-20b | 1 / 3 | 4,864 | 12 input + 3 output costs 21 units |
| fixture-gemini-v1 | gemini-3.1-flash-lite | 2 / 5 | 9,472 | 10 input + 4 visible + 2 thought tokens costs 50 units |

After a successful Groq response and then a timeout followed by Gemini success, the expected balance is 71 units spent and 4,864 held. Treating a missing receipt as zero would incorrectly return 4,864 units to the available balance.

## Verify

Run on an updated local Compose stack with the settlement worker running.

```sh
docker compose run --rm --no-deps gateway node --import tsx --test backend/tests/provider-chat.integration.ts
```

The suite exercises tenant isolation, masked prompts, fragmented output, authentication failures, rate-limit cooldown, fallback, interrupted output and insufficient backup funds. A 401 or 403 response becomes a generic gateway error. Provider error bodies are discarded.

## Before enabling any live route

The [account gates](../integration-review.md) remain open. Verify the complete formatted input ceiling, reasoning token limits, supported models, currency conversion, rate versions and evidence for billing disputes. The synthetic rates, transport and limits cannot authorize production spending. Account-specific verification and a separately enabled production transport are still required.
