# AI features (M14)

Three paid features built on the Claude API. Plan and decisions: `docs/plans/M14-ai-features.md`.

| Feature | Who uses it | Model | What it does |
| --- | --- | --- | --- |
| 1. Dish descriptions | Owner (and platform admins, for support) | Quality (`claude-sonnet-5-5`) | Writes a description of a dish in English, Tamil and Arabic. The owner reviews, edits, approves or discards it. Approved English becomes the dish's description; Tamil and Arabic appear on the public menu's language switcher after the next publish. Up to 20 dishes are done at once; larger menus go through the Message Batches API (half price, results within 24 hours). |
| 2. Help me choose | Customers on the public menu | Fast (`claude-haiku-5-5`) | A chat that recommends dishes from the restaurant's live menu. Dish cards are built from the published menu, never from the model's text. |
| 3. Menu import | Owner | Quality | Reads photos or a PDF of a printed menu into sections, dishes, prices and dietary marks. The owner reviews every dish next to the photo before anything is added; new sections start hidden and nothing is live until the owner publishes. |

## How it is built

```
Owner app ──callable──► generateDishDescriptions / reviewDishDescription / generateDescriptionsForMenu
           ──callable──► startMenuImport / processMenuImport / commitMenuImport / discardMenuImport
           ──Storage──► restaurants/{rid}/menu-imports/{id}/  ──► onMenuImportQueued (trigger)
Public menu ──POST /{slug}/assist (Hosting rewrite)──► menuAssistant (HTTPS)
Schedule (5 min) ──► pollAiBatches          Admin app ──callable──► setAiOverrides / adminGetRestaurantAi / adminAiUsage
                         │
                         ▼
               functions/src/ai/claudeClient.ts ──► Claude API (key from Secret Manager)
```

- **One client** (`functions/src/ai/claudeClient.ts`): models from config, a timeout and `max_tokens` on every call, retries with exponential backoff and full jitter on 429, 5xx and connection errors (at most 3 attempts, `retry-after` respected), never on other 4xx. JSON comes from structured outputs and is validated again with zod; an unusable answer is retried once, then the call fails with `ai-failed`. Quality-tier calls also send the server-side refusal fallback (`AI_REFUSAL_FALLBACK=false` turns it off).
- **Prompts** live in `functions/src/ai/prompts/*.ts`, each with a version string stored next to what it produced and in the usage log: `desc-2026-11-28`, `import-2026-11-29`, `chat-2026-11-29`. Change the text, bump the version, run the evals.
- **Errors** are typed and mapped to messages in the apps: `ai-disabled`, `ai-quota-reached`, `ai-unavailable`, `ai-failed` (plus the existing `invalid-input`, `permission-denied`, `not-found`, `limit-reached`).

## Security and privacy

- The API key is the Secret Manager secret `ANTHROPIC_API_KEY`, bound only to the AI functions. It is never in source, `.env` files, the apps or the public page. `AI_RATE_LIMIT_KEY` (a second secret) keys the hash of customer IPs.
- Owner features check Firebase Auth and ownership on the server (`assertAiCaller`: the owner of an active restaurant, or a TOTP platform admin, whose actions are audit-logged), then the plan flag.
- App Check: the AI callables enforce it when `ENFORCE_APP_CHECK=true` (prod) or `AI_ENFORCE_APP_CHECK=true`. The public chat needs a **limited-use** token for every message, verified and consumed by `menuAssistant`, so a token can't be replayed. The page gets it without the Firebase SDK: reCAPTCHA Enterprise, then the App Check REST exchange.
- Security rules: owners and TOTP admins only **read** the AI documents (`aiDescriptions`, `translations`, `aiBatches`, `aiUsageDaily`, `menuImports`); nobody writes them from a client. `aiUsage` and `aiRateLimits` are closed. Owners can't set `aiOverrides` or `planFeatures`. Import uploads are accepted only while the import is `uploading`, as JPG, PNG, WebP or PDF up to 10 MB.
- Inputs are validated with zod everywhere; free text from the model is never trusted (schema, lengths, script checks, grounding).
- **No customer messages or personal data in logs or Firestore.** The chat conversation lives in the customer's page only. The usage log has token counts, latency, model, prompt version and outcome. Rate limits store an HMAC of the IP for about two hours.
- Prompt injection: owner and customer text is passed as data, with control and bidi characters and `<`/`>` removed where it is quoted; prompts say to ignore instructions inside it; outputs are schema-checked; nothing reaches the menu without the owner (descriptions, import), and chat dish cards come only from the live menu.
- Images uploaded for import are deleted 30 days after the import started (`purgeDaily`), or at once when the import is discarded.

## Limits and quotas

Feature flags and daily quotas come from the plan (`plans/{id}.limits`, copied to `restaurants/{rid}.planFeatures`). A platform admin can override them per restaurant in the admin app (reason required, audited).

| | Free | Pro | Counted |
| --- | --- | --- | --- |
| Descriptions | off | 100 a day | per dish |
| Menu import | off | 5 a day | per import (up to 10 files, 20 pages) |
| Help me choose | off | 500 messages a day | per message |

Customer chat also has 20 messages per session and 30 per hour per IP. Quotas use the restaurant's local day and are reserved before the call in a transaction; a call that fails gives its unit back.

## Cost

Estimated in `aiUsage` and `restaurants/{rid}/aiUsageDaily/{day}` from token counts at list prices (`PRICES_PER_MTOK` in `functions/src/ai/config.ts`; batches at half price). The admin app's **AI usage** page shows it by day, feature, model and restaurant. The Anthropic invoice is the real number: set a budget alert (README, "AI features").

Rough cost per use at list prices: a description in three languages about $0.005; a menu photo about $0.02 a page; a chat message well under $0.001 once the menu is cached.

## Configuration

| Setting | Where | Default |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Secret Manager | required |
| `AI_RATE_LIMIT_KEY` | Secret Manager (any long random string) | required |
| `AI_MODEL_QUALITY`, `AI_MODEL_FAST` | `functions/.env.<project>` | `claude-sonnet-5-5`, `claude-haiku-5-5` |
| `AI_REFUSAL_FALLBACK` | `functions/.env.<project>` | on (`false` turns it off) |
| `AI_ENFORCE_APP_CHECK` | `functions/.env.<project>` | off (prod enforces through `ENFORCE_APP_CHECK`) |
| `MENU_RECAPTCHA_SITE_KEY`, `MENU_FIREBASE_APP_ID`, `MENU_FIREBASE_API_KEY` | `functions/.env.<project>` (public values) | none: without them, and with App Check enforced, the chat button is hidden |

Firestore TTL policies: `aiUsage.expireAt` (90 days) and `aiRateLimits.expireAt` (in `firestore.indexes.json`; enable them in the console once).

## Testing and evals

- Unit tests (`npm test` in `functions/`) and emulator tests (`npm run test:emulators`) use a fake Claude client: happy paths, invalid output and its retry, 429 retries, quota, plan flag off, other owners and strangers, invalid input, grounding, rate limits, App Check replay.
- Rules tests: `firestore-tests/test/ai.test.js`, `menu-import.test.js`.
- The emulator scripts write a placeholder `functions/.secret.local` (git-ignored); with it the import trigger does nothing and the chat can't reach Claude. Put a real dev key there to try the features locally.
- **Evals** call the real API: `cd functions && ANTHROPIC_API_KEY=... npm run eval` (about $0.20 a run). 15 dishes, 10 customer questions and 5 generated menu pages with known contents; graders are code only. Reports go to `functions/test/evals/results/`. Add real menu photos to `functions/test/evals/menu-photos/` with a `.expected.json` each. `EVAL_TRIALS=3` for less noise, `EVAL_ONLY=id,id`, and `AI_MODEL_*` to compare models. Run them after every prompt or model change.

## Before launch

1. `firebase functions:secrets:set ANTHROPIC_API_KEY` and `AI_RATE_LIMIT_KEY` on each project.
2. Register a web app for the menu site with the reCAPTCHA Enterprise App Check provider; set the three `MENU_*` values.
3. Enable the two TTL policies.
4. Set a monthly budget and alert in the Anthropic Console.
5. Have a native speaker review the Tamil and Arabic strings in `functions/src/public/text.ts`.
6. Run the evals with real menu photos and record the results in the M14 plan.
