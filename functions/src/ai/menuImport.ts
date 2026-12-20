/**
 * Feature 3: menu import from photos or a PDF (M14).
 *
 * 1. `startMenuImport` creates `restaurants/{rid}/menuImports/{id}` with
 *    status `uploading`. Storage rules let the owner upload to
 *    `restaurants/{rid}/menu-imports/{id}/` only while it is.
 * 2. `processMenuImport` checks the files, reserves one unit of today's
 *    import quota and sets `queued`. A Firestore trigger then runs
 *    {@link runMenuImport}: photos are rotated and scaled to 2048 px JPEG
 *    q85 with sharp, PDFs are split into single pages, and each page is one
 *    Claude call. The pages are merged into a review list (`ready_for_review`).
 * 3. The owner edits the list in the app and `commitMenuImport` writes it in
 *    one transaction within the plan limits: new categories start inactive,
 *    dishes are draft until the next publish.
 *
 * Files and the document are deleted 30 days after the import started
 * (`purgeDaily`). Nothing from a photo reaches the menu without the owner.
 */
import type { BetaContentBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { FieldValue, Timestamp, type DocumentReference, type Firestore } from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { z } from "zod";

import { assertSignedIn, type CallerAuth } from "../lib/auth";
import { writeAudit } from "../lib/audit";
import { appError, appErrorCodeOf } from "../lib/errors";
import { getPlanLimits } from "../lib/plan-limits";
import { parseInput } from "../lib/validation";
import { sniffImageFormat } from "../media/image-types";
import { assertWithinLimit, isLive, nextSequence } from "../menu/menu-callables";
import { MENU_LIMITS, SEQUENCE_GAP } from "../menu/schemas";
import { assertTagIds, TAG_LIMITS, tagColorFor, tagKey, tagName, tagsCol } from "../menu/tags";
import { assertAiCaller, type AiCaller } from "./access";
import { callStructured, type ClaudeDeps } from "./claudeClient";
import { MAX_TOKENS, TIMEOUT_MS } from "./config";
import { pool } from "./descriptions";
import { applyOrganize, organizeInput, type KnownTag, type OrganizeContext } from "./menuImportOrganize";
import { labelIdsByIcon, mergePages, MAX_IMPORT_CATEGORIES, MAX_IMPORT_ITEMS, type ImportResult } from "./menuImportMerge";
import {
  importedPageSchema,
  MENU_IMPORT_PROMPT_VERSION,
  menuImportSystem,
  menuImportUserText,
  type ImportedPage,
} from "./prompts/menuImport";
import { MENU_ORGANIZE_PROMPT_VERSION, menuOrganizeSystem, menuOrganizeUserText, organizeAnswerSchema } from "./prompts/menuOrganize";
import { reserveQuota } from "./quota";
import { firestoreUsageRecorder } from "./usage";

type Data = Record<string, unknown>;

export const IMPORT_LIMITS = {
  maxFiles: 10,
  maxFileBytes: 10 * 1024 * 1024,
  /** Pages sent to Claude per import (photos plus PDF pages). */
  maxPages: 20,
  /** Long edge of a photo sent to Claude (agreed 2026-11-28). */
  imageEdge: 2048,
  jpegQuality: 85,
  /** Imports started but not processed yet, per restaurant. */
  maxOpen: 3,
  /** Days the files and the document are kept. */
  keepDays: 30,
  /** Claude calls in flight per import. */
  concurrency: 3,
} as const;

/** Claude's base64 image limit is 5 MB; stay under it. */
const MAX_IMAGE_BYTES = 4_500_000;

/** `progress.stage` while an import is `processing` (shown live in the owner app). */
export type ImportStage = "preparing" | "reading" | "organizing";

export type ImportStatus ="uploading" | "queued" | "processing" | "ready_for_review" | "committed" | "failed" | "discarded";

/** The Storage objects of an import (tests pass a fake). */
export interface ImportStore {
  stat(path: string): Promise<{ size: number } | null>;
  read(path: string): Promise<Buffer>;
  deletePrefix(prefix: string): Promise<void>;
}

export interface ImportDeps extends ClaudeDeps {
  store: ImportStore;
  clock?: () => Date;
}

const docId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const fileName = z.string().regex(/^[A-Za-z0-9_-]{1,64}\.(jpg|jpeg|png|webp|pdf)$/);

export const startImportSchema = z.object({ restaurantId: docId }).strict();
export const processImportSchema = z
  .object({
    restaurantId: docId,
    importId: docId,
    files: z
      .array(fileName)
      .min(1)
      .max(IMPORT_LIMITS.maxFiles)
      .refine((f) => new Set(f).size === f.length, "duplicate file"),
  })
  .strict();
export const discardImportSchema = z.object({ restaurantId: docId, importId: docId }).strict();

const commitItemSchema = z
  .object({
    name: z.string().trim().min(1).max(MENU_LIMITS.itemName),
    description: z.string().trim().max(MENU_LIMITS.itemDescription).default(""),
    priceMinor: z.number().int().min(0).max(MENU_LIMITS.maxPriceMinor),
    dietaryLabelId: docId,
    /** Keys into the commit's `tags` (M15). */
    tagKeys: z.array(z.string().min(1).max(20)).max(MENU_LIMITS.maxTags).default([]),
  })
  .strict();

const commitTagSchema = z
  .object({
    key: z.string().min(1).max(20),
    name: tagName,
    /** A platform or restaurant tag; null creates a restaurant tag. */
    existingTagId: docId.nullable().default(null),
  })
  .strict();

export const commitImportSchema = z
  .object({
    restaurantId: docId,
    importId: docId,
    categories: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(MENU_LIMITS.categoryName),
            description: z.string().trim().max(MENU_LIMITS.categoryDescription).default(""),
            existingCategoryId: docId.nullable().default(null),
            items: z.array(commitItemSchema).min(1).max(MAX_IMPORT_ITEMS),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_IMPORT_CATEGORIES)
      .refine((cs) => cs.reduce((n, c) => n + c.items.length, 0) <= MAX_IMPORT_ITEMS, "too many dishes"),
    tags: z
      .array(commitTagSchema)
      .max(40)
      .default([])
      .refine((ts) => new Set(ts.map((t) => t.key)).size === ts.length, "duplicate tag key"),
  })
  .strict()
  .superRefine((v, ctx) => {
    const keys = new Set(v.tags.map((t) => t.key));
    if (v.categories.some((c) => c.items.some((i) => i.tagKeys.some((k) => !keys.has(k))))) {
      ctx.addIssue({ code: "custom", message: "unknown tag key", path: ["categories"] });
    }
  });

const importRef = (db: Firestore, rid: string, id: string) => db.doc(`restaurants/${rid}/menuImports/${id}`);
export const importPrefix = (rid: string, id: string) => `restaurants/${rid}/menu-imports/${id}/`;

function dataOf(snap: { exists: boolean; data(): Data | undefined }): Data | undefined {
  return snap.exists ? snap.data() : undefined;
}

function nowOf(deps: { clock?: () => Date }): Date {
  return deps.clock?.() ?? new Date();
}

async function auditAdmin(db: Firestore, caller: AiCaller, action: string, details: Data): Promise<void> {
  if (caller.role !== "platformAdmin") return;
  await writeAudit(
    { actorUid: caller.uid, actorRole: "platformAdmin", action, restaurantId: caller.restaurantId, target: `restaurants/${caller.restaurantId}`, details },
    { db: db as never },
  );
}

/**
 * Callable `startMenuImport`: a new import the owner may upload files to.
 *
 * @return `{importId, maxFiles, maxFileBytes}`.
 * @throws `already-exists` when {@link IMPORT_LIMITS.maxOpen} imports are still open.
 */
export async function startMenuImport(db: Firestore, auth: CallerAuth | undefined | null, data: unknown, deps: { clock?: () => Date } = {}): Promise<{ importId: string; maxFiles: number; maxFileBytes: number }> {
  assertSignedIn(auth);
  const input = parseInput(startImportSchema, data);
  const caller = await assertAiCaller(auth, input.restaurantId, "menuImport", { db: db as never });
  const now = nowOf(deps);
  const col = db.collection(`restaurants/${input.restaurantId}/menuImports`);
  const ref = col.doc();
  await db.runTransaction(async (tx) => {
    const open = await tx.get(col.where("status", "in", ["uploading", "queued", "processing"]).limit(IMPORT_LIMITS.maxOpen));
    if (open.size >= IMPORT_LIMITS.maxOpen) {
      throw appError("already-exists", "Finish or discard your other menu imports first.", { open: open.size });
    }
    tx.create(ref, {
      status: "uploading" satisfies ImportStatus,
      files: [],
      createdBy: caller.uid,
      createdByRole: caller.role,
      createdAt: Timestamp.fromDate(now),
      updatedAt: Timestamp.fromDate(now),
      expireAt: Timestamp.fromMillis(now.getTime() + IMPORT_LIMITS.keepDays * 86_400_000),
    });
  });
  return { importId: ref.id, maxFiles: IMPORT_LIMITS.maxFiles, maxFileBytes: IMPORT_LIMITS.maxFileBytes };
}

/**
 * Callable `processMenuImport`: the files are uploaded; read them.
 *
 * Checks every file exists and is at most 10 MB, reserves one unit of the
 * day's import quota and sets `queued` (the trigger does the rest).
 *
 * @return `{status: "queued"}`.
 */
export async function processMenuImport(db: Firestore, auth: CallerAuth | undefined | null, data: unknown, deps: Pick<ImportDeps, "store" | "clock">): Promise<{ status: "queued" }> {
  assertSignedIn(auth);
  const input = parseInput(processImportSchema, data);
  const caller = await assertAiCaller(auth, input.restaurantId, "menuImport", { db: db as never });
  const ref = importRef(db, input.restaurantId, input.importId);
  const doc = dataOf(await ref.get());
  if (!doc) throw appError("not-found", "Import not found.");
  if (doc.status !== "uploading") throw appError("invalid-input", "This import was already sent.", { status: doc.status });

  const prefix = importPrefix(input.restaurantId, input.importId);
  const files: { name: string; size: number }[] = [];
  for (const name of input.files) {
    const stat = await deps.store.stat(prefix + name);
    if (!stat) throw appError("invalid-input", "A file is missing. Upload it again.", { file: name });
    if (stat.size > IMPORT_LIMITS.maxFileBytes) throw appError("invalid-input", "A file is larger than 10 MB.", { file: name });
    files.push({ name, size: stat.size });
  }

  const now = nowOf(deps);
  const quota = await reserveQuota(db, {
    restaurantId: input.restaurantId,
    feature: "menuImport",
    limit: caller.access.dailyLimit,
    timeZone: typeof caller.restaurant.timezone === "string" ? caller.restaurant.timezone : undefined,
    now,
  });
  try {
    await db.runTransaction(async (tx) => {
      const s = dataOf(await tx.get(ref));
      if (s?.status !== "uploading") throw appError("invalid-input", "This import was already sent.", { status: s?.status });
      tx.update(ref, {
        status: "queued" satisfies ImportStatus,
        files,
        quotaDay: quota.day,
        queuedAt: Timestamp.fromDate(now),
        updatedAt: Timestamp.fromDate(now),
      });
    });
  } catch (error) {
    await quota.release();
    throw error;
  }
  await auditAdmin(db, caller, "ai.menuImport", { importId: input.importId, files: files.length });
  return { status: "queued" };
}

// ---- Pages -------------------------------------------------------------------

export type FileKind = "jpeg" | "png" | "webp" | "pdf";

/** The real type from the first bytes (never the name or content type). */
export function sniffImportFile(bytes: Uint8Array): FileKind | null {
  const image = sniffImageFormat(bytes);
  if (image) return image;
  return bytes.length >= 5 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-" ? "pdf" : null;
}

/** A photo as Claude gets it: EXIF-rotated, at most 2048 px, JPEG q85, no metadata. */
export async function prepareImage(bytes: Buffer): Promise<Buffer> {
  const encode = (quality: number) =>
    sharp(bytes, { limitInputPixels: 100_000_000, failOn: "error" })
      .rotate()
      .resize({ width: IMPORT_LIMITS.imageEdge, height: IMPORT_LIMITS.imageEdge, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality, chromaSubsampling: "4:4:4" })
      .toBuffer();
  let out = await encode(IMPORT_LIMITS.jpegQuality);
  if (out.length > MAX_IMAGE_BYTES) out = await encode(70);
  return out;
}

/** Each page of a PDF as its own one-page PDF. */
export async function splitPdf(bytes: Buffer, maxPages: number): Promise<Buffer[]> {
  const source = await PDFDocument.load(bytes, { updateMetadata: false });
  const count = source.getPageCount();
  if (count > maxPages) {
    throw appError("invalid-input", "The PDF has too many pages.", { pages: count, max: maxPages });
  }
  const out: Buffer[] = [];
  for (let i = 0; i < count; i++) {
    const page = await PDFDocument.create();
    const [copy] = await page.copyPages(source, [i]);
    page.addPage(copy);
    out.push(Buffer.from(await page.save()));
  }
  return out;
}

export interface PreparedPage {
  /** Index into `files`. */
  file: number;
  block: BetaContentBlockParam;
}

/**
 * Turns the uploaded files into page blocks, in upload order. An unreadable
 * file is skipped with a warning; a PDF over the page limit fails the import.
 */
export async function preparePages(files: Buffer[]): Promise<{ pages: PreparedPage[]; warnings: string[] }> {
  const pages: PreparedPage[] = [];
  const warnings: string[] = [];
  for (let f = 0; f < files.length; f++) {
    const kind = sniffImportFile(files[f]);
    const left = IMPORT_LIMITS.maxPages - pages.length;
    if (left <= 0) {
      warnings.push("too-many-pages");
      break;
    }
    try {
      if (kind === "pdf") {
        for (const p of await splitPdf(files[f], left)) {
          pages.push({ file: f, block: { type: "document", source: { type: "base64", media_type: "application/pdf", data: p.toString("base64") } } });
        }
      } else if (kind) {
        const jpeg = await prepareImage(files[f]);
        pages.push({ file: f, block: { type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpeg.toString("base64") } } });
      } else {
        warnings.push(`file-unreadable:${f + 1}`);
      }
    } catch (error) {
      if (appErrorCodeOf(error) === "invalid-input") throw error;
      warnings.push(`file-unreadable:${f + 1}`);
    }
  }
  return { pages, warnings };
}

// ---- Worker ------------------------------------------------------------------

/** A `processing` claim older than this is taken over (a crashed run). */
const PROCESSING_LEASE_MS = 15 * 60_000;

/** The name for dishes printed before any heading. */
export const UNTITLED_CATEGORY = "Menu";

/**
 * Trigger body: reads a `queued` import. Claims it first (`processing`), so
 * a repeated trigger never runs it twice.
 *
 * - No readable page, or no dish on any page: `failed` and the quota unit
 *   is given back.
 * - Otherwise `ready_for_review` with `result` (see `mergePages`); pages
 *   that failed are listed in `result.warnings`.
 *
 * @return The final status, or null when another run has it.
 */
export async function runMenuImport(db: Firestore, ref: DocumentReference, deps: ImportDeps): Promise<ImportStatus | null> {
  const now = nowOf(deps);
  const rid = ref.parent.parent?.id ?? "";
  const claimed = await db.runTransaction(async (tx) => {
    const s = dataOf(await tx.get(ref));
    if (!s) return null;
    const since = s.processingAt instanceof Timestamp ? s.processingAt.toMillis() : 0;
    const free = s.status === "queued" || (s.status === "processing" && now.getTime() - since > PROCESSING_LEASE_MS);
    if (!free) return null;
    tx.update(ref, {
      status: "processing",
      processingAt: Timestamp.fromDate(now),
      progress: { stage: "preparing" satisfies ImportStage, pagesTotal: 0, pagesDone: 0 },
      updatedAt: Timestamp.fromDate(now),
    });
    return s;
  });
  if (!claimed) return null;

  const fail = async (code: string) => {
    await ref.update({ status: "failed", error: code, updatedAt: Timestamp.fromDate(nowOf(deps)) });
    if (typeof claimed.quotaDay === "string") {
      await db
        .doc(`restaurants/${rid}/aiUsageDaily/${claimed.quotaDay}`)
        .set({ counts: { menuImport: FieldValue.increment(-1) } }, { merge: true })
        .catch(() => undefined);
    }
    logger.warn("ai.menuImport.failed", { restaurantId: rid, importId: ref.id, code });
    return "failed" as const;
  };

  // Progress shown live in the owner app. Best effort: a failed write never
  // fails the import.
  const setProgress = async (fields: Data) => {
    const data = "stage" in fields ? { progress: fields } : fields;
    await ref.update({ ...data, updatedAt: Timestamp.fromDate(nowOf(deps)) }).catch(() => undefined);
  };

  try {
    const restaurant = dataOf(await db.doc(`restaurants/${rid}`).get()) ?? {};
    const currency = typeof restaurant.currency === "string" ? restaurant.currency : "INR";
    const timeZone = typeof restaurant.timezone === "string" ? restaurant.timezone : undefined;
    const files = (Array.isArray(claimed.files) ? claimed.files : []) as { name: string }[];
    const buffers = await Promise.all(files.map((f) => deps.store.read(importPrefix(rid, ref.id) + f.name)));
    const prepared = await preparePages(buffers);
    if (prepared.pages.length === 0) return await fail("no-readable-page");
    await setProgress({ stage: "reading", pagesTotal: prepared.pages.length, pagesDone: 0 });

    const recordUsage = deps.recordUsage ?? firestoreUsageRecorder(db, deps.clock);
    let lastError: unknown;
    let model = "";
    const settled = await pool(prepared.pages, IMPORT_LIMITS.concurrency, async (page) => {
      const index = prepared.pages.indexOf(page);
      const r = await callStructured(
        {
          feature: "menuImport",
          restaurantId: rid,
          timeZone,
          tier: "quality",
          promptVersion: MENU_IMPORT_PROMPT_VERSION,
          system: menuImportSystem(),
          messages: [{ role: "user", content: [page.block, { type: "text", text: menuImportUserText({ index, total: prepared.pages.length }) }] }],
          schema: importedPageSchema,
          maxTokens: MAX_TOKENS.menuPage,
          timeoutMs: TIMEOUT_MS.vision,
        },
        { ...deps, recordUsage },
      );
      model = r.model;
      await setProgress({ "progress.pagesDone": FieldValue.increment(1) });
      return r.data;
    });
    const pages: (ImportedPage | null)[] = settled.map((s) => {
      if (s.status === "fulfilled") return s.value;
      lastError = s.reason;
      return null;
    });
    if (pages.every((p) => p === null)) return await fail(appErrorCodeOf(lastError) ?? "ai-failed");

    const [labels, categories, items, platformTags, ownTags] = await Promise.all([
      db.collection("dietaryLabels").get(),
      db.collection(`restaurants/${rid}/categories`).get(),
      db.collection(`restaurants/${rid}/items`).where("deletedAt", "==", null).get(),
      db.collection("itemTags").get(),
      db.collection(`restaurants/${rid}/tags`).get(),
    ]);
    const existingCategories = categories.docs.filter((d) => isLive(d.data())).map((d) => ({ id: d.id, name: String(d.get("name") ?? "") }));
    let result: ImportResult = mergePages(pages, {
      currency,
      labels: labelIdsByIcon(labels.docs.map((d) => ({ id: d.id, data: d.data() }))),
      existingCategories,
      existingItems: items.docs.map((d) => ({ id: d.id, name: String(d.get("name") ?? "") })),
      untitledCategory: UNTITLED_CATEGORY,
    });
    result.warnings.unshift(...prepared.warnings);
    if (result.categories.length === 0) return await fail("nothing-found");

    // M15: one more call sorts the dishes into logical categories and
    // proposes tags. If it fails, the owner reviews the printed grouping.
    const known: KnownTag[] = [
      ...platformTags.docs.filter((d) => d.get("retired") !== true).map((d) => ({ id: d.id, name: String(d.get("name") ?? ""), platform: true })),
      ...ownTags.docs.filter((d) => isLive(d.data())).map((d) => ({ id: d.id, name: String(d.get("name") ?? ""), platform: false })),
    ].filter((t) => t.name !== "");
    await setProgress({ "progress.stage": "organizing" satisfies ImportStage });
    result = await organizeImport(result, { existingCategories, tags: known }, { ...deps, recordUsage }, rid, timeZone);

    await ref.update({
      status: "ready_for_review" satisfies ImportStatus,
      result: { ...result, currency, pages: prepared.pages.map((p) => p.file) },
      model,
      promptVersion: MENU_IMPORT_PROMPT_VERSION,
      organizePromptVersion: result.organized ? MENU_ORGANIZE_PROMPT_VERSION : null,
      updatedAt: Timestamp.fromDate(nowOf(deps)),
    });
    logger.info("ai.menuImport.ready", {
      restaurantId: rid,
      importId: ref.id,
      pages: prepared.pages.length,
      categories: result.categories.length,
      items: result.categories.reduce((n, c) => n + c.items.length, 0),
    });
    return "ready_for_review";
  } catch (error) {
    return fail(appErrorCodeOf(error) ?? "internal");
  }
}

/**
 * The organise step (M15): one Claude call over every dish. Never fails the
 * import: on any error the merged result is returned with the warning
 * `organize-failed`.
 */
export async function organizeImport(result: ImportResult, ctx: OrganizeContext, deps: ClaudeDeps, restaurantId: string, timeZone?: string): Promise<ImportResult> {
  try {
    const r = await callStructured(
      {
        feature: "menuImport",
        restaurantId,
        timeZone,
        tier: "quality",
        promptVersion: MENU_ORGANIZE_PROMPT_VERSION,
        system: menuOrganizeSystem(),
        messages: [{ role: "user", content: [{ type: "text", text: menuOrganizeUserText(organizeInput(result, ctx)) }] }],
        schema: organizeAnswerSchema,
        maxTokens: MAX_TOKENS.menuOrganize,
        timeoutMs: TIMEOUT_MS.organize,
      },
      deps,
    );
    return applyOrganize(result, r.data, ctx);
  } catch (error) {
    logger.warn("ai.menuImport.organizeFailed", { restaurantId, code: appErrorCodeOf(error) ?? "internal" });
    return { ...result, warnings: [...result.warnings, "organize-failed"] };
  }
}

// ---- Commit and discard ------------------------------------------------------

/**
 * Callable `commitMenuImport`: writes the reviewed dishes.
 *
 * One transaction: the plan's item and category limits (BR-011, as
 * `createItem`), every dietary label must exist and not be retired, target
 * categories must be live. New categories start inactive; dishes are draft
 * until the next publish. Works after a downgrade (no Claude call), but the
 * plan limits still apply.
 *
 * @return The new category and item ids.
 */
export async function commitMenuImport(db: Firestore, auth: CallerAuth | undefined | null, data: unknown, deps: { clock?: () => Date } = {}): Promise<{ categoryIds: string[]; itemIds: string[]; tagIds: string[] }> {
  assertSignedIn(auth);
  const input = parseInput(commitImportSchema, data);
  const caller = await assertAiCaller(auth, input.restaurantId, "menuImport", { db: db as never, requireEnabled: false });
  const rid = input.restaurantId;
  const root = db.doc(`restaurants/${rid}`);
  const ref = importRef(db, rid, input.importId);
  const categoriesCol = root.collection("categories");
  const itemsCol = root.collection("items");
  const labelIds = [...new Set(input.categories.flatMap((c) => c.items.map((i) => i.dietaryLabelId)))];
  const now = nowOf(deps);

  const out = await db.runTransaction(async (tx) => {
    const [importSnap, rootSnap, ...labelSnaps] = await tx.getAll(ref, root, ...labelIds.map((id) => db.doc(`dietaryLabels/${id}`)));
    const imp = dataOf(importSnap);
    if (!imp) throw appError("not-found", "Import not found.");
    if (imp.status !== "ready_for_review") throw appError("invalid-input", "This import is not waiting for review.", { status: imp.status });
    const bad = labelSnaps.findIndex((s) => !s.exists || s.get("retired") === true);
    if (bad >= 0) throw appError("invalid-input", "Unknown dietary label.", { field: "dietaryLabelId", id: labelIds[bad] });

    const [allCategories, allItems] = await Promise.all([tx.get(categoriesCol), tx.get(itemsCol)]);
    const liveCategories = new Map(allCategories.docs.filter((d) => isLive(d.data())).map((d) => [d.id, d]));
    for (const c of input.categories) {
      if (c.existingCategoryId && !liveCategories.has(c.existingCategoryId)) {
        throw appError("category-deleted", "A category was deleted. Review the import again.", { categoryId: c.existingCategoryId });
      }
    }

    const restaurant = dataOf(rootSnap) ?? {};
    const planId = typeof restaurant.planId === "string" ? restaurant.planId : "free";
    const limits = await getPlanLimits(async (path) => dataOf(await tx.get(db.doc(path))), planId);
    const liveItemCount = allItems.docs.filter((d) => isLive(d.data())).length;
    const newItems = input.categories.reduce((n, c) => n + c.items.length, 0);
    const newCategories = input.categories.filter((c) => !c.existingCategoryId).length;
    assertWithinLimit("items", liveItemCount, newItems, limits, planId);
    assertWithinLimit("categories", liveCategories.size, newCategories, limits, planId);

    // M15: tags. Existing ones must still exist; new names reuse a live
    // restaurant tag with the same name, else become new restaurant tags.
    const usedKeys = new Set(input.categories.flatMap((c) => c.items.flatMap((i) => i.tagKeys)));
    const usedTags = input.tags.filter((t) => usedKeys.has(t.key));
    await assertTagIds(tx, db, rid, [...new Set(usedTags.flatMap((t) => (t.existingTagId ? [t.existingTagId] : [])))]);
    const ownTags = await tx.get(tagsCol(db, rid));
    const liveOwnTags = ownTags.docs.filter((d) => isLive(d.data()));
    const ownByKey = new Map(liveOwnTags.map((d) => [String(d.get("nameKey") ?? tagKey(String(d.get("name") ?? ""))), d.id]));
    const tagIdByKey = new Map<string, string>();
    const newTagDocs: { ref: DocumentReference; name: string; nameKey: string }[] = [];
    for (const t of usedTags) {
      if (t.existingTagId) {
        tagIdByKey.set(t.key, t.existingTagId);
        continue;
      }
      const k = tagKey(t.name);
      if (!k) throw appError("invalid-input", "Tag name needs a letter or digit.", { field: "tags" });
      const had = ownByKey.get(k);
      if (had) {
        tagIdByKey.set(t.key, had);
        continue;
      }
      const tref = tagsCol(db, rid).doc();
      newTagDocs.push({ ref: tref, name: t.name, nameKey: k });
      ownByKey.set(k, tref.id);
      tagIdByKey.set(t.key, tref.id);
    }
    if (liveOwnTags.length + newTagDocs.length > TAG_LIMITS.maxPerRestaurant) {
      throw appError("limit-reached", `A restaurant can have ${TAG_LIMITS.maxPerRestaurant} tags.`, { limit: "tags", max: TAG_LIMITS.maxPerRestaurant });
    }

    const stamp = FieldValue.serverTimestamp();
    let tagSequence = ownTags.docs.reduce((m, d) => Math.max(m, Number(d.get("sequence")) || 0), 0);
    newTagDocs.forEach((t, n) => {
      tagSequence += SEQUENCE_GAP;
      tx.create(t.ref, {
        name: t.name,
        nameKey: t.nameKey,
        color: tagColorFor(ownTags.size + n),
        sequence: tagSequence,
        deletedAt: null,
        createdAt: stamp,
        updatedAt: stamp,
        importId: input.importId,
      });
    });
    let categorySequence = nextSequence(allCategories.docs.map((d) => d.data()));
    const categoryIds: string[] = [];
    const itemIds: string[] = [];
    for (const c of input.categories) {
      let categoryId = c.existingCategoryId;
      if (!categoryId) {
        const cref = categoriesCol.doc();
        tx.create(cref, {
          name: c.name,
          description: c.description,
          image: null,
          sequence: categorySequence,
          // Decision 2026-11-28: imported categories stay hidden until the owner turns them on.
          active: false,
          deletedAt: null,
          createdAt: stamp,
          updatedAt: stamp,
          importId: input.importId,
        });
        categorySequence += SEQUENCE_GAP;
        categoryId = cref.id;
        categoryIds.push(categoryId);
      }
      let itemSequence = nextSequence(allItems.docs.filter((d) => d.get("categoryId") === categoryId).map((d) => d.data()));
      for (const item of c.items) {
        const iref = itemsCol.doc();
        tx.create(iref, {
          categoryId,
          name: item.name,
          description: item.description,
          image: null,
          priceMinor: item.priceMinor,
          dietaryLabelId: item.dietaryLabelId,
          tagIds: [...new Set(item.tagKeys.map((k) => tagIdByKey.get(k)).filter((id): id is string => !!id))],
          available: true,
          featured: false,
          sequence: itemSequence,
          hiddenOverLimit: false,
          deletedAt: null,
          deletedWith: null,
          createdAt: stamp,
          updatedAt: stamp,
          importId: input.importId,
        });
        itemSequence += SEQUENCE_GAP;
        itemIds.push(iref.id);
      }
    }
    tx.update(root, {
      "counts.items": liveItemCount + newItems,
      "counts.categories": liveCategories.size + newCategories,
      "draftUpdatedAt": stamp,
    });
    tx.update(ref, {
      status: "committed" satisfies ImportStatus,
      committedAt: Timestamp.fromDate(now),
      committedBy: caller.uid,
      created: { categories: categoryIds.length, items: itemIds.length, tags: newTagDocs.length },
      updatedAt: Timestamp.fromDate(now),
    });
    return { categoryIds, itemIds, tagIds: newTagDocs.map((t) => t.ref.id) };
  });

  await auditAdmin(db, caller, "ai.menuImportCommit", { importId: input.importId, items: out.itemIds.length });
  return out;
}

/**
 * Callable `discardMenuImport`: drops an import that is not being read.
 * The files are deleted now; the document stays (status `discarded`) until
 * the 30-day purge.
 */
export async function discardMenuImport(db: Firestore, auth: CallerAuth | undefined | null, data: unknown, deps: Pick<ImportDeps, "store" | "clock">): Promise<{ status: "discarded" }> {
  assertSignedIn(auth);
  const input = parseInput(discardImportSchema, data);
  await assertAiCaller(auth, input.restaurantId, "menuImport", { db: db as never, requireEnabled: false });
  const ref = importRef(db, input.restaurantId, input.importId);
  await db.runTransaction(async (tx) => {
    const s = dataOf(await tx.get(ref));
    if (!s) throw appError("not-found", "Import not found.");
    if (!["uploading", "ready_for_review", "failed"].includes(String(s.status))) {
      throw appError("invalid-input", "This import can't be discarded now.", { status: s.status });
    }
    tx.update(ref, { status: "discarded", result: FieldValue.delete(), updatedAt: Timestamp.fromDate(nowOf(deps)) });
  });
  await deps.store.deletePrefix(importPrefix(input.restaurantId, input.importId));
  return { status: "discarded" };
}

/**
 * `purgeDaily`: imports started more than 30 days ago, with their files.
 *
 * @return How many were deleted.
 */
export async function purgeMenuImports(db: Firestore, now: Date, deletePrefix: (prefix: string) => Promise<void>): Promise<number> {
  const old = await db.collectionGroup("menuImports").where("expireAt", "<", Timestamp.fromDate(now)).limit(200).get();
  for (const d of old.docs) {
    const rid = d.ref.parent.parent?.id;
    if (rid) await deletePrefix(importPrefix(rid, d.id));
    await d.ref.delete();
  }
  return old.size;
}
