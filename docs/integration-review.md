# Integration review

## Nutrivo

The local Nutrivo snapshot has an authenticated image POST in backend/routes/meals.js. It accepts imageData, imageMimeType, mealType and loggedAt, calls Groq and saves a meal. The Mongoose schema in backend/models/Meal.js requires imageData. Confirm the current upstream branch before editing Nutrivo.

Add a separate authenticated text draft endpoint. Its server uses a project virtual key. Return food names, portions and clarification questions before saving. For “two idlis and some sambar”, ask for the sambar quantity. Keep meal drafts private. Make the image requirement conditional on the entry type, default existing documents to photo and test both paths. Never use a fake image to satisfy validation.

## Live inference gates

| Candidate | Required evidence |
| --- | --- |
| [Groq GPT-OSS 20B](https://console.groq.com/docs/model/openai/gpt-oss-20b) | Bound the entire formatted input and verify that the generated token cap covers reasoning. Check the approved account tier and rate version. |
| [Gemini Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite) | Verify the combined ceiling for billable answer and thinking tokens. Compare [usage metadata](https://ai.google.dev/api/generate-content) against the recorded reservation. |

Check the active [Groq organization limits](https://console.groq.com/docs/rate-limits) and [Gemini project limits](https://ai.google.dev/gemini-api/docs/rate-limits) for the intended accounts before enabling either route.

Neither route has been verified with live credentials. Disable paid dispatch when a ceiling cannot be established. Test each route separately with synthetic data before testing a timeout before first output. Preserve the original hold when usage is unknown. Reserve independently for one allowed backup. A simulator cannot certify either live route.
