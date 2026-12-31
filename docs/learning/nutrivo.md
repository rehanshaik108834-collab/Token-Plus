# Nutrivo text drafts

## Follow the sample

Nutrivo runs in a [separate repository](https://github.com/rehanshaik108834-collab/Nutrivo/tree/feature/token-plus-meals). Start the [identity stack](../../README.md#try-browser-sign-in) and use **Issue Nutrivo key** for an invited project. Follow the [client setup](https://github.com/rehanshaik108834-collab/Nutrivo/blob/feature/token-plus-meals/docs/token-plus.md).

1. A signed-in user enters “two idlis and some sambar”. Nutrivo's backend sends only the description and its meal key to `POST /v1/meals/drafts`. The browser does not receive that key.
2. The [gateway](../../backend/src/meals.ts) checks key purpose, expiry, revocation and tenant. Demo and chat keys cannot use this route. Recognized private identifiers and restricted patterns are refused. This filter cannot detect every kind of private information. No meal is shared through FAQ replay.
3. The project shares traffic and spending limits with chat. Each attempt requires its own hold. The simulator reports usage even if a later draft fails validation. A completed stream must decode to between one and twelve items. The HTTP client gets structured JSON only after the gateway validates the entire response.
4. Mock A recognizes “two”. A missing portion remains null. Nutrivo presents the two idlis and asks “How much sambar?” The user enters “1 bowl”. Nutrivo saves only on confirmation. Concurrent confirmations use the draft ID as the unique meal ID.
5. Text logs omit images and nutrition estimates. Existing photo logs still require an image. The browser test uses a synthetic PNG and replaces Gemini's network call. Live photo quality was not evaluated.

## Reproduce the cross-repository test

Use sibling directories named `token-plus` and `nutrivo`. Install the locked dependencies in Token Plus and both Nutrivo packages. Start the Token Plus identity stack. Install Chrome. From the Token Plus root in PowerShell, use a disposable MongoDB container.

```powershell
$mongo = docker run --rm -d -p 127.0.0.1::27017 mongo:6
try {
  $env:TEST_MONGO_PORT = (docker port $mongo 27017).Split(':')[-1]
  node scripts/check-nutrivo.mjs
} finally {
  docker stop $mongo
}
```

The [runner](../../scripts/check-nutrivo.mjs) seeds an isolated project with a short-lived key, builds the client for same-origin testing and deletes the fixture afterward. It expects three metered previews and no charge from confirmations or photos. The [gateway integration test](../../backend/tests/meals.integration.ts) independently verifies rotation, access denial, cache bypass, charges and budget exhaustion.

## Simulator comparison

Run `node --import tsx evaluation/serve.mts` with Python and Pandas installed. Use the PYTHON environment variable for a custom interpreter. Ports 4181 and 4182 must be free. Add `--regression` for the 32 development examples. The [evaluation](../../evaluation/meals.py) uses a separate 16-example set for the reported comparison. Mock A supports number words. Mock B uses numeric quantities. Both use a 40 ms configured delay.

| Simulator | Exact food and portion matches | Invented portions | Missed questions | Extra questions | Median | p95 | Simulated INR per correct draft |
|---|---:|---:|---:|---:|---:|---:|---:|
| A | 16/16 | 0 | 0 | 0 | 60.65 ms | 117.50 ms | 3.00 |
| B | 11/16 | 0 | 0 | 6 | 60.03 ms | 74.92 ms | 4.36 |

Each known food with a missing amount requires a question. A numeric prediction with no matching expected portion counts as invented. The comparison maps each unique food name to a portion. It does not evaluate repeated identical names. Cost divides the sum of all simulated receipts by the number of exact results. Times measure local HTTP calls directly to the simulators, including their artificial delay. They cannot establish the gateway overhead target. These synthetic examples only cover simple English descriptions. Groq and Gemini remain unevaluated for meal parsing.
