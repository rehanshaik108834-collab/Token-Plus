# One public answer for many callers

Open the [FAQ lab](http://127.0.0.1:4210/support) after starting the [Compose stack](../../README.md). Ask the default question twice within a minute in the same tab. The first answer streams from a simulator. The second should show **Cached answer**. Each tab creates its own temporary workspace and key. Use synthetic details only.

## What can be shared?

The [policy](../../backend/src/faq/privacy.ts) accepts three exact public store questions after input trimming. Case, punctuation and internal spaces matter. Orders, free-form messages and meal descriptions always bypass sharing. Tool calls and unsupported options fail schema validation. A caller can force a private dispatch with `Cache-Control: no-store` or `no-cache`.

The cache key is a digest of organization, project, key ID, project revision, policy, knowledge and route versions, model, streaming setting and exact question. Distinct application keys never share a result even within a project. The current support contract has no adjustable sampling parameters. Extend the key before adding any. Bump the knowledge version when changing the store answers.

An owner can turn sharing off or on in the console. GET and PUT on `/v1/organizations/{org}/projects/{project}/faq` read and change the setting. PUT takes `{"enabled":true}` or `{"enabled":false}`. Each write generates a fresh revision, even if the value is unchanged. The next authenticated request cannot use the old revision. Existing streams can finish.

## Follow a request

1. The gateway checks the application key and project, validates input and applies the privacy rules. Each caller consumes request and token allowance, including cache hits.
2. A [Redis script](../../backend/src/faq/share.ts) selects a completed answer or elects a producer. A second gateway can attach to that producer's stream. Only the producer takes an upstream concurrency slot and reserves money. A fallback still needs a separate hold.
3. The producer publishes normalized server-sent events in order. Every reader has its own cursor starting at the first event. A late joiner can replay the prefix. Only a complete stream with a valid terminal marker and clean end becomes reusable for 60 seconds. Aborted or failed generations cannot overwrite a newer one.
4. Readers fetch up to 16 frames at a time. The parser bounds the input to 32 KiB and 256 data frames. A reader whose socket does not drain within 1.5 seconds is disconnected. Other readers keep going. The last departure releases ownership and the producer checks for cancellation every 75 ms. Lease expiry limits stale state after a process crash.

The response header `X-FAQ-Cache` reports `miss`, `joined`, `hit` or `bypass`. Sharing uses short polling, so large numbers of idle readers add Redis traffic. Benchmark that cost before deployment. A project allows 60 FAQ readers alongside the existing ceiling of 20 concurrent upstream streams. The 60 requests per minute and simulated token allowance apply across public and private traffic.

## Privacy boundary

The gateway sends request-specific placeholders for supported email, phone and order formats. Only the originating request can restore its recognized order reference. Email and phone placeholders stay redacted. [The event decoder](../../backend/src/faq/events.ts) handles UTF-8 sequences and placeholders split between chunks or events. Recognized credentials and long payment-like digit sequences are rejected before dispatch. These patterns cover a limited set of formats and can miss sensitive information. Private questions still reach the simulator after masking. They never enter the shared replay log.

## Repeat the test

Run `docker compose run --rm --no-deps gateway node --import tsx --test backend/tests/faq.integration.ts` against the local stack. The [integration test](../../backend/tests/faq.integration.ts) starts two gateway processes and a controlled HTTP provider. It holds the response open after one frame, connects 49 more readers and compares all 50 complete answers with the expected stream. It checks provider calls, the project ledger, cache replay, policy changes, tenant separation, cancellation, incomplete streams and private input. The [unit tests](../../backend/tests/faq.test.ts) exercise split data and force backpressure with a deliberately stalled socket double.
