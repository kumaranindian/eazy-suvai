# EazySuvai MVP – Master plan

The MVP is built in 14 modules, M00 to M13, in the order below. Each module has its own plan file in this folder and an implementation prompt in `docs/prompts/module-prompts.md`.

**Update rule:** when a module changes status, update its row here and its own plan file in the same commit (see `AGENTS.md`, "Updating the plan when a module is done").

Status values: `Not started` · `In progress` · `Blocked` · `Done`

## Module tracker

| # | Module | Plan file | Depends on | Status | Started | Completed | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M00 | Foundation and project setup | `M00-foundation.md` | – | Done | 2026-11-14 | 2026-11-14 | Workspace, core, shells, rules, functions lib, CI. Open: prod project; dev Android/iOS options, Hosting sites and TTL. (Dev `eazy-suvai-dev` web connected; CI green on GitHub.) |
| M01 | Authentication and accounts | `M01-authentication.md` | M00 | Done | 2026-11-14 | 2026-11-14 | Sign-up, verify, login, reset, claims, guards, cleanup, admin TOTP. Open: Identity Platform TOTP on a real project (approval), auth project settings, FR-091 24 h link expiry. |
| M02 | Media management | `M02-media.md` | M00 | Done | 2026-11-14 | 2026-11-14 | Storage rules, `processImage` (sharp: magic bytes, minimum sizes, EXIF strip, WebP 320/640/1280), `ImagePickerField`, `ResponsiveImage`, upload with progress and cancel; web verified end to end. Open: Android/iOS device run, real-bucket setup (CORS, cross-service rules, Blaze). |
| M03 | Restaurant onboarding and profile | `M03-restaurant-profile.md` | M01, M02 | Done | 2026-11-14 | 2026-11-14 | Setup wizard, dashboard checklist, profile with autosave and live preview, opening hours, currency/time zone (FR-103), `changeSlug`, `onRestaurantUpdated`, rules whitelist with value checks; Chrome end to end. Open: device runs, slug-change rate limit (decision). |
| M04 | Menu management (categories and items) | `M04-menu-management.md` | M03 | Done | 2026-11-14 | 2026-11-14 | Callables (create, delete, move, restore; plan limits in a transaction), triggers (counts, `draftUpdatedAt`, `live/availability`), rules whitelist, price field in minor units, labels/tags seed, menu manager at 1/2/3 panes, Recently deleted; Chrome end to end. Open: device runs, seed labels on real projects. |
| M05 | Menu customization (themes) | `M05-customization.md` | M03 | Done | 2026-11-14 | 2026-11-14 | Shared WCAG contrast + `resolveTheme` (Dart and TS, one test-case file), 6 seed themes (2 Free) and fonts, rules for `themes`/`config/platform`/theme draft, gallery and editor with live phone/desktop preview and autosave; Chrome end to end. Open: premium lock (M10), device runs, seed real projects. |
| M06 | Preview, publishing and versions | `M06-publishing.md` | M04, M05 | Done | 2026-11-15 | 2026-11-15 | Pure snapshot builder + diff + validation (stable problem codes), `publishMenu` (dry run; one transaction: version, pointer, availability reset, prune to 10, audit), `rollbackMenu`, `discardDraft`, `previewMenu` with the first public renderer; publish bar, dialog, preview (iframe / web view) and version history; Chrome end to end. Open: device runs of the web view, M07 owns SEO and account states. |
| M07 | Public digital menu | `M07-public-menu.md` | M06 | Done | 2026-11-15 | 2026-11-15 | `renderMenu` behind Hosting `menu`: slug / old-slug 301 / `/q/` 302 / sitemap, FR-099 states, SEO + JSON-LD, lightbox and category script (3.4 KB), ETag, CSP, gzip; Lighthouse LCP 1.4–1.6 s, 47 KB, a11y 100; layouts checked at 360/768/1280. Open: real phones (AC-009), deploy and CDN check. |
| M08 | QR codes and sharing | `M08-qr-sharing.md` | M07 | Done | 2026-11-15 | 2026-11-15 | QR & share screen (3 widths): ≥ 1024 px PNG of `/q/{code}`, logo (level H) only after a zxing2 decode check, else plain with the reason; A4 poster and A6 card PDFs with preview; web download / mobile share sheet; copy, WhatsApp, Web Share. Open: scans on real phones (AC-010), WhatsApp preview on the deployed site (AC-014). |
| M09 | Analytics | `M09-analytics.md` | M07 | Done | 2026-11-15 | 2026-11-15 | Cookieless 0.4 KB beacon (30-min view dedup in sessionStorage), `collectEvent` at `POST /e` (bots, schema, rate limit, live ids; daily aggregates in the restaurant's zone, raw events with 90-day TTL, `stats/platform`), rules, owner Analytics section (7/30/custom by plan, tiles, chart, top lists, monthly). Open: TTL check and phone check after deploy. |
| M10 | Subscriptions and plan limits | `M10-subscriptions.md` | M04, M11 (plans screen) | Done | 2026-11-15 | 2026-11-15 | Seeded plans, `planFeatures` on restaurants, upgrade request → offline payment → activate (audited), `subscriptionDaily` (14/7/1 reminders, grace, downgrade), `applyPlanLimits` (hide last first, publish from live), owner plan page, banners, over-limit manager, gates (premium themes, QR logo, analytics, footer), admin Upgrades queue. Open: Trigger Email + SMTP. Pro prices set 2026-11-15. |
| M11 | Platform administration | `M11-platform-admin.md` | M01, M03 | Done | 2026-11-15 | 2026-11-15 | Admin callables (status with reasons, revocation and `accountStatus`; search, detail, plans, labels, tags, themes, config, announcement, admin roles), `stats/platform` trigger + recompute, indexes; admin app dashboard, restaurants, detail, editors, settings (read-only < 600 px); owner announcement and blocked notice. Open: Identity Platform TOTP, deploy indexes. |
| M12 | Audit, account lifecycle and data retention | `M12-lifecycle.md` | M10, M11 | Done | 2026-11-15 | 2026-11-15 | `exportMenu` (JSON/CSV), `requestAccountDeletion`, `purgeDaily` (soft-deleted 30 d, tenant purge 90 d with tombstone, payments archived 8 y, slugs held 12 m, audit anonymised, orphan images), TTL on audit logs, admin Audit log viewer, owner Account page and delete flow; audit coverage listed. Open: legal review, TTL/scheduler on real projects. |
| M13 | Hardening, acceptance and launch | `M13-launch.md` | All | Done (pre-launch) | 2026-11-15 | 2026-11-15 | AC-001..030 pass (AC-009/010/014 also need devices); e2e journey + callable security sweep; owner/admin route sweeps (widths, 200 % text, RTL, a11y); App Check, Crashlytics; Lighthouse 3 menus, load test, 5–10× faster render; ops scripts for backups, restore test, monitoring, auth; legal pages; FRD §13 metrics. Open: real-project steps in `docs/launch/runbook.md`, legal review, stores. |
| M14 | AI features (descriptions, menu import, Help me choose) | `M14-ai-features.md` | M04, M06, M07, M10, M11 | Done (pre-launch) | 2026-11-28 | 2026-11-29 | Claude API through Functions only (`functions/src/ai/`, `docs/AI_FEATURES.md`): descriptions in en/ta/ar with owner review (Message Batches over 20 dishes), menu import from photos/PDF with review, grounded "Help me choose" chat with limited-use App Check; Tamil/Arabic public menu with RTL; plan flags, quotas and admin overrides; usage and cost in the admin app; evals (`npm run eval`). Open: run evals with a key, secrets and App Check setup per project, native review of ta/ar strings. |
| M15 | Smart import, restaurant tags, AI dish illustrations | `M15-smart-import-tags-illustrations.md` | M14 | Done (pre-launch) | 2026-11-29 | 2026-11-29 | Import sorts dishes into logical categories and proposes tags; restaurant-owned tags (`restaurants/{rid}/tags`); confirmation before creating; Claude-drawn SVG illustrations (sanitised, rasterised, owner-approved) as AI feature `images`. 2026-11-30: import flow reworked (live step progress, review data table, attention panel and save at the top, Veg / Non-veg split, section mapping, all inline in the shell). Open: run against the real API, evals, tag management screen. |

M10 and M11 can be built in parallel once M04 is done; M10 needs M11's plan-editing screen only for its admin activation screen.

## Suggested order and milestones

| Milestone | Modules | What you can demo |
| --- | --- | --- |
| 1. Owner can sign up | M00, M01, M02, M03 | Register, verify email, log in, fill in the profile, upload a logo |
| 2. Owner can build a menu | M04, M05 | Categories, items, prices, availability, theme |
| 3. Customers can scan | M06, M07, M08 | Publish, open the public menu on a phone, download the QR code |
| 4. Business ready | M09, M10, M11, M12 | Analytics, Free/Pro plans, admin panel, audit and deletion |
| 5. Launch | M13 | All 30 acceptance criteria pass |

## FRD acceptance criteria coverage

| AC | Module | | AC | Module |
| --- | --- | --- | --- | --- |
| AC-001 | M01 | | AC-016 | M11 |
| AC-002 | M03 | | AC-017 | M00 (pattern), every module (tests) |
| AC-003 | M04 | | AC-018 | M10 |
| AC-004 | M04 | | AC-019 | M07 |
| AC-005 | M02 | | AC-020 | – (no ordering) |
| AC-006 | M04, M07 | | AC-021 | M01, M06 |
| AC-007 | M04, M07 | | AC-022 | M06 |
| AC-008 | M07 | | AC-023 | M03, M07 |
| AC-009 | M07, all UI modules | | AC-024 | M07, M11 |
| AC-010 | M08 | | AC-025 | M10 |
| AC-011 | M08 | | AC-026 | M10 |
| AC-012 | M05, M07 | | AC-027 | M04 |
| AC-013 | M06 | | AC-028 | M04 |
| AC-014 | M08 | | AC-029 | M04, M07 |
| AC-015 | M09 | | AC-030 | M10, M11 |

## Cross-module notes

Add a dated line whenever a module changes something another module depends on.

- 2026-11-14 (M00): Cloud Functions run on **Node 22** (not 20). AGENTS.md is updated.
- 2026-11-14 (M00): Shared function helpers are in `functions/src/lib/` (`assertOwner(auth, rid, {db, allowedStatuses})`, `assertAdmin(auth)`, `writeAudit(entry, {transaction|batch})`, `parseInput(schema, data)`, `appError(code, msg)`). Error wire codes in `functions/src/lib/errors.ts` must match `AppErrorCode` in `packages/core/lib/src/errors/app_error.dart`; add new codes to both, with an `.arb` message.
- 2026-11-14 (M00): Call Functions through `regionalFunctions` from `core` (asia-south1). `FirebaseFunctions.instance` defaults to us-central1.
- 2026-11-20 (M03/M07, FRD C-19): New draft field `visibility.unavailableItems` (`VisibleField.unavailableItems` in core; missing = shown). Off hides unavailable items on the public menu and in the M06 preview; on (default) shows them dimmed (FR-043). `VisibleField.isHeaderDetail` excludes it from the header preview. An open menu page updates by itself through `/{slug}/live.json`.
- 2026-11-20 (M07/M11): `config/platform` gains `liveIdleMinutes` (default 30, 1–240) and `liveMaxMinutes` (default 120, 5–720), the open public menu's live-check limits. Edited in the admin Settings page via `updatePlatformConfig`; `renderMenu` reads them on each render (`functions/src/public/live-limits.ts`). The owner app's item-list availability switch shows "Live now, no publish needed" once the menu is published.
- 2026-11-14 (M00): Each app has `router/auth_guard.dart` (`authGuard(ref, state)`, currently returns null) and `Routes` in `router/app_router.dart`. Add sections to the `OwnerSection` / `AdminSection` enums and branches in the `StatefulShellRoute`.
- 2026-11-14 (M00): Both rules files deny everything. Each module opens its own paths and adds tests in `firestore-tests/test/` (node --test). Replace the matching expectations in `baseline.test.js`.
- 2026-11-14 (M00): Normal-size text must use `BrandColors.orangeText` / `greenText` (AA). `#FF7A00` and `#C8650A` are for large text and decoration only. M05/M07 must check restaurant theme colours for contrast (architecture §6).
- 2026-11-14 (M00): Emulator runs use project `demo-eazysuvai` (`--dart-define=USE_EMULATORS=true`). Real dev project is `eazy-suvai-dev` (web options set in both apps); prod is not created yet. See M00 Open items.
- 2026-11-14 (M00): The `menu` Hosting target serves the static placeholder `hosting/menu/`. M07 replaces it with a rewrite of `**` to `renderMenu`.
- 2026-11-14 (M01): **Custom claims:** owners `{role: 'owner', restaurantId: '<rid>'}`; admins `{role: 'platformAdmin'}`. Set only by `completeRegistration` and `functions/scripts/set-admin.mjs` (M11's `setAdminRole` takes over). Apps read them through `AuthSession` (`authSessionProvider` in `core`: `isOwner`, `isAdmin`, `restaurantId`, `signedInWithTotp`).
- 2026-11-14 (M01): **`restaurants/{rid}` at creation:** `name`, `nameLower`, `ownerUid`, `ownerName`, `ownerEmail` (lower case), `ownerMobile` (E.164), `businessType` (`BusinessType.name`), `country` (ISO alpha-2), `currency`, `timezone` (from the country), `contact: {city?}`, `slug`, `qrCode`, `status: 'active'`, `planId: 'free'`, `subscription: {status: 'free', startAt, expiresAt: null, graceEndsAt: null}`, `counts: {categories: 0, items: 0}`, `publishedVersion: null`, `pricesNeedReview: false`, `themeId: null`, `draftUpdatedAt`, `createdAt`. `users/{uid}`: `email`, `displayName`, `mobile`, `role`, `restaurantId`, `createdAt`. `slugs/{slug}`: `{restaurantId, current: true, createdAt}`. `qrCodes/{code}`: `{restaurantId, kind: 'restaurant', createdAt}`; codes are 8 upper-case characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (M07/M08: upper-case `/q/{code}` before the lookup).
- 2026-11-14 (M01): **`plans/free` does not exist yet.** Restaurants point to `planId: 'free'` (`FREE_PLAN_ID` in `functions/src/auth/register.ts`). M10 must create that document with this id.
- 2026-11-14 (M01): **Slug helpers** `slugify`, `isValidSlug`, `slugCandidates` (`functions/src/auth/slug.ts`) and `reservedSlugs(db)` (`register.ts`; reads `config/platform.reservedSlugs`, falls back to `DEFAULT_RESERVED_SLUGS`). M03's `changeSlug` should reuse them. Any existing `slugs` doc (current or old) blocks a slug.
- 2026-11-14 (M01): **Admin MFA is enforced:** rules `isAdmin()` and `assertAdmin()` require `firebase.sign_in_second_factor == 'totp'` (new error code `mfa-required`). On the Functions emulator under a `demo-` project `assertAdmin()` skips the check, and the admin app skips enrolment when `USE_EMULATORS=true`. **The rules never skip it**, so admin screens on the emulators must read data through callables; rules tests use `mfaAdminClaims` from `firestore-tests/test/helpers.js`.
- 2026-11-14 (M01): **Rules opened:** `users/{uid}` (get: the verified user, admins; list: admins) and `restaurants/{rid}` (get: verified owner of an active restaurant via `isOwner(rid)`, admins; list: admins; no client writes yet, M03 adds the owner `update` whitelist). `baseline.test.js` lists opened paths in `OPENED`.
- 2026-11-14 (M01): **Routes:** owner `/sign-in`, `/sign-up`, `/verify-email`, `/forgot-password`, `/finishing-setup`, `/splash`; admin `/sign-in`, `/mfa-setup`, `/splash`. Guards are the pure functions `ownerRedirect` / `adminRedirect` (tested). Account screens use `NoTransitionPage`. Sign-out is an app-bar action in both shells.
- 2026-11-14 (M01): **Shared code in `core`:** `Validators` (email, password ≥ 8, mobile by country → E.164), `Countries` (keep in sync with `functions/src/auth/countries.ts`), `BusinessType`, `AuthLayout`, `AppPasswordField`, `FormMessage`, `CoreLocalizations.messageForError(e)` for any auth or callable error. Widget tests override `authRepositoryProvider` with `FakeAuthRepository` from `package:core/testing.dart`.
- 2026-11-14 (M01): **Error codes added:** `registration-incomplete`, `mfa-required` (functions `errors.ts`, Dart `AppErrorCode`, `core_en.arb`).
- 2026-11-14 (M01): **Tests:** functions emulator tests are `*.emu.test.ts` (`npm run test:emulators`, `tool/check.sh emulators`); the Flutter end-to-end test runs with `tool/integration.sh` (headless Chrome + emulators).
- 2026-11-14 (M02): **Image object** (architecture §4.4), written **only** by `processImage`:
  - `processing`: `{path, status, uploadedAt}`
  - `ready`: `{path, status, contentType, width, height, renditions: {w320, w640, w1280}, uploadedAt}`
  - `rejected`: `{path, status, reason, uploadedAt}`

  `path` and `renditions.*` are Storage paths (`restaurants/{rid}/images/{id}/original.{jpg|png|webp}`, `…/w320.webp`), not URLs. `reason` is `unsupported-type | too-large | too-small | invalid-image | processing-failed`. Fields: `restaurants/{rid}.logo`, `.cover`, `…/categories/{cid}.image`, `…/items/{iid}.image`. **Clients may only set these fields to `null`** (M03/M04 rules whitelists). The target document must exist before the upload. A `ready` write bumps root `draftUpdatedAt` (and item `updatedAt`). Dart: `ImageObject.fromMap(doc['logo'])`.
- 2026-11-14 (M02): **Widgets** (`core`):
  - `ImagePickerField({required purpose, required restaurantId, required targetPath, required label, value, aspectRatio, onUploaded, onRemove, dense = false, enabled = true})`. `ImagePurpose.logo | cover | category | item` sets the minimum size, default aspect (cover 3:1, others 1:1) and field. The parent passes the live field as `value` and does not save uploads itself. Without `onRemove` there is no Remove button.
  - `ResponsiveImage({required image, fit = BoxFit.cover, semanticLabel, placeholderIcon})` picks the smallest rendition ≥ the physical width and shows placeholders for none, processing and rejected. Give it a bounded size.
  - Messages: `CoreLocalizations.imageRejectMessage(reason, purpose)`. Fakes for tests are in `package:core/testing.dart` (`FakeImageFilePicker`, `FakeImageUploader`, `FakeStorageImageResolver`). Override `imageFilePickerProvider`, `imageUploaderProvider` and `storageImageResolverProvider`.
- 2026-11-14 (M02): **Upload contract:** path `restaurants/{rid}/images/{20-char id}/original.{ext}` and custom metadata `{purpose, targetPath, field}`. `storage.rules` and `functions/src/media/policy.ts` both enforce the allow-list; keep them in sync with `ImagePurpose`. Uploads are create-only, and clients can't delete. Old image files are kept (published versions may reference them); M12 purges.
- 2026-11-14 (M02): **Public images (M07):** renditions carry `firebaseStorageDownloadTokens` and `Cache-Control: public, max-age=31536000, immutable`. Storage rules do not allow anonymous reads. Web apps need `storage.cors.json` applied to the bucket.
- 2026-11-14 (M02): **Tooling:** `npm run test:emulators` and `tool/integration.sh` also start the Storage emulator. Rules tests run one file at a time (`--test-concurrency=1`). `pumpOwnerApp(..., overrides: [...])` in the owner app's test helpers. Owner dev page `/dev/media` (non-prod only).
- 2026-11-14 (M03): **Owner writes to `restaurants/{rid}`** go through `validOwnerUpdate()` in `firestore.rules`:
  - the whitelist from architecture §5, plus `setupCompletedAt`;
  - every draft change sets `draftUpdatedAt` to the server time;
  - values are checked.

  The rules are close to their per-request evaluation limit. Add checks inline and sparingly (M05 theme), and keep the "heaviest update" test in `restaurant-profile.test.js` passing.
- 2026-11-14 (M03): **Profile formats** (architecture §4.2):
  - `openingHours` is one string per weekday (`"07:00-11:00,18:00-23:30"`; `""` = closed; absent or `null` = not set), **not** slot maps.
  - `contact` leaves out empty values. `phone` is E.164; `website` and `social.{instagram,facebook,x,youtube,googleMaps}` are https URLs.
  - `visibility.{phone,email,address,hours,social}`: `false` hides the group; a missing flag means shown.
  - New field `setupCompletedAt`.
  - Dart model: `Restaurant.fromMap` and related classes in `core` (`src/restaurant/`).
- 2026-11-14 (M03): **Slugs:**
  - `changeSlug({restaurantId, slug, dryRun?})`, with errors `slug-invalid`, `slug-reserved` and `slug-taken`.
  - Old slugs are kept as `{current: false, replacedAt}`. M07 answers them with a 301 to the current `restaurants/{rid}.slug`.
  - Audit action `restaurant.changeSlug`.
  - `onRestaurantUpdated` sets `pricesNeedReview` when the currency changes after a publish (M06 clears it) and keeps `nameLower` in sync (M11 search).
- 2026-11-14 (M03): **Owner app:**
  - Routes: `/setup`, `/settings/{profile,hours,regional,menu-link}`. `/` is the dashboard. `/dev/media` is removed.
  - Reuse `currentRestaurantProvider`, `RestaurantRepository`, `DraftAutosave` with `SaveStatusIndicator` / `SaveBar`, `FormSection`, and `menuUrl(slug)` (built on `AppEnv.menuBaseUrl`).
  - Detail routes inside the shell bring their own `AppBar` (`OwnerShell(showAppBar:)`).
  - Widget tests: `pumpOwnerApp(..., restaurant: FakeRestaurantRepository(restaurantData({...})))`. The default restaurant has finished setup.
- 2026-11-14 (M03): **Tooling:** `tool/integration.sh` also runs `profile_flow_test.dart`. The M01 end-to-end test skips the wizard after the first sign-in.

- 2026-11-14 (M04): **Menu documents** (architecture §4.2):
  - `categories/{cid}`: `{name, description, image, sequence, active, deletedAt, createdAt, updatedAt}`.
  - `items/{iid}`: `{categoryId, name, description, image, priceMinor, dietaryLabelId, tagIds, available, featured, sequence, hiddenOverLimit, deletedAt, deletedWith, createdAt, updatedAt}`.
  - `deletedAt` is `null` when live (query `deletedAt == null`). `deletedWith` is the category an item was deleted together with.
  - Order is `sequence` ascending, ties by id (`compareSequenced` in core); gaps of 1000.
  - Only non-deleted, active categories and non-deleted, non-`hiddenOverLimit` items go public (M06 snapshot).
- 2026-11-14 (M04): **Callables:**
  - `createCategory`, `createItem`, `deleteCategory({mode: 'move'|'deleteAll', targetCategoryId?, confirmName?})`, **`deleteItems`** (new, not in the original plan), `moveItems`, `restoreDeleted({kind, id, targetCategoryId?})`.
  - Each counts live documents inside its transaction and writes the root's `counts` and `draftUpdatedAt`; the triggers only recount.
  - Errors: `limit-reached` with details `{limit: 'items'|'categories', max, planId}`, and the new code `category-deleted`.
- 2026-11-14 (M04): **Plan limits:** `getPlanLimits(read, planId)` in `functions/src/lib/plan-limits.ts` reads `plans/{planId}.limits.{maxItems, maxCategories}` (`null` or negative = unlimited) and falls back to the FRD values (Free 50/10, Pro 500/unlimited). M10 seeds the plans and extends this helper rather than writing a second one.
- 2026-11-14 (M04): **`live/availability`** = `{items: {iid: bool}, updatedAt}`, written by `onItemWrite` on every availability change (and on create); the key is removed when an item document is deleted. M07 lays it over the published snapshot. M06 may reset it on publish but doesn't have to (it always holds the current value). An availability-only change does **not** bump `draftUpdatedAt` (BR-018).
- 2026-11-14 (M04): **Platform labels:** `dietaryLabels/{id}` and `itemTags/{id}` = `{name, icon, color, sort, retired}`, seeded by `functions/scripts/seed-platform.mjs` (ids `vegetarian`, `non-vegetarian`, `vegan`, `contains-egg`; `spicy`, `bestseller`, `chefs-special`, `new`). `icon` is a key drawn by `MenuLabelIcon` in core (`veg`, `nonVeg`, `vegan`, `egg`, `spicy`, `bestseller`, `chefsSpecial`, `new`). M11's `upsertLabel`/`upsertTag` keep this shape; retiring sets `retired: true` (never delete, FR-104). The rules check that an item's `dietaryLabelId` exists, not its tags; M06 drops unknown tag ids.
- 2026-11-14 (M04): **Owner app:**
  - Routes `/menu`, `/menu/category/:cid`, `/menu/item/new?category=`, `/menu/item/:iid` (root navigator), `/menu/deleted`, and `/settings/plan` (`PlanPage` placeholder, which M10 replaces; the plan-limit prompt's "Upgrade" goes there).
  - Core adds `MenuCategory`, `MenuItem`, `MenuLabel`, `MenuLimits`, `sequencesAfterMove`, `PriceField` / `parsePriceMinor` and `MenuLabelBadge` (reuse in the M06 preview and the M11 label admin).
  - Widget tests: `pumpOwnerApp(..., menu: FakeMenuRepository(...))` (`test/fake_menu.dart`, `sampleMenu()`).
- 2026-11-14 (M04): **Tooling:** `tool/integration.sh` also runs `menu_flow_test.dart`. Seed labels on the emulators with `FIRESTORE_EMULATOR_HOST=localhost:8080 node functions/scripts/seed-platform.mjs --project demo-eazysuvai` (after `npm run build`).

- 2026-11-14 (M05): **Theme data:**
  - `themes/{id}` = `{name, premium, sort, retired, tokens {primary, secondary, background, surface, text, font, layout, cardLayout, mode}, updatedAt}`.
  - Seeded ids: `saffron` and `minimal` (Free); `banana-leaf`, `midnight`, `cafe-cream` and `coastal` (premium).
  - `config/platform.fonts` is the curated Google Fonts list. `seed-platform.mjs` seeds both; run it on every project.
  - `restaurants/{rid}.themeId` is an existing theme id or `null`. `themeSettings` holds only the overrides (`primary`, `secondary`, `background` as upper-case `#RRGGBB`; `font`; `layout: list|grid`; `cardLayout: compact|image-top|image-left`; `mode: light|dark`). Choosing a theme resets it to `{}`.
  - `themes` and `config/platform` are readable by verified owners, so `config/platform` must never hold secrets.
- 2026-11-14 (M05): **Theme tokens M07 must use.** Render with `resolveTheme(tokens, settings)` and `cssVariables()` from `functions/src/theme`; never re-implement the contrast rules.
  - CSS custom properties: `--es-primary`, `--es-on-primary`, `--es-secondary`, `--es-on-secondary`, `--es-background`, `--es-surface`, `--es-text`, `--es-surface-text`, `--es-muted-text`, `--es-accent`, `--es-border`.
  - Use `text` on the background, `surfaceText` on cards, `mutedText` for descriptions, and `accent` for headings and prices. All of them reach WCAG AA after the automatic adjustment (FR-060).
  - `font` is a Google Fonts family (fall back to the system sans-serif). `layout`, `cardLayout` and `mode` as above.
  - The Dart twin is `resolveMenuTheme()` → `ResolvedMenuTheme` in core. Both are tested against `functions/src/theme/contrast-cases.json`; change them together.
- 2026-11-14 (M05): **Snapshot (M06):** `theme: {themeId, tokens (copied from the theme at publish), settings}`. **Plan gating (M10):** owners write `themeId` directly and the rules only check that it exists; add the premium check there or move the choice to a callable.
- 2026-11-14 (M05): **Owner app:**
  - Routes `/settings/theme` (gallery) and `/settings/theme/customize` (editor). The dashboard step "Choose a theme" opens the gallery.
  - `MenuThemePreview` (owner app) renders the menu from resolved tokens; reuse it in the M06 preview screen if useful.
  - Widget tests: `pumpOwnerApp(..., themes: FakeThemeRepository(...))` (`test/fake_theme.dart`); `menuFontResolverProvider` is overridden with `PlainMenuFontResolver` (no Google Fonts fetches in tests).
  - `tool/integration.sh` also runs `theme_flow_test.dart`.

- 2026-11-15 (M06): **Published version document** `restaurants/{rid}/versions/{n}` (immutable; the last 10 are kept). M07 renders `snapshot`. The exact shape (`?` = left out when empty or hidden):

  ```jsonc
  {
    "n": 3,
    "kind": "publish",                 // or "rollback"
    "rollbackOf": null,                // the version re-published by a rollback
    "publishedAt": "<Timestamp>",
    "publishedBy": "<uid>",
    "summary": { "added": 1, "changed": 2, "removed": 0, "profileChanged": false, "themeChanged": true },
    "snapshot": {
      "schema": 1,
      "profile": {
        "name": "Spice Garden",
        "businessType": "restaurant",
        "description?": "South Indian classics",
        "logo?": "<Image>",
        "cover?": "<Image>",
        "contact": {                    // only groups with visibility != false
          "phone?": "+914423456789",    // "phone"
          "email?": "hi@spice.in",      // "email"
          "address?": "12 Anna Salai", "city?": "Chennai", "postalCode?": "600002",   // "address"
          "website?": "https://…",      // "social"
          "social?": { "instagram?": "https://…", "facebook?": "…", "x?": "…", "youtube?": "…", "googleMaps?": "…" }   // "social"
        },
        "openingHours?": { "mon": "07:00-11:00,18:00-23:30", "tue": "", "…": "", "sun": "00:00-00:00" }   // "hours"; all 7 days
      },
      "theme": {
        "themeId": "saffron",          // or null (DEFAULT_TOKENS)
        "tokens": { "primary": "#…", "secondary": "#…", "background": "#…", "surface": "#…", "text": "#…", "font": "Poppins", "layout": "list", "cardLayout": "image-left", "mode": "light" },
        "settings": { "primary?": "#…", "secondary?": "#…", "background?": "#…", "font?": "…", "layout?": "grid", "cardLayout?": "compact", "mode?": "dark" },
        "resolved": { "primary": "#…", "onPrimary": "#…", "secondary": "#…", "onSecondary": "#…", "background": "#…", "surface": "#…", "text": "#…", "surfaceText": "#…", "mutedText": "#…", "accent": "#…", "border": "#…", "font": "Poppins", "layout": "list", "cardLayout": "image-left", "mode": "light" }
      },
      "categories": [                  // active, not deleted, display order
        { "id": "c1", "name": "Tiffin", "description?": "…", "image?": "<Image>", "sequence": 1000 }
      ],
      "items": [                       // not deleted, not hiddenOverLimit, in a public category; category order, then sequence, then id
        {
          "id": "i1", "categoryId": "c1", "name": "Idli", "description?": "…", "image?": "<Image>",
          "priceMinor": 6000,           // integer minor units of `currency`
          "dietaryLabel": { "id": "vegetarian", "name": "Vegetarian", "icon": "veg", "color": "#0F7B0F" },   // or null
          "tags": [ { "id": "spicy", "name": "Spicy", "icon": "spicy", "color": "#C62828" } ],             // unknown ids dropped
          "available": true,            // at publish time; live/availability.items[id] wins (FR-095)
          "featured": false,
          "sequence": 1000
        }
      ],
      "currency": "INR",
      "locale": "en-IN",               // en-{country}
      "timezone": "Asia/Kolkata"
    }
  }
  // <Image> = { "width": 1200, "height": 800, "w320": "<url>", "w640": "<url>", "w1280": "<url>" }
  //           token download URLs; only `ready` images whose three renditions resolved
  ```

  - Read order: `restaurants/{rid}.publishedVersion`, then `versions/{n}`, then `live/availability`. Publishing writes the version and moves the pointer in one transaction (AC-022).
  - Render with `renderMenuPage(snapshot, {availability, branding, headExtra, bodyExtra})` in `functions/src/public/render-menu.ts` (built for the M06 draft preview); `formatPrice()` / `formatDayHours()` are in `public/format.ts`. Changing the shape means bumping `SNAPSHOT_SCHEMA` and updating the builder (`functions/src/publishing/snapshot.ts`), the renderer and this note together.
  - `versions/{n}/private/source` holds the full draft for discard and rollback. It is Functions-only: never render it (FR-045).
- 2026-11-15 (M06): **New root fields on `restaurants/{rid}`** (Functions only):
  - `publishedAt`;
  - `publishedDraftAt`: the draft time the live version matches; `null` after a rollback that kept the draft;
  - `publishedCurrency`;
  - `versionHistory`: `[{n, kind, rollbackOf, publishedAt, publishedBy, summary}]`, newest first, at most 10.

  Core reads them as `Restaurant.publishedAt`, `publishedDraftAt`, `versionHistory` (`MenuVersionEntry`) and `hasUnpublishedChanges`.
- 2026-11-15 (M06): **Changes to earlier modules' functions:**
  - The M04 menu triggers stamp `draftUpdatedAt` with the edited document's own `updatedAt` (not the server time).
  - M03's `onRestaurantUpdated` skips `pricesNeedReview` when the currency returns to `publishedCurrency`.
  - Owner writes still must set `updatedAt` / `draftUpdatedAt` to `request.time` (rules unchanged).
- 2026-11-15 (M06): **Callables:**
  - `publishMenu({restaurantId, dryRun?, pricesReviewed?})`: the dry run returns `{ok, problems, summary, currentVersion, pricesNeedReview}`; a real run returns `{version, summary}` or fails with the new error code **`publish-blocked`** (`details.problems`).
  - `rollbackMenu({restaurantId, version, replaceDraft = true})` → `{version, summary}`.
  - `discardDraft({restaurantId})` → `{version}`.
  - `previewMenu({restaurantId})` → `{html, problems}`.

  Problem codes are `email-not-verified`, `menu-empty`, `missing-field`, `invalid-field`, `limit-exceeded`, `prices-need-review` and `snapshot-too-large` (`ProblemCode` in `snapshot.ts`, `PublishProblemCode` in the owner app; keep both in sync). Audit actions: `menu.publish`, `menu.rollback`, `menu.discardDraft`.
- 2026-11-15 (M06): **Rules:** owners of an active restaurant and TOTP admins can read `restaurants/{rid}/versions/{n}`. `versions/{n}/private/**` and `live/**` stay closed.
- 2026-11-15 (M06): **Owner app:**
  - `ResponsiveScaffold(banner:)` (core) holds the publish bar.
  - Routes `/preview` (root navigator, full screen) and `/settings/versions`.
  - `showPublishDialog(context)` can be opened from anywhere.
  - `PublishingRepository` / `publishingRepositoryProvider` and `menuHtmlViewBuilderProvider`. Widget tests get `FakePublishingRepository` and `fakeMenuHtmlView` by default through `pumpOwnerApp(..., publishing:)`.
  - New dependencies: `webview_flutter` and `web`.
- 2026-11-15 (M06): **Tooling:**
  - `npm run test:emulators` also runs `scripts/check-storage-urls.mjs`. It checks the download URLs on the Storage emulator, because Jest can't load the Storage client's dynamic import.
  - `tool/integration.sh` also runs `publish_flow_test.dart`.
  - This machine's Java is 17: run the emulators with Android Studio's JBR 21 (`JAVA_HOME="C:/Program Files/Android/Android Studio/jbr"`).

- 2026-11-15 (M07): **Public menu routes** (`functions/src/public/`, function `renderMenu`):
  - `/{slug}`; an old slug, upper case or a trailing slash answers 301.
  - `/q/{code}` answers 302 `/{slug}?src=qr` (any case; unknown 404; restaurant gone 410).
  - `/sitemap.xml`.
  - `robots.txt` is a **static** Hosting file written by `functions/scripts/write-robots.mjs` (Hosting predeploy). The Functions Framework answers `/robots.txt` and `/favicon.ico` before any function runs, so never route those to a function.
  - The canonical origin comes from `MENU_ORIGINS` (by project id) in `serve.ts`, mirrored in `write-robots.mjs` (a test compares them); `MENU_BASE_URL` overrides it. Keep it in step with `AppEnv.menuBaseUrl` (owner app) when the final domain is chosen.
- 2026-11-15 (M07): **For M08:** the QR target `{menuBaseUrl}/q/{qrCode}` works now and follows slug changes. Link previews come from `/{slug}`:
  - `og:title` "{Name} – Menu | EazySuvai";
  - `og:description`: the description, or "See the menu of {name} in {city}…";
  - `og:image`: the cover at 1280 px, else the logo at 640 px.

  Share the slug URL (canonical) in text and encode the `/q/` URL in the QR code.
- 2026-11-15 (M07): **Where M09's beacon hooks in:**
  - Set `beacon: "/e"` in the `renderMenuPage` options in `serve.ts` (`case "live"`). It writes `<body data-beacon="/e" data-slug="{slug}">`; without it the hook sends nothing.
  - The inline script (`client-script.ts`) already calls `track(type, data)`, also exposed as `window.esTrack`, which sends JSON with `navigator.sendBeacon` to the beacon URL. Events: `view` on load, `cat` on a category tap (`{id}` without the `c-` prefix), `item` on a photo or "more" (`{id}`). Payload: `{type, slug, src: "qr"|"direct", ...data}`.
  - `src` is read from `?src=qr` before the script removes it from the address bar.
  - M09 adds the session id and the 30-minute dedup inside `track`, and keeps the scripts under 10 KB (a test checks it).
  - `/e` needs its own Hosting rewrite to `collectEvent` **above** the `**` rewrite in `firebase.json`. `renderMenu` answers POST with 405. The CSP already allows `connect-src 'self'`.
- 2026-11-15 (M07): **Branding flag (M10):** `plans/{planId}.limits.removeBranding` (boolean) hides "Powered by EazySuvai". Without the field, Free shows it and Pro hides it (`removeBrandingFrom()` in `functions/src/lib/plan-limits.ts`). Seed it when M10 creates the plans. Setting it on `plans/free` turns the footer off for everyone (open decision below).
- 2026-11-15 (M07): **Renderer changes that show in the M06 preview:**
  - Unavailable items now read "Currently unavailable" (FR-043), with a grey photo and a dashed border.
  - Photos link to the 1280 px rendition.
  - The category bar becomes a sidebar from 1024 px.
  - Grid layouts have 1 / 2 / 3 columns.
  - Customer-facing strings are in `functions/src/public/text.ts`.
- 2026-11-15 (M07): **Tooling:**
  - `npm run test:emulators` also starts `hosting:menu` (port 5000).
  - New `npm run test:lighthouse`, `tool/check.sh lighthouse` and CI job `lighthouse`. They need Chrome; the report goes to `functions/lighthouse-report/`.

- 2026-11-15 (M08): **QR codes in the owner app** (`lib/features/qr/`, route `/share`):
  - The QR code always encodes `qrUrlFor(qrCode)` = `{AppEnv.menuBaseUrl}/q/{CODE}`. Shared links (copy, WhatsApp, share sheet) use `menuUrl(slug)`.
  - Reuse `renderQrPng`, `decodeQrImage` / `qrDecodesTo` and `buildQrArtifact` (`application/qr_image.dart`) for Phase 2 table codes (FR-094) rather than writing new ones.
- 2026-11-15 (M08): **For M10:** the logo in the QR code is open to every plan for now. Gate it with `limits.qrLogo`:
  - disable `QrKeys.logoSwitch` with an upgrade hint in `QrSharePage`;
  - keep `qrLogoChoiceProvider` false when the plan lacks it.

  Nothing server-side is needed: the QR code is generated on the device and only the URL matters.
- 2026-11-15 (M08): **Dependency change in core:** `image` is now `^4.5.0` (resolved 4.5.4, was ^4.13.0). `pdf` 3.11 needs `image` < 4.6, and newer `pdf` needs Dart 3.12 and a `vector_math` that Flutter 3.32 doesn't allow. Raise both together when the Flutter SDK moves.
- 2026-11-15 (M08): **Tests:**
  - `pumpOwnerApp(..., qrBuilder:)` renders QR codes in the test zone; the default builds directly, with no isolate.
  - The PDF viewer is replaced by a text stand-in.
  - Override `qrShareActionsProvider` / `qrLogoLoaderProvider` to fake sharing and the logo (`test/qr_share_test.dart` has `FakeQrShareActions` and `FakeLogoLoader`).
- 2026-11-15 (M08): **Assets:** `apps/owner_app/assets/fonts/` (Poppins Regular and SemiBold + `OFL.txt`) for the PDFs.

- 2026-11-15 (M09): **Analytics data:**
  - `restaurants/{rid}/analyticsDaily/{yyyy-MM-dd}` = `{day, views, qrVisits, categoryTaps {cid: n}, itemOpens {iid: n}, updatedAt}`.
  - `analyticsEvents/{auto}` = `{restaurantId, type, src, id?, day, at, expireAt}` (TTL 90 days).
  - `stats/platform` gains `menuViews` and `qrVisits` (increments; M11 adds its own counters to the same document).
  - Only `collectEvent` writes them; the rules let the owner and admins read `analyticsDaily`.
  - M12 must delete `analyticsDaily` with the restaurant and may rely on TTL for `analyticsEvents`.
- 2026-11-15 (M09): **For M10:** the history limit is `analyticsHistoryDaysProvider` (owner app, `features/analytics/data/analytics_repository.dart`), today `defaultAnalyticsDays(planId)` (Free 7, Pro 365). Point it at `plans/{planId}.limits.analyticsDays`. The screen already shows the lock and upgrade prompt from that number.
- 2026-11-15 (M09): **Hosting `menu` rewrites:** `/e` → `collectEvent`, then `**` → `renderMenu`. Keep `/e` first.
- 2026-11-15 (M09): **Owner app:**
  - New navigation section `OwnerSection.analytics` (`/analytics`), between QR & share and Settings.
  - Widget tests get `FakeAnalyticsRepository` and a fixed "today" (`analyticsTestNow`, 15 Nov 2026) through `pumpOwnerApp(..., analytics:)`.
  - `fl_chart` is held below 1.1 until the Flutter SDK moves past `vector_math` 2.1.4.

- 2026-11-15 (M10): **Plan data:**
  - `plans/{free,pro}` = `{name, isFree, active, sort, billing[], prices {CUR: {monthly, annual}}, limits {maxItems, maxCategories, maxBranches, premiumThemes, defaultThemeId, analyticsDays, qrLogo, removeBranding}}` (seeded by `seed-platform.mjs`).
  - Restaurants carry a copy of the flags: `planFeatures {maxItems, maxCategories, premiumThemes, analyticsDays, qrLogo, removeBranding}`. It is written at registration and on plan changes; existing restaurants get it from `scripts/backfill-plan-features.mjs`.
  - `subscription {status: free|active|grace, planId, billing, startAt, expiresAt, graceEndsAt, remindersSent[]}`, `pendingUpgradeRequestId`, `planNotice {kind: limitsApplied|restored, …}`.
  - Subcollections `payments/{id}` (`provider: 'offline'`) and `subscriptionHistory/{id}`.
  - Global `upgradeRequests/{id}` and `mail/{id}` (Trigger Email format).
- 2026-11-15 (M10): **For M11:**
  - The admin app now has `AdminApi` (`lib/data/admin_api.dart`): every admin read and write goes through callables (tests use `FakeAdminApi` via `pumpAdminApp(api:)`).
  - `ReadOnlyNotice` / `adminReadOnly(context)` (`lib/widgets/read_only.dart`) implement "read-only below 600 px".
  - New section `AdminSection.upgrades` (`/upgrades`, `UpgradeRequestsPage`, `RecordPaymentDialog` reusable from the restaurant detail).
  - Callables for the restaurant detail: `changeSubscription({action: extend|modify|downgrade, reason})` and `recordPaymentAndActivate`.
  - Plan edits (`upsertPlan`) should offer "apply to subscribers" by calling the same sync as `backfill-plan-features.mjs` (`syncPlanFeatures` in `functions/src/subscriptions/daily.ts`).
- 2026-11-15 (M10): **For M12:** audit actions added: `subscription.requestUpgrade`, `.activate`, `.extend`, `.modify`, `.downgrade`, `.closeRequest`, `.grace`, `.expire`, `.applyLimits`, `.restoreHidden`, `.ownerDowngrade`, `menu.publishPlanLimits` and `menu.swapHidden`. `actorRole: 'system'` is used by the daily job. Deleting a restaurant must also delete `payments` and `subscriptionHistory` per the retention table, and any open `upgradeRequests`.
- 2026-11-15 (M10): **Publishing:** new problem code `premium-theme` (`ProblemCode.premiumTheme` / `PublishProblemCode.premiumTheme`). Categories can have `hiddenOverLimit` (excluded from the snapshot). `writeVersion` / `readStale` are exported from `publish.ts` with an `actorRole` for system publishes.
- 2026-11-15 (M10): **Error codes:** `request-pending` and `already-on-plan` (functions, Dart, core arb).
- 2026-11-15 (M10): **Owner app tests:** `pumpAdminApp` / `pumpOwnerApp(..., plans:)` with `FakePlanRepository` (`test/fake_plan.dart`, `proData()` for a Pro restaurant, `planTestNow` = 15 Nov 2026).

- 2026-11-15 (M11): **Admin data and callables:**
  - `restaurants/{rid}` gains `statusReason`, `statusChangedAt`, `statusChangedBy` and `deactivatedAt`.
  - `users/{uid}.accountStatus` (`active` | `suspended` | `deactivated`) is mirrored by `setRestaurantStatus` for the owner app's notice.
  - `config/platform` gains `supportEmail` and `announcement {text, level, active, until, updatedAt}`.
  - `stats/platform` = `{restaurants, restaurantsByStatus{…}, subscriptionsByStatus{free, active, grace}, subscriptionsExpired, totalItems, menuViews, qrVisits}`.
  - Callables: `setRestaurantStatus`, `adminSearchRestaurants`, `adminGetRestaurant`, `adminDashboard`, `recomputePlatformStats`, `upsertPlan`, `upsertLabel` (labels and tags), `upsertTheme`, `updatePlatformConfig`, `setAnnouncement`, `adminListCatalog`, `setAdminRole` and `adminListAdmins`.
- 2026-11-15 (M11): **For M12:**
  - Account deletion sets `status: 'deleted'`; `setRestaurantStatus` never does. `canTransition` refuses any change from `deleted`.
  - Reactivation within 90 days relies on `deactivatedAt`; M12's purge should use the same 90 days.
  - The audit log viewer can be a new `AdminSection` (the shell has six). The restaurant detail's activity card lists `auditLogs` filtered by restaurant. Index `auditLogs (restaurantId, at desc)` exists; the viewer needs `(actorUid, at)` and `(action, at)`.
  - Audit actions added in M11: `restaurant.suspend`, `.activate`, `.deactivate`, `.reactivate`; `plan.create` / `.update`; `label.*`, `tag.*`, `theme.*` (create, update, retire); `platform.updateConfig`, `.announcement`, `.recomputeStats`; `admin.grant` / `.revoke`.
- 2026-11-15 (M11): **Admin app:**
  - Sections dashboard, restaurants (`/restaurants/:rid` detail), upgrades, plans, catalog and settings.
  - Reuse `AdminPageBody` (includes the read-only notice), `askReason()` and `runAdminAction()` from `lib/widgets/admin_widgets.dart`.
  - Tests: `FakeAdminApi` handlers by callable name.
- 2026-11-15 (M11): **Owner app tests:** `pumpOwnerApp(..., accountStatus:, notice:)` overrides `accountStatusProvider` and `platformNoticeProvider`.

- 2026-11-15 (M12): **Lifecycle data:**
  - Deletion request: `restaurants/{rid}.deletionRequestedAt` + `status: deactivated`.
  - Purged tenants leave a tombstone `restaurants/{rid}` = `{status: 'deleted', slug, qrCode, deletedAt, purgedAt, counts: 0}`.
  - `paymentArchive/{rid}_{pid}` (`retainUntil`).
  - `slugs/{slug}.releasedAt` / `releaseAfter`; until then the slug stays blocked.
  - `auditLogs` entries can carry `anonymizedAt`.
  - `config/purge.imageCursor`.
  - Callables `exportMenu`, `requestAccountDeletion` and `adminListAuditLogs`; schedule `purgeDaily` (02:30 IST).
  - New audit actions: `menu.export`, `account.requestDeletion`, `account.purge` and `platform.purge`.
- 2026-11-15 (M12): **Apps:**
  - Owner: `/settings/account` (export) and `/settings/account/delete`. Tests: `pumpOwnerApp(..., account:)` with `FakeAccountRepository`.
  - Admin: section `AdminSection.audit` (`/audit?restaurant=`).
- 2026-11-15 (M12): **For M13:**
  - The full audit coverage table is in M12's Completion notes.
  - Backups and a test restore are M13's (FRD §7.7: 35 days).
  - TTL and indexes must be deployed and checked on each project.

- 2026-11-15 (M13): **Launch preparation:**
  - Launch steps: `docs/launch/runbook.md`; store checklist: `docs/launch/store-listing.md`.
  - Real-project changes go through `ops/*.sh`: dry run by default, `--apply`, and `CONFIRM_PROD=yes` for prod.
  - `seed-platform.mjs` needs `--confirm-prod`.
- 2026-11-15 (M13): **App Check:**
  - Core `initFirebase` activates it (`AppCheckPlan`; web needs `--dart-define=RECAPTCHA_ENTERPRISE_KEY`).
  - Callables enforce it when `ENFORCE_APP_CHECK=true` in `functions/.env.<projectId>` (prod true).
  - Every callable checks `assertSignedIn` before parsing input (`e2e/inputs.emu.test.ts` keeps it so).
- 2026-11-15 (M13): **Metrics:**
  - `restaurants/{rid}.firstPublishedAt` (first publish) and `qrDownloads` (owner +1 only; rules).
  - `stats/platform` adds `activated`, `publishedMenus`, `qrDownloads`, `conversions`, `renewals`, `medianMinutesToFirstPublish`, `monthly.{yyyy-MM}.{views,qrVisits}`.
  - `purgeDaily` ends with `recomputeStats`. Tombstones carry `activated`.
- 2026-11-15 (M13): **Public menu:**
  - The footer always links `/privacy` and `/terms`: static pages in `hosting/menu` (`cleanUrls`).
  - Price and day formatters are cached per instance (`public/format.ts`, `analytics/collect.ts`).
- 2026-11-15 (M13): **Tests:**
  - Route sweeps (`route_sweep_test.dart` in both apps) fail on any layout error at 3 widths, 200 % text and RTL. Add new routes to their lists.
  - Owner app: `textDirectionOverrideProvider` forces RTL in tests.

- 2026-11-15 (M11 portal layout): **`ResponsiveScaffold` (core) gains optional `leading` (app-bar leading widget, for a back button on detail routes inside a shell) and `footer` (pinned under the content on medium and expanded windows, `ResponsiveScaffold.footerKey`; not shown on compact).** Both default to null, so the owner app is unchanged. The admin app uses both; its detail routes stay inside the shell.
- 2026-11-16 (portal header): **On expanded windows (≥ 1024 px) `ResponsiveScaffold` (core) draws a full-width portal header (`headerKey`, 64 px).** Its start segment (`headerBrandKey`) is as wide as the side menu and holds `sideMenuHeader` (the logo), so the logo no longer sits inside the side menu; the page title, back button and actions sit over the content. Applies to both the owner and admin apps. When `showAppBar` is false (owner detail pages with their own app bar), the header still shows the brand segment.
- 2026-11-29 (M14): **AI features:**
  - Snapshot (M06/M07): optional `items[].i18n {ta?, ar?: {description}}` and `languages`; `SNAPSHOT_SCHEMA` stays 1 (additive). `renderMenu` serves `?lang=ta|ar`; `previewMenu` takes `lang`. Translations come from `restaurants/{rid}/translations/{iid}` and are published only while `forDescription` matches the item's English.
  - `loadMenu` (M07) returns the restaurant root (`restaurant`) for live menus. The page CSP gains the chat script and, when configured, reCAPTCHA and App Check; `BODY_SCRIPT` shows the chat button and won't swap a new version in while the chat is open.
  - Plans (M10): `limits` and `planFeatures` gain `aiDescriptions`, `aiMenuImport`, `aiChat`, `aiDailyDescriptions`, `aiDailyImports`, `aiDailyChat` (Free off, Pro on: 100 / 5 / 500). `upsertPlan` keeps stored AI values when an older admin app omits them. Restaurants gain `aiOverrides` (admin, `setAiOverrides`, audited).
  - Admin (M11): new callables `setAiOverrides`, `adminGetRestaurantAi`, `adminAiUsage`; admin app section `/ai-usage`. `admin.emu` waits for late `onRestaurantStats` triggers before counting.
  - Lifecycle (M12): `purgeDaily` also deletes menu imports and their files after 30 days (`menuImports` in the report).
  - Emulators: `functions/scripts/write-emulator-secrets.mjs` writes placeholder secrets to `functions/.secret.local` before every emulator script (otherwise workers wait on Secret Manager and triggers run late).
  - Route sweeps: the owner sweep lists the AI routes inside the menu block. Jumping from another branch straight to a menu child route trips a framework ink assertion in tests, existing routes included.
- M15: Item `tagIds` may now hold restaurant tag ids (`restaurants/{rid}/tags`) as well as platform `itemTags` ids. Anything that resolves tag names must merge both (snapshot, export and the descriptions prompt already do).
- M15: A fourth AI feature, `images`, adds `aiImages` and `aiDailyImages` to plan limits and `planFeatures`, and `images` and `dailyImages` to `aiOverrides`.
- M15 (2026-11-30, import rework): `menuImports/{id}` gains `progress {stage: preparing|reading|organizing, pagesTotal, pagesDone}` (Functions only). Review items gain `group` (versions of one printed dish) and `variant` (label). Page prompt `import-2026-11-30`: variants carry their own `dietary`, so Veg / Non-veg versions become separate dishes with their own prices. The owner-app import routes (`/menu/import`, `/menu/import/:id`) now live inside the shell, not on the root navigator.

## Open decisions

- Slug-change rate limit: the FRD sets none; M03 suggests one (see M03 Open items).

- Final domains for app, admin and public menu (placeholders in `docs/architecture.md`).
- ~~Pro plan prices per currency.~~ Decided 2026-11-15: Pro = INR 499 / 4,999, AED, SAR and QAR 99 / 999, KWD 8 / 80, BHD and OMR 10 / 100, USD 19 / 190 a month / a year (annual = 10 months). `PRO_PRICES` in `functions/src/subscriptions/seed-plans.ts`; admins change them in Plans (M11).
- Whether to enable Identity Platform now for admin MFA (required by FR-084). The M01 code is ready; it needs the real projects and your approval (paid product with a free tier).
- FR-091 asks for 24-hour verification links; Firebase sets its own expiry. Accept it, or send custom verification emails (needs a mail provider).
- Whether Free-plan menus show a "Powered by EazySuvai" footer (not yet in the FRD; M07 builds it behind a plan flag).
