# Token Plus HTTP guide

Use synthetic data only. For local development the base URL is http://127.0.0.1:4210/v1. The [release rehearsal](RELEASE.md) exposes a smaller API on https://localhost:4443/v1. Its certificate uses a local CA. The [HTTPS test](../scripts/check-edge.mjs) reads the CA directly from the test proxy.

## Temporary failures

During [dependency outages](learning/resilience.md), chat can return 503 with `key_verification_unavailable` or `traffic_check_unavailable` before dispatch. Demo creation returns 503 with `demo_unavailable` when it cannot check the quota. A confirmed demo limit returns 429. A 503 with `providers_unavailable` can leave unsettled reservations. Check request activity before resubmitting.

## Try the demo

1. POST `/demo` with JSON `{}`. Keep the returned `key` in memory for this 15-minute demo. Send it as `Authorization: Bearer <key>` on the following requests. Creation is limited to 10 per minute per gateway-visible IP. Behind the rehearsal proxy visitors share one quota.
2. POST `/chat/completions` with `Content-Type: application/json` and the following body. Add `Cache-Control: no-store` for an independent provider call.

```json
{"model":"support","stream":true,"messages":[{"role":"user","content":"What is your return policy?"}]}
```

3. Parse server-sent events separated by blank lines. Concatenate the JSON `text` fields, record `provider` and require `data: [DONE]`. HTTP 200 alone cannot prove completion. On disconnect keep the request ID and inspect activity before retrying. With a demo key, `X-Demo-Fault: timeout` exercises backup routing. `interrupt` tests a stream cut short after output.
4. GET `/demo/activity` to inspect attempts and spending. Writes may appear after the connection closes. POST to the same URL with `{"action":"budget","cap":500000}` to set an integer cap or `{"action":"request"}` to request a sandbox refund. Approve or reject with `{"action":"approve","operation":"<refund UUID>"}` or change the action to `reject`. Poll activity to verify the resulting balance. Never send real payment details.

The rehearsal also serves GET `/ready` outside the API prefix and the browser demo. The edge blocks the management API, the agent, meals, metrics and direct order access.

## Invited organizations on the local identity stack

Use an OIDC access token for management. [Sign in and assign roles](learning/tenant-access.md). Paths below use O for `/organizations/:org` and P for `/organizations/:org/projects/:project`. Always use the server-issued IDs. Project membership and role are checked on the server.

| Operation | Method and route |
|---|---|
| Identity and bootstrap | GET /me, POST /organizations |
| Membership | POST O/invitations, POST O/accept, POST P/developers |
| Projects | GET or POST O/projects |
| Keys | GET or POST P/keys, POST P/keys/:id/rotate or P/keys/:id/revoke |
| Credentials | GET, PUT or DELETE O/providers/:provider |
| Credential history | GET O/security-events (owner or auditor). Optional positive bigint string `before`. Returns `{events,next}` with up to 50 rows. |
| Spending | GET or PUT P/budget, POST P/budget/attempts/:attempt/resolve or P/budget/attempts/:attempt/retry |
| FAQ and activity | GET or PUT P/faq, GET P/activity |
| Agent and approvals | GET P/runs, GET P/refunds, POST P/refunds/:operation |

Key creation, rotation and provider saves share [30 successful writes per minute](learning/security.md) per organization and actor. A full window returns HTTP 429 with `credential_write_limit`. Revocations and provider removal remain available. Expired keys cannot be rotated.

See [management validation and roles](../backend/src/access/routes.ts), [refund examples](learning/refunds.md) and [Nutrivo integration](learning/nutrivo.md). The data API uses scoped project keys. POST `/meals/drafts` requires a meals key. Live provider calls remain disabled.

## Receipt review

GET `P/budget` returns the oldest 50 due holds under `pending`. Each includes `state` (queued, checking, dead_letter or manual), `checks`, `lastError`, `nextCheck` and `overdue`. While checking, `nextCheck` is the lease expiry. An owner can POST `{}` to `P/budget/attempts/:attempt/retry` after three failed checks. Success returns `{"queued":true}`. A second request before exhaustion returns 409. Retrying only requests billing evidence.

To record a confirmed amount, an owner can POST `{"actual":30000,"evidence":"receipt-42"}` to `P/budget/attempts/:attempt/resolve`. The amount is in units of ₹0.0001 and cannot exceed the hold. The worker settles the recorded charge asynchronously. See [receipt recovery](learning/reconciliation.md).

## Failures

Chat and meal drafts share [admission limits](learning/admission.md). A full organization queue returns 429 `tenant_queue_full`. A full gateway returns 503 `gateway_busy`. An expired admission window returns 503 `admission_timeout`. These three responses precede any provider call or budget reservation and include `Retry-After: 1`. Wait at least one second plus jitter before a bounded retry.

Before streaming, application errors use `{"id":"…","error":"…"}`. Save `X-Request-ID` and `X-Trace-ID` for debugging. Correct malformed input (400), renew expired credentials (401), check project access (403), refresh state on conflicts (409), reduce large payloads (413) and back off on limits (429). A 503 or 504 can signal an unavailable dependency or deadline. Proxy errors may use a different format. Never automatically replay a financial operation with a new ID.
