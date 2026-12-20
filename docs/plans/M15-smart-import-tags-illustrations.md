# M15 – Smart menu import, restaurant tags, AI dish illustrations

Status: Done (pre-launch)
Started: 2026-11-29
Completed: 2026-11-29

## Goal

Make the menu import (M14 Feature 3) build a well-organised menu, not just a transcript:

1. **Logical categories.** After the pages are read, Claude sorts every dish into sensible categories: printed headings are kept, dishes with no heading or under a catch-all heading are placed in a fitting category, and existing categories of the restaurant are reused.
2. **Restaurant tags.** Restaurants get their own tags (for example "Jain", "Kids", "Ramadan special") next to the platform tags. The import proposes tags per dish, reusing platform and restaurant tags and proposing new restaurant tags when nothing fits.
3. **Confirmation before anything is created.** The review ends in a confirmation that lists what will be created: new categories, new tags, the number of dishes, and how many illustrations will be drawn. Nothing is written before the owner confirms.
4. **An illustration for each dish, drawn by Claude.** Claude writes an SVG illustration per dish; the server sanitises it and rasterises it to PNG. Each one is a draft the owner approves (or redraws or discards); an approved one becomes the dish image through the M02 pipeline and goes live with the next publish.

## Scope decisions (agreed with the product owner, 2026-11-29)

- **Images come from Claude itself**, not an image model: stylised SVG illustrations, not photos. The owner app says "illustration", never "photo".
- **Tags:** restaurant-owned tags (`restaurants/{rid}/tags`), created by the import or by the owner. Platform tags (`itemTags`) stay admin-only.
- **Illustrations:** made after the import is committed, in the background; owner approval is required before one is attached to a dish.
- Illustrations are a separate AI feature (`images`) with its own plan flag `aiImages` and daily quota `aiDailyImages` (default 50 dishes), so they can be sold and limited separately. Default: on for the plans that have `aiMenuImport`.
- New categories and items still start inactive / draft (M14 decision). New tags are created only by the confirmed commit.

## Depends on

M14 (Done).

## Inputs from other modules

- M14: `callStructured`, `assertAiCaller`, `reserveQuota`, `pool`, the menu import flow and its review page.
- M04: item `tagIds` (max 10), `createItem` tag validation, rules whitelist.
- M06: snapshot `tags` map (`labelOf`); `loadDraft` and `applyPlanLimits` pass the tag map.
- M02: `processImage` attaches `restaurants/{rid}/images/{uuid}/original.{ext}` to the target named in the custom metadata.
- M12: export resolves tag names; purge of soft-deleted documents.

## Data model

| Path | Fields | Written by |
| --- | --- | --- |
| `restaurants/{rid}/tags/{tid}` | `name` (≤ 30), `color` (`#RRGGBB`), `sequence`, `deletedAt`, `createdAt`, `updatedAt`, `importId?` | `createTag` / `commitMenuImport`; owner updates `name, color, sequence, updatedAt` |
| `items/{iid}.tagIds` | platform `itemTags` ids and restaurant `tags` ids (max 10, unchanged) | unchanged |
| `menuImports/{id}.result` | adds `organized: true`, `tags [{key, name, existingTagId, platform}]`; each item adds `tagKeys[]` | Functions |
| `restaurants/{rid}/aiImages/{iid}` | `{status: queued|drawing|draft|approved|discarded|failed, path (draft PNG), svgBytes, model, promptVersion, generatedAt, reviewedAt?, reviewedBy?, error?, jobId}` | Functions only; owner reads |
| `restaurants/{rid}/aiImageJobs/{jobId}` | `{itemIds[], status: queued|running|done, counts {total, done, failed}, quotaDay, createdBy, createdAt}` | Functions only; owner reads |
| Storage `restaurants/{rid}/ai-images/{iid}/{n}.png` | draft illustration (1024 × 1024 PNG) | Functions only; owner reads |
| `plans/{id}.limits`, `planFeatures` | adds `aiImages` (bool), `aiDailyImages` (int) | Admin / plan sync |
| `aiOverrides` | adds `images?`, `dailyImages?` | Admin |

## Tasks

### 1. Restaurant tags

- [x] `createTag`, `deleteTag` callables (owner; max 30 tags per restaurant; soft delete); rules for `tags` (owner read; update whitelist)
- [x] `createItem` and the item update rule accept restaurant tag ids
- [x] Snapshot: `loadDraft` and `applyPlanLimits` merge restaurant tags into the tag map; export resolves them
- [x] Core model `RestaurantTag`; owner app: tag picker in the item editor shows both kinds and can create a tag
- [x] Tests: rules, callables, snapshot

### 2. Organise step in the import

- [x] Prompt `prompts/menuOrganize.ts`: one text call after the pages are merged: dish list, existing categories, platform and restaurant tags → category per dish (existing id or new name), tags per dish (existing or new names, ≤ 3 per dish), new tags ≤ 10
- [x] `organizeResult()` (pure, unit-tested): applies the answer, ignores unknown keys, keeps the merge result if the call fails (warning `organize-failed`)
- [x] `commitMenuImport` takes `tags` and per-item `tagKeys`; creates new restaurant tags in the same transaction
- [x] Owner app review: tags on each dish (chips, remove/add), move a dish to another category, a "Confirm import" summary dialog (new categories, new tags, dishes, illustrations checkbox)

### 3. Illustrations

- [x] Prompt `prompts/dishIllustration.ts` (SVG, 1024 viewBox, no text, no people, no logos; schema `{svg}`)
- [x] `svgSanitize.ts`: XML parse, element/attribute allowlist, only `#id` references, size limit; unit tests with hostile SVG
- [x] `generateDishImages` callable (feature `images`, quota per dish), trigger `onAiImageJob` (3 at a time), `reviewDishImage` (approve → original into `images/` with M02 metadata; redraw; discard)
- [x] Storage rules for `ai-images/` (owner read only)
- [x] Plan fields `aiImages`, `aiDailyImages`; overrides; admin plan editor and AI card
- [x] Owner app: "Draw illustrations" after import and on the menu page, review grid (approve / redraw / discard), job progress
- [x] Tests: sanitiser, emulator (happy path, quota, flag off, approve attaches the image)

## Acceptance

- [x] Nothing (category, tag, dish, image) is created before the owner confirms.
- [x] An SVG with scripts, event handlers, external or file references, `foreignObject` or entities is rejected or stripped before rasterising.
- [x] An illustration reaches a dish only after the owner approves it, and the public menu only after a publish.
- [x] Restaurant tags are isolated per restaurant (rules tests).
- [x] Lint, typecheck and all tests pass.

## Open items

- **Not yet run against the real API.** All tests use a fake Claude client. Before launch, draw illustrations for 10–20 real dishes with the dev key: check the look, that vegetarian dishes show no meat, how often the sanitiser rejects an SVG, and the cost per dish (estimated $0.03–0.10 on `claude-sonnet-5-5`, since an SVG is 3–8k output tokens).
- Evals are written but not yet run: `test/evals/organize.eval.ts` (a catch-all "Menu" heading and a well-headed menu; pass bar 2 of 2) and `test/evals/illustrations.eval.ts` (12 Indian and Gulf dishes; pass bar 11 of 12; the PNGs are saved under `results/illustrations-{time}/` for a visual check). `functions/.secret.local` holds only the emulator placeholder key, so they need a real key in the shell.
- Owner-side tag management (rename, recolour, delete) has callables (`updateTag`, `deleteTag`) but no screen yet; owners create tags from the item editor or the import.
- The open render-menu 304 emulator test from M14 still fails (not caused by M15).

## Completion notes

Built on `feature/ai-features`, uncommitted at the time of writing.

- **Tags** (`functions/src/menu/tags.ts`): `createTag`, `updateTag`, `deleteTag`; `assertTagIds` (platform or live restaurant tag) used by `createItem` and `commitMenuImport`. `loadDraft`, `applyPlanLimits`, export and the descriptions prompt merge restaurant tags. Rules: `restaurants/{rid}/tags` read-only for owners and admins (all writes go through callables, so names stay unique by `nameKey`).
- **Organise step**: the prompt is `prompts/menuOrganize.ts` (`organize-2026-11-29`) and the pure logic is `menuImportOrganize.ts` (`applyOrganize`). It runs inside `runMenuImport` after the merge and falls back to the printed grouping with the warning `organize-failed`. The page prompt now also returns `marks` (`import-2026-11-29b`). `commitMenuImport` takes `tags` and per-item `tagKeys` and creates new tags in the same transaction (max 30 per restaurant).
- **Illustrations**:
  - `prompts/dishIllustration.ts`, `svgSanitize.ts` (allow-list rebuild with `fast-xml-parser` 5.11.2), `dishImages.ts`.
  - Functions: `generateDishImages`, the trigger `onAiImageQueued` (one run per dish, `maxInstances: 10`) and `reviewDishImage`. Approving copies the PNG to `images/{uuid}/original.png` with M02 target metadata, so `processImage` attaches it.
  - New AI feature `images`: `aiImages` and `aiDailyImages` (default 50) in plans, `planFeatures` and overrides.
  - Storage: `ai-images/` is owner-read only.
- **Owner app**:
  - Restaurant tags are merged into `itemTagsProvider`, and the item editor has a "New tag" chip (`tag_dialog.dart`).
  - The import review has tag chips (add, remove, new), a "move to section" menu, and a confirmation dialog listing new sections, new tags and the dish count, with an illustrations checkbox.
  - `/menu/ai-illustrations` (`illustrations_page.dart`): approve, draw again, discard, and draw for dishes without a photo. The menu-page AI strip shows the banner and the button.
- **Admin app**: the `images` feature appears in the plan editor, the AI settings dialog, the restaurant AI card and the usage page.
- **Tests**:

  | Suite | Result |
  | --- | --- |
  | Functions unit | 479 |
  | Emulator | 194 of 195 (only the known M14 render-menu item fails) |
  | Rules | 182 |
  | Owner app | 264 |
  | Core | 238 |
  | Admin app | 58 |

  New suites: `menuImportOrganize.test.ts`, `svgSanitize.test.ts`, `dishImages.emu.test.ts`, `tags.emu.test.ts`, `firestore-tests/test/tags-illustrations.test.js` and `apps/owner_app/test/smart_import_test.dart`.
- **Differences from the plan**:
  - Restaurant tags are renamed through an `updateTag` callable instead of a rules whitelist, so names stay unique.
  - `aiImageJobs` start `running` and only count progress. Each dish is its own trigger run, so a long menu never hits a timeout.

### Import flow rework (2026-11-30)

Asked for by the product owner: every step visible, a data table for review, problems and Save at the top, Veg / Non-veg as two priced dishes, easier mapping, and no new screens.

- **Steps and progress.** A five-step header (Upload, AI reads, Review & map, Confirm, Done). Upload shows each file as waiting, uploading or uploaded. While reading, `runMenuImport` writes `progress {stage, pagesTotal, pagesDone}` (best effort; a failed write never fails the import), and the page shows a live checklist with "n of m pages read".
- **Veg / Non-veg.** Page prompt `import-2026-11-30`: a dish printed with veg and non-veg prices ("Veg 120 / Chicken 150") is returned as variants, each with its own `dietary`. `mergePages` makes each variant its own dish with its own price and mark; rows from one printed dish share `group` and show "Version: Veg". In the review, any row can be split into Veg + Non-veg (the Non-veg one waits for its price) or given another version.
- **Review** (`menu_import_review.dart`, a `part` of `menu_import_page.dart`):
  - A save bar at the top: selected count, "n need attention", Discard (confirmed inline), Add.
  - A "Needs your attention" panel: no name, no price, no Veg / Non-veg (with "Set all to…"), hard to read (with "Looks right"), duplicates left out. Each problem has a Show filter.
  - A section mapping panel: each section read becomes a new section or goes into an existing one.
  - A lazy data table (Dish, Section, Price, Veg / Non-veg, Tags, Page). Rows that need attention come first. Below 980 px each row wraps onto two lines. Dishes are saved in printed order.
- **No new screens.** `/menu/import` and `/menu/import/:id` are now inside the shell. The photo opens beside the table (desktop) or pinned above it (phone/tablet), and the tag picker, the new-tag field, the confirmation and the discard question are all inline. On short screens the save bar scrolls with the table. The Done step's "Write descriptions" still uses the existing AI options dialog (M14).
- **Tests:** merge test for Veg / Egg / Chicken variants and groups. Emulator test for `progress`. Widget tests for live progress, the phone split / bulk mark / section mapping flow, and the inline confirm and discard. Results: owner app 266, functions unit 491, emulator `menuImport` 14 of 14 (one date-dependent quota assertion fixed by passing the test clock). The route sweep and accessibility guidelines pass at 360 / 768 / 1280, 200 % text and RTL.
- Not yet run against the real API: the eval for the new variant rule (`npm run eval`) needs a real key.

## Change log

- 2026-11-30: Import flow reworked (steps and live progress, review data table, attention panel and Save at the top, Veg / Non-veg split, section mapping, everything inline in the shell). Prompt `import-2026-11-30`.

- 2026-11-29: Module Done (pre-launch): tags, organise step, confirmation, illustrations, admin fields, tests. Open items above.
- 2026-11-29: Plan written; scope agreed (Claude-drawn SVG illustrations, restaurant tags, owner approval).
