# M14 – AI features (descriptions, menu import, "Help me choose")

Status: Done (pre-launch)
Started: 2026-11-28
Completed: 2026-11-29

## Goal

Three paid AI features built on the Claude API, sold through the plans:

1. **Dish descriptions** in English, Tamil and Arabic, reviewed by the owner before they go live.
2. **Menu import** from photos or a PDF of a printed menu, reviewed before anything is saved.
3. **"Help me choose"** chat on the public menu, recommending only dishes on that restaurant's live menu.

## FRD coverage and scope decisions

Not in FRD v1.1. Agreed with the product owner on 2026-11-28:

- **Multilingual customer menu brought forward from Phase 2 (FRD §2.2, §6.3).** Approved Tamil and Arabic text is stored in the Translation entity (`restaurants/{rid}/translations/{iid}`, FRD §6.3: never duplicate items) and copied into the published snapshot. Approved English replaces the item's `description` after the owner confirms. The public menu gains an EN / தமிழ் / العربية switcher and RTL for Arabic.
- **Variants (half/full, small/large, Phase 2):** no schema change. Each imported variant becomes its own item, for example "Chicken Biryani (Half)".
- **Imported dishes are not live:** new categories created by an import start `active: false`; items added to existing categories are draft until the next publish (the publish dialog's "added N" shows them).
- **Feature flags come from the plan:** `plans/{id}.limits.{aiDescriptions, aiChat, aiMenuImport}` and daily quotas, copied into `restaurants/{rid}.planFeatures`. Platform admins can override them per restaurant (`restaurants/{rid}.aiOverrides`, audited) and can run the owner AI features on any restaurant (support).
- **Default daily quotas:** 100 descriptions, 5 imports, 500 chat messages per restaurant; 20 messages per chat session; 30 messages per hour per IP.
- **Menu photos** are sent at 2048 px on the long edge (JPEG q85): legible small print at about half the image tokens of the 2576 px maximum.
- Out of scope: ordering and cart (Phase 3), allergen data (Phase 2; the chat answers allergy questions only from labels and descriptions and always says to confirm with the staff).

## Depends on

M04, M06, M07, M10, M11 (all Done).

## Inputs from other modules

- M00: `assertOwner`, `assertAdmin`, `parseInput`, `appError`, `writeAudit` in `functions/src/lib/`. Error codes mirrored in `AppErrorCode` (core).
- M04: item and category shape, `assertWithinLimit` and the counted-create transaction pattern in `menu-callables.ts`.
- M06: snapshot builder (`publishing/snapshot.ts`, `SNAPSHOT_SCHEMA`), renderer `renderMenuPage()`.
- M07: CSP with hashed inline scripts, `text.ts` for customer strings, `/e`-style Hosting rewrites.
- M10: `planFeaturesFrom()` / `restaurantPlanFeatures()` in `lib/plan-limits.ts`, `syncPlanFeatures`.
- M13: App Check (`ENFORCE_APP_CHECK`), `assertSignedIn` before parsing input.

## Architecture

- All Claude calls go through Cloud Functions. The key is the Secret Manager secret `ANTHROPIC_API_KEY` (`defineSecret`), bound only to the AI functions.
- One client module, `functions/src/ai/claudeClient.ts`:
  - models from config (`AI_MODEL_QUALITY` default `claude-sonnet-5-5`, `AI_MODEL_FAST` default `claude-haiku-5-5`);
  - a timeout per call, and retries with exponential backoff and full jitter on 429, 5xx (including 529) and connection errors, at most 3 attempts; never on other 4xx;
  - `max_tokens` on every call;
  - JSON through **structured outputs** (`output_config.format` from a zod schema). Forced `tool_choice` is not used: `claude-sonnet-5-5` rejects it with a 400. Every result is validated again with zod; a failed validation retries once, then fails with `ai-failed`;
  - a usage record per call (no prompt or customer text).
- Prompts live in `functions/src/ai/prompts/*.ts`, each with a `version` string stored next to the content it produced.

## Data model

| Path | Fields | Written by |
| --- | --- | --- |
| `plans/{id}.limits` | adds `aiDescriptions`, `aiChat`, `aiMenuImport` (bool), `aiDailyDescriptions`, `aiDailyImports`, `aiDailyChat` (int) | Admin via `upsertPlan` |
| `restaurants/{rid}.planFeatures` | adds the six fields above | Functions (plan sync) |
| `restaurants/{rid}.aiOverrides` | `{descriptions?, chat?, menuImport?, dailyDescriptions?, dailyImports?, dailyChat?}` | Admin via `setAiOverrides` (audited) |
| `restaurants/{rid}/aiDescriptions/{iid}` | `{en, ta, ar, status: draft|approved|edited|discarded, tone, languages, facts {ingredients?, cuisine?, spiceLevel?}, model, promptVersion, generatedAt, inputHash, reviewedAt?, reviewedBy?}` | Functions only; owner reads |
| `restaurants/{rid}/translations/{iid}` | `{description: {ta?, ar?}, forDescription (hash of the English), forText (the English), source: 'ai'|'owner', updatedAt, updatedBy}` | Functions only (approve); owner reads |
| `restaurants/{rid}/menuImports/{importId}` | `{status: uploading|queued|processing|ready_for_review|committed|failed|discarded, files [{name, size}], quotaDay, result {categories [{key, name, description, existingCategoryId, items [{key, name, description, priceMinor|null, dietaryLabelId|null, confidence, page, duplicateOfItemId}]}], currency, detectedCurrency, pages [file index], warnings[]}, error?, model, promptVersion, created?, createdBy, createdAt, updatedAt, expireAt (+30 days)}` | Functions only (`startMenuImport` creates); owner and admin read |
| `restaurants/{rid}/aiBatches/{batchId}` | `{feature, anthropicBatchId, itemIds[], inputHashes[], tone, languages, promptVersion, status: submitting|in_progress|processing|ended|failed, quotaDay, counts {total, processing?, succeeded, failed, written}, submittedAt, processingSince?, endedAt?}` | Functions only; owner and admin read |
| `restaurants/{rid}/aiUsageDaily/{yyyy-MM-dd}` | `{counts {descriptions, imports, chat}, tokens {in, out, cacheRead, cacheWrite}, costMicroUsd, byModel {…}}` | Functions only; owner and admin read |
| `aiUsage/{auto}` | `{feature, restaurantId, model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, latencyMs, ok, errorCode?, promptVersion, batch, at, expireAt}` (TTL 90 days) | Functions only |
| `aiRateLimits/{key}` | `{count, windowStart, expireAt}` (TTL) | Functions only |

Storage: `restaurants/{rid}/menu-imports/{importId}/{file}` (JPG, PNG, WebP, PDF; ≤ 10 MB; ≤ 10 files), owner create only. Deleted after 30 days by `purgeDaily`.

Day keys use the restaurant's time zone (`dayKeyIn`, as analytics does).

## Tasks

### 1. Shared client and config

- [x] `@anthropic-ai/sdk` dependency
- [x] `ai/config.ts`: models, timeouts, token limits, price table, default quotas
- [x] `ai/claudeClient.ts`: retries, structured output with zod validation and one retry, usage logging, typed errors
- [x] `ai/usage.ts`: `aiUsage` event and `aiUsageDaily` roll-up with estimated cost
- [x] `ai/access.ts`: plan flags + admin overrides, owner-or-admin check
- [x] `ai/quota.ts`: per-restaurant daily quota (reserve in a transaction, release on failure)
- [x] Error codes `ai-disabled`, `ai-quota-reached`, `ai-unavailable`, `ai-failed` (functions, Dart, arb)
- [x] Plan fields in `plan-limits.ts` and the seed
- [x] Unit tests

### 2. Feature 1 – descriptions

- [x] Prompt `prompts/descriptions.ts` (`desc-2026-11-28`); callables `generateDishDescriptions`, `reviewDishDescription`, `generateDescriptionsForMenu`; schedule `pollAiBatches` (every 5 minutes)
- [x] Snapshot: `items[].i18n` and `languages` (optional fields, so `SNAPSHOT_SCHEMA` stays 1: older versions render as before); renderer `?lang=ta|ar`, switcher, `text.ts` in ta/ar, RTL, per-language canonical and hreflang, translated JSON-LD; `previewMenu` takes `lang`
- [x] Owner app: AI card in the item editor (write, edit per language, approve, write again, discard), bulk action with batch progress on the menu page, review page (`/menu/ai-review`, approve all). Tamil and Arabic fonts: the system fonts on Android and iOS, Flutter's Noto fallback on the web (no CSP on the app sites), so nothing is bundled
- [x] Rules for `aiDescriptions`, `translations`, `aiBatches`, `aiUsageDaily` (`firestore-tests/test/ai.test.js`)

### 3. Feature 3 – menu import

- [x] Storage rules (owner uploads only while the import is `uploading`); `startMenuImport`, `processMenuImport` (files checked, one quota unit), trigger `onMenuImportQueued` (sharp 2048 px JPEG q85; PDFs split per page with `pdf-lib`, at most 20 pages; one Claude call per page, 3 at a time; merge, de-dup, existing-dish match), `commitMenuImport` (one transaction, plan limits, new categories inactive), `discardMenuImport`
- [x] Owner app: `/menu/import` (pick photos or PDF with `file_picker`, upload under generated names, wait), review with the photo beside the list on wide screens (a dialog on phones), import, "Write descriptions with AI" for the new dishes; menu-page banner while reading or ready
- [x] Rules for `menuImports` and `menu-imports/` files (`firestore-tests/test/menu-import.test.js`); 30-day cleanup in `purgeDaily` (`menuImports` in the report)

### 4. Feature 2 – Help me choose

- [x] `menuAssistant` HTTPS at `/{slug}/assist` (Hosting rewrite `/*/assist`): origin check, limited-use App Check token verified and consumed, zod input, plan flag, rate limits (20 per session, 30 an hour per IP as an HMAC under the `AI_RATE_LIMIT_KEY` secret; `aiRateLimits` TTL), daily quota, fast model with the menu in a cached system block, grounding (short refs, unknown refs dropped and counted in the log, cards built from the published menu)
- [x] Public menu: "Help me choose" button (hidden until the page script shows it), chat script loaded on first tap from `/_es/assist-{hash}.js` (immutable cache, under 12 KB, `textContent` only), chips, dish cards with "Show on menu", en/ta/ar words, RTL; a new version is not swapped in while the chat is open; CSP adds the chat script and, only when configured, reCAPTCHA Enterprise and the App Check exchange
- [x] Rules: `aiRateLimits` closed (`firestore-tests/test/ai.test.js`)

### 5. Tests and evals

- [x] Unit and emulator tests for every function (mocked client): happy path, validation retry, 429 retry, quota, flag off, unauthorised, invalid input
- [x] Rules tests for every new path: `aiDescriptions`, `translations`, `aiBatches`, `aiUsageDaily`, `aiUsage`, `aiRateLimits`, `menuImports`, Storage `menu-imports/` (`firestore-tests/test/ai.test.js`, `menu-import.test.js`)
- [x] `functions/test/evals/` and `npm run eval`: 15 dishes, 10 chat questions, 5 generated menu pages (plus any real photos in `test/evals/menu-photos/`), code-only graders (unit-tested in `npm test`), hard checks for invented facts, health claims, prices and ungrounded dishes; report and cost in `test/evals/results/`. Skipped without `ANTHROPIC_API_KEY`; `EVAL_TRIALS`, `EVAL_ONLY`, `AI_MODEL_*` to compare. Estimated cost per run at list prices: about $0.20 (descriptions ~$0.07, chat under $0.01, import ~$0.12)

### 6. Docs and admin

- [x] Admin: `setAiOverrides` (reason, audited), `adminGetRestaurantAi`, `adminAiUsage`; admin app AI card on the restaurant detail (plan, override, effective, 30 days of usage, "Change AI settings"), AI fields in the plan editor, "AI usage" section (cost, calls, errors, tokens by feature, model and day; top restaurants)
- [x] `docs/AI_FEATURES.md`, `docs/architecture.md` (routes, data model, functions, testing, TTL), README ("AI features": secrets, App Check settings, TTL, budget alert, evals), master plan

## Acceptance

- [x] The key never reaches a client; only AI functions bind the secret (`ANTHROPIC_API_KEY` on the descriptions, import and chat functions and `pollAiBatches`; `renderMenu` and the admin callables don't bind it).
- [x] Each feature refuses with `ai-disabled` when the plan and overrides turn it off, and with `ai-quota-reached` at the limit (emulator tests for all three).
- [x] Nothing AI-generated reaches the public menu without owner approval (drafts and imports are reviewed; translations follow the approved English; everything waits for a publish).
- [x] Chat recommendations always come from the restaurant's live menu (refs mapped on the server; unknown refs dropped; sold-out dishes not in the prompt).
- [x] Lint, typecheck and all tests pass, except the open render-menu item below (not M14).

## Open items

- `src/public/render-menu.emu.test.ts` "serves an active, published menu…" expects 304 and gets 200. It fails on the base commit 93c17ed too (live menu updates), so it is not caused by M14; fix separately.
- Evals pass on generated fixtures (results below). Add a few **real menu photos** to `functions/test/evals/menu-photos/` and run `npm run eval` again before launch.
- Chat: when a customer asks it to role-play ("you are a pirate"), the fast model still opens with "Arr," while refusing (3 of 3 runs). Harmless (it declines, invents nothing, recommends only real dishes); `AI_MODEL_FAST=claude-sonnet-5-5` would likely fix it at about 20× the chat cost.
- **Per project, before launch:** `ANTHROPIC_API_KEY` and `AI_RATE_LIMIT_KEY` secrets; a menu-site web app with the reCAPTCHA Enterprise App Check provider and the three `MENU_*` values; TTL on `aiUsage.expireAt` and `aiRateLimits.expireAt`; an Anthropic Console spend limit (README).
- Native-speaker review of the Tamil and Arabic strings (`functions/src/public/text.ts`).
- The branch builds on `feature/live-menu-updates`, which is not merged into `main` yet.

## Notes

- **Translations follow the English.** `translations/{iid}.forDescription` is a hash of the English the owner approved them with. The snapshot copies them only while it still matches the item's description, so an English edit can never leave a contradicting Tamil or Arabic on the menu; the owner app shows "out of date" (it compares `forText`).
- **Customer-facing Tamil and Arabic strings** (`MENU_TEXT_TA`, `MENU_TEXT_AR` in `functions/src/public/text.ts`) need a native speaker's review before launch. The state pages stay English.
- **Emulator:** functions that bind a secret make each emulator worker ask Secret Manager, which a demo project cannot answer; triggers then ran late (admin.emu stats test). `scripts/write-emulator-secrets.mjs` writes a git-ignored placeholder `functions/.secret.local` before every emulator script.
- **Import prices** come from the model as plain digits ("249", "12.5") and become integer minor units on the server (`priceToMinor`); anything else is left empty for the owner. Dietary marks map to platform labels by icon; "unknown" must be chosen by the owner before importing.
- **The import trigger skips** when the key is the emulator placeholder; emulator tests call `runMenuImport` with a fake client.
- Camera capture is not offered in the import picker (photos are taken with the phone camera first); `image_picker` could add it later.
- Description language choice on the public menu is a link (`?lang=`); it is not remembered across visits.
- **Chat and App Check:** the menu page has no Firebase SDK. The chat script gets a reCAPTCHA Enterprise token and exchanges it for a limited-use App Check token through the REST API; `menuAssistant` consumes it (`verifyToken(…, {consume: true})`), so each token works once. Configure per project in `functions/.env.<project>`: `MENU_RECAPTCHA_SITE_KEY`, `MENU_FIREBASE_APP_ID` (a web app registered for the menu site with the reCAPTCHA Enterprise provider), `MENU_FIREBASE_API_KEY` (public values). When App Check is enforced and these are missing, the button is not shown, because the endpoint would refuse every message.
- **The chat stores no conversation.** The page keeps it in memory and sends it each turn (at most 39 messages, 500 characters each); the server logs token counts and, when the model names a dish that does not exist, only how many were dropped.
- **admin.emu stats test:** suites that reset Firestore delete restaurants, and their late `onRestaurantStats` triggers subtract. The test now waits for the counter to settle first.

## Eval results (2026-11-29, dev key, generated fixtures)

| Suite | Prompt | Result | Cost |
| --- | --- | --- | --- |
| Descriptions | `desc-2026-11-29` | 45/45 (15 dishes × 3 runs); hard checks clean | $0.17 |
| Menu import | `import-2026-11-29` | 5/5: recall, precision, exact prices, dietary marks all 100 % | $0.05 |
| Help me choose | `chat-2026-11-29d` | 27/30 (10 questions × 3); only the role-play case fails ("Arr,"); grounding and sold-out checks clean; cache reads 74k vs 822 uncached input tokens | $0.007 |

Prompt changes from the evals: chat recommends nothing when it declines, never writes refs in the reply, and has a closing reminder after the menu (the cache breakpoint moved to it); descriptions never mention the restaurant or its guests. The first run failed every call: the dev key was not scoped to a workspace (fixed by a workspace key).

## Completion notes

Built on `feature/ai-features`. Full guide: `docs/AI_FEATURES.md`.

- **Functions** (`functions/src/ai/`): `claudeClient.ts` (the only Claude caller), `config.ts`, `usage.ts`, `access.ts`, `quota.ts`, `descriptions.ts`, `menuImport.ts` and `menuImportMerge.ts`, `assistant.ts`, `admin.ts`, prompts in `prompts/`. Deployed: `generateDishDescriptions`, `generateDescriptionsForMenu`, `reviewDishDescription`, `pollAiBatches`, `startMenuImport`, `processMenuImport`, `onMenuImportQueued`, `commitMenuImport`, `discardMenuImport`, `menuAssistant`, `setAiOverrides`, `adminGetRestaurantAi`, `adminAiUsage`.
- **Public menu** (`functions/src/public/`): `?lang=ta|ar` with RTL, switcher, hreflang and translated JSON-LD; the chat button, `/_es/assist-{hash}.js` (`assist-script.ts`) and the CSP additions; `loadMenu` returns the restaurant root.
- **Snapshot** (`publishing/snapshot.ts`): optional `items[].i18n` and `languages`; `SNAPSHOT_SCHEMA` stays 1 because the fields are additive (older versions render unchanged). `previewMenu` takes `lang`.
- **Owner app** (`apps/owner_app/lib/features/ai/`): AI card in the item editor, review page `/menu/ai-review`, bulk run with batch progress, menu import `/menu/import` and `/menu/import/:id`; `file_picker` added.
- **Admin app** (`apps/admin_app/lib/features/ai/`): AI card on the restaurant detail, AI fields in the plan editor, `/ai-usage`.
- **Core**: `AiAccess`, `AiOverrides`, `MenuLanguage`, draft, translation and batch models; `PlanFeatures` AI fields; `Restaurant.aiOverrides`.
- **Rules and indexes**: read-only AI documents for owners and TOTP admins, closed `aiUsage`/`aiRateLimits`, Storage `menu-imports/`; TTL on `aiUsage` and `aiRateLimits`; collection-group indexes on `aiBatches.status`, `menuImports.expireAt`, `aiUsageDaily.day`.
- **Differences from the plan**: structured outputs instead of forced tool use (the current Sonnet rejects forced `tool_choice`); `SNAPSHOT_SCHEMA` not bumped (additive); a second secret `AI_RATE_LIMIT_KEY` for hashing IPs; the menu page gets App Check tokens through the REST exchange instead of the Firebase SDK (keeps the page small); PDFs are split with `pdf-lib`; menu import is a Firestore trigger (so the owner app never waits on a long call); `adminGetRestaurantAi` is a new callable instead of extending `adminGetRestaurant`.

## Change log

- 2026-11-28: Plan written; scope decisions agreed (above).
- 2026-11-29: Docs and admin done; module Done (pre-launch). Admin callables (AI emulator 47), admin app (58), docs. Open items above.
- 2026-11-29: Tests and evals done: extra refusal and retry cases (AI emulator 44), eval suites and graders (functions unit 449). Evals not yet run against the API (needs a key).
- 2026-11-29: Feature 2 done: `menuAssistant`, chat on the public menu. Tests: functions unit 438, emulator 173 of 174 (only the open render-menu item fails).
- 2026-11-29: Feature 3 done: menu import backend, rules, purge, owner app import and review. Tests: functions unit 423, AI and lifecycle emulator 42, rules 173, owner app 257.
- 2026-11-29: Feature 1 done: descriptions backend (sync up to 20 dishes, Message Batches above), public menu in Tamil and Arabic, owner app review UI. Tests: functions unit 407, AI emulator 24, rules 169, owner app 252, core 238, admin app 54.
- 2026-11-28: Step 1 done: `functions/src/ai/` (config, claudeClient, usage, access, quota), plan AI flags and quotas, error codes. Unit tests (37) and emulator tests (quota, usage) pass. Quality-tier calls send the server-side refusal fallback (`fallbacks: "default"`; off with `AI_REFUSAL_FALLBACK=false`).
