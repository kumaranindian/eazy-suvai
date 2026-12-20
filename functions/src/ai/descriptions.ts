/**
 * Feature 1: dish descriptions in English, Tamil and Arabic (M14).
 *
 * Flow: the owner (or a platform admin, for support) asks for a description
 * of one dish, or of many. Claude writes a draft into
 * `restaurants/{rid}/aiDescriptions/{iid}`; nothing changes on the menu. The
 * owner then approves (optionally after editing) or discards it. Approving
 * writes the English into the item's `description` and the Tamil and Arabic
 * into `restaurants/{rid}/translations/{iid}`; both reach customers with the
 * next publish, like any other draft change.
 *
 * Bulk runs of up to {@link SYNC_BULK_MAX} dishes run here, five at a time.
 * Larger runs go to the Message Batches API (half the price, results within
 * 24 hours) and `pollAiBatches` writes the drafts when the batch ends.
 */
import { FieldValue, Timestamp, type DocumentReference, type Firestore } from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";
import { z } from "zod";

import { assertSignedIn, type CallerAuth } from "../lib/auth";
import { writeAudit } from "../lib/audit";
import { appError, appErrorCodeOf } from "../lib/errors";
import { parseInput } from "../lib/validation";
import { translationKey } from "../publishing/snapshot";
import { assertAiCaller, type AiCaller } from "./access";
import {
  buildParams,
  callStructured,
  checkMessage,
  defaultBatchesApi,
  usageOfMessage,
  withRetries,
  type BatchesApi,
  type ClaudeDeps,
  type StructuredRequest,
} from "./claudeClient";
import { MAX_TOKENS, TIMEOUT_MS } from "./config";
import {
  DESCRIPTION_LANGUAGES,
  DESCRIPTION_TONES,
  DESCRIPTIONS_PROMPT_VERSION,
  descriptionFactsSchema,
  descriptionInputHash,
  descriptionOutputSchema,
  descriptionSystem,
  descriptionUserText,
  scriptMatches,
  type DescriptionLanguage,
  type DescriptionOutput,
  type DishContext,
} from "./prompts/descriptions";
import { quotaLeft, reserveQuota } from "./quota";
import { firestoreUsageRecorder, type UsageRecorder } from "./usage";

type Data = Record<string, unknown>;

/** Bulk runs up to this size are done in the call; larger ones use the Batches API. */
export const SYNC_BULK_MAX = 20;
/** Claude calls in flight at once during a bulk run done in the call. */
export const BULK_CONCURRENCY = 5;
/** Most dishes in one bulk request (Pro allows 500 items). */
export const BULK_MAX = 500;

const docId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);

const languagesSchema = z
  .array(z.enum(DESCRIPTION_LANGUAGES))
  .min(1)
  .max(DESCRIPTION_LANGUAGES.length)
  .transform((ls) => DESCRIPTION_LANGUAGES.filter((l) => ls.includes(l)));

export const generateDescriptionSchema = z
  .object({
    restaurantId: docId,
    itemId: docId,
    tone: z.enum(DESCRIPTION_TONES).default("classic"),
    languages: languagesSchema.default([...DESCRIPTION_LANGUAGES]),
    facts: descriptionFactsSchema.default({}),
  })
  .strict();

export const generateForMenuSchema = z
  .object({
    restaurantId: docId,
    /** Only these dishes; otherwise every dish in the draft. */
    itemIds: z.array(docId).min(1).max(BULK_MAX).optional(),
    /** `missing`: dishes without a description and without a draft waiting. */
    scope: z.enum(["missing", "all"]).default("missing"),
    tone: z.enum(DESCRIPTION_TONES).default("classic"),
    languages: languagesSchema.default([...DESCRIPTION_LANGUAGES]),
  })
  .strict();

const editedText = z.string().trim().max(500);

export const reviewDescriptionSchema = z
  .object({
    restaurantId: docId,
    itemId: docId,
    action: z.enum(["approve", "discard"]),
    /** The owner's edited text, per language (approve only). */
    text: z.object({ en: editedText.optional(), ta: editedText.optional(), ar: editedText.optional() }).strict().optional(),
  })
  .strict();

export interface DescriptionDeps extends ClaudeDeps {
  batches?: BatchesApi;
  clock?: () => Date;
}

function dataOf(snap: { exists: boolean; data(): Data | undefined }): Data | undefined {
  return snap.exists ? snap.data() : undefined;
}

function isLive(d: Data | undefined): d is Data {
  return d !== undefined && (d.deletedAt === null || d.deletedAt === undefined);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

function recorderFor(db: Firestore, deps: DescriptionDeps): UsageRecorder {
  return deps.recordUsage ?? firestoreUsageRecorder(db, deps.clock);
}

/** Names of the category, dietary label and tags of each item, read once. */
async function lookups(db: Firestore, restaurantId: string, items: Data[]): Promise<{ categories: Map<string, string>; labels: Map<string, string>; tags: Map<string, string> }> {
  const ids = (key: "categoryId" | "dietaryLabelId") => [...new Set(items.map((i) => i[key]).filter((v): v is string => typeof v === "string" && v !== ""))];
  const tagIds = [...new Set(items.flatMap((i) => (Array.isArray(i.tagIds) ? i.tagIds.filter((t): t is string => typeof t === "string") : [])))];
  const read = async (paths: string[]) => {
    const out = new Map<string, string>();
    if (paths.length === 0) return out;
    const snaps = await db.getAll(...paths.map((p) => db.doc(p)));
    for (const s of snaps) {
      const name = str(s.get("name"));
      if (s.exists && name) out.set(s.id, name);
    }
    return out;
  };
  const [categories, labels, platformTags, ownTags] = await Promise.all([
    read(ids("categoryId").map((c) => `restaurants/${restaurantId}/categories/${c}`)),
    read(ids("dietaryLabelId").map((l) => `dietaryLabels/${l}`)),
    read(tagIds.map((t) => `itemTags/${t}`)),
    read(tagIds.map((t) => `restaurants/${restaurantId}/tags/${t}`)),
  ]);
  return { categories, labels, tags: new Map([...ownTags, ...platformTags]) };
}

/** The prompt input for one item. */
export function dishContext(
  restaurant: Data,
  item: Data,
  names: { categories: Map<string, string>; labels: Map<string, string>; tags: Map<string, string> },
  options: { tone: DishContext["tone"]; languages: DescriptionLanguage[]; facts?: DishContext["facts"] },
): DishContext {
  const tagIds = Array.isArray(item.tagIds) ? item.tagIds.filter((t): t is string => typeof t === "string") : [];
  return {
    restaurantName: str(restaurant.name) ?? "",
    businessType: str(restaurant.businessType) ?? "restaurant",
    country: str(restaurant.country),
    name: str(item.name) ?? "",
    category: typeof item.categoryId === "string" ? names.categories.get(item.categoryId) : undefined,
    dietaryLabel: typeof item.dietaryLabelId === "string" ? names.labels.get(item.dietaryLabelId) : undefined,
    tags: tagIds.map((t) => names.tags.get(t)).filter((t): t is string => !!t),
    currentDescription: str(item.description),
    facts: options.facts ?? {},
    tone: options.tone,
    languages: options.languages,
  };
}

/** The Claude request for one dish. */
export function descriptionRequest(ctx: DishContext, restaurantId: string, timeZone?: string): StructuredRequest<ReturnType<typeof descriptionOutputSchema>> {
  return {
    feature: "descriptions",
    restaurantId,
    timeZone,
    tier: "quality",
    promptVersion: DESCRIPTIONS_PROMPT_VERSION,
    system: descriptionSystem(),
    messages: [{ role: "user", content: descriptionUserText(ctx) }],
    schema: descriptionOutputSchema(ctx.languages),
    maxTokens: MAX_TOKENS.descriptions,
    timeoutMs: TIMEOUT_MS.text,
  };
}

/**
 * Checks what zod cannot: each language is written in its own script.
 *
 * @return The first language that is not, or undefined.
 */
export function wrongScript(output: DescriptionOutput, languages: readonly DescriptionLanguage[]): DescriptionLanguage | undefined {
  return languages.find((l) => !scriptMatches(l, output[l] ?? ""));
}

/** The `aiDescriptions/{iid}` document for a new draft. */
export function draftDoc(ctx: DishContext, output: DescriptionOutput, meta: { model: string; uid: string; role: AiCaller["role"]; now: Date; batchId?: string }): Data {
  const doc: Data = {
    status: "draft",
    tone: ctx.tone,
    languages: ctx.languages,
    facts: ctx.facts,
    model: meta.model,
    promptVersion: DESCRIPTIONS_PROMPT_VERSION,
    inputHash: descriptionInputHash(ctx),
    generatedAt: Timestamp.fromDate(meta.now),
    generatedBy: meta.uid,
    generatedByRole: meta.role,
    reviewedAt: null,
    reviewedBy: null,
  };
  for (const l of ctx.languages) doc[l] = output[l] ?? "";
  if (meta.batchId) doc.batchId = meta.batchId;
  return doc;
}

async function auditAdmin(db: Firestore, caller: AiCaller, action: string, details: Data): Promise<void> {
  if (caller.role !== "platformAdmin") return;
  await writeAudit(
    { actorUid: caller.uid, actorRole: "platformAdmin", action, restaurantId: caller.restaurantId, target: `restaurants/${caller.restaurantId}`, details },
    { db: db as never },
  );
}

/**
 * One description: Claude call, script check, draft written. The quota unit
 * must already be reserved by the caller.
 */
async function generateOne(db: Firestore, caller: AiCaller, itemId: string, ctx: DishContext, deps: DescriptionDeps): Promise<{ output: DescriptionOutput; model: string }> {
  const timeZone = str(caller.restaurant.timezone);
  const result = await callStructured(descriptionRequest(ctx, caller.restaurantId, timeZone), { ...deps, recordUsage: recorderFor(db, deps) });
  const bad = wrongScript(result.data, ctx.languages);
  if (bad) {
    logger.warn("ai.descriptions.wrongScript", { restaurantId: caller.restaurantId, language: bad });
    throw appError("ai-failed", "The AI returned text in the wrong language.", { feature: "descriptions", reason: "wrong-script" });
  }
  const now = deps.clock?.() ?? new Date();
  await db
    .doc(`restaurants/${caller.restaurantId}/aiDescriptions/${itemId}`)
    .set(draftDoc(ctx, result.data, { model: result.model, uid: caller.uid, role: caller.role, now }));
  return { output: result.data, model: result.model };
}

async function liveItem(db: Firestore, restaurantId: string, itemId: string): Promise<Data> {
  const item = dataOf(await db.doc(`restaurants/${restaurantId}/items/${itemId}`).get());
  if (!isLive(item)) throw appError("not-found", "Dish not found.", { itemId });
  return item;
}

/**
 * Callable `generateDishDescriptions`: a draft description for one dish.
 *
 * @param db Firestore.
 * @param auth The caller (owner of the restaurant, or a platform admin).
 * @param data `{restaurantId, itemId, tone?, languages?, facts?}`.
 * @param deps Test seams.
 * @return The draft text per language.
 */
export async function generateDishDescriptions(db: Firestore, auth: CallerAuth | undefined | null, data: unknown, deps: DescriptionDeps = {}): Promise<{ itemId: string; status: "draft"; text: DescriptionOutput; promptVersion: string }> {
  assertSignedIn(auth);
  const input = parseInput(generateDescriptionSchema, data);
  const caller = await assertAiCaller(auth, input.restaurantId, "descriptions", { db: db as never });
  const item = await liveItem(db, input.restaurantId, input.itemId);
  const names = await lookups(db, input.restaurantId, [item]);
  const ctx = dishContext(caller.restaurant, item, names, { tone: input.tone, languages: input.languages, facts: input.facts });
  if (!ctx.name) throw appError("invalid-input", "The dish needs a name first.", { itemId: input.itemId });

  const quota = await reserveQuota(db, {
    restaurantId: input.restaurantId,
    feature: "descriptions",
    limit: caller.access.dailyLimit,
    timeZone: str(caller.restaurant.timezone),
    now: deps.clock?.(),
  });
  try {
    const { output } = await generateOne(db, caller, input.itemId, ctx, deps);
    await auditAdmin(db, caller, "ai.descriptionsGenerate", { itemIds: [input.itemId] });
    return { itemId: input.itemId, status: "draft", text: output, promptVersion: DESCRIPTIONS_PROMPT_VERSION };
  } catch (error) {
    await quota.release();
    throw error;
  }
}

/** Runs `tasks` with at most `limit` in flight. */
export async function pool<T, R>(tasks: readonly T[], limit: number, run: (t: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < tasks.length; i = next++) {
      try {
        results[i] = { status: "fulfilled", value: await run(tasks[i]) };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

export type BulkResult =
  | { mode: "none"; count: 0 }
  | { mode: "sync"; count: number; succeeded: string[]; failed: { itemId: string; code: string }[]; skipped: number }
  | { mode: "batch"; count: number; batchId: string; skipped: number };

/**
 * Callable `generateDescriptionsForMenu`: drafts for many dishes.
 *
 * Runs for as many dishes as today's quota still allows, in menu order;
 * `skipped` counts the dishes left for another day. Only a quota with
 * nothing left is refused. One unit per dish is reserved up front. Up to
 * {@link SYNC_BULK_MAX}
 * dishes are written before it returns; units of dishes that fail are given
 * back. Larger runs are sent as one Message Batch; only one batch may run per
 * restaurant at a time.
 *
 * @param db Firestore.
 * @param auth The caller.
 * @param data `{restaurantId, itemIds?, scope?, tone?, languages?}`.
 * @param deps Test seams.
 * @return What happened (`none`, `sync` with per-dish results, or `batch`).
 */
export async function generateDescriptionsForMenu(db: Firestore, auth: CallerAuth | undefined | null, data: unknown, deps: DescriptionDeps = {}): Promise<BulkResult> {
  assertSignedIn(auth);
  const input = parseInput(generateForMenuSchema, data);
  const caller = await assertAiCaller(auth, input.restaurantId, "descriptions", { db: db as never });
  const root = `restaurants/${input.restaurantId}`;

  const [itemsSnap, draftsSnap] = await Promise.all([
    db.collection(`${root}/items`).where("deletedAt", "==", null).get(),
    db.collection(`${root}/aiDescriptions`).where("status", "==", "draft").get(),
  ]);
  const waiting = new Set(draftsSnap.docs.map((d) => d.id));
  const wanted = input.itemIds ? new Set(input.itemIds) : null;
  const items = itemsSnap.docs
    .filter((d) => (wanted ? wanted.has(d.id) : true))
    .filter((d) => str(d.get("name")))
    .filter((d) => input.scope === "all" || (!str(d.get("description")) && !waiting.has(d.id)))
    .slice(0, BULK_MAX)
    .map((d) => ({ id: d.id, data: d.data() as Data }));
  if (items.length === 0) return { mode: "none", count: 0 };

  // Fit the run to what is left today instead of refusing it outright.
  const limit = caller.access.dailyLimit;
  const { left, used } = await quotaLeft(db, {
    restaurantId: input.restaurantId,
    feature: "descriptions",
    limit,
    timeZone: str(caller.restaurant.timezone),
    now: deps.clock?.(),
  });
  if (left === 0) throw appError("ai-quota-reached", "Today's AI limit is reached.", { feature: "descriptions", limit, used });
  const skipped = Math.max(0, items.length - left);
  if (skipped > 0) items.length = left;

  const names = await lookups(db, input.restaurantId, items.map((i) => i.data));
  const contexts = items.map((i) => ({
    id: i.id,
    ctx: dishContext(caller.restaurant, i.data, names, { tone: input.tone, languages: input.languages }),
  }));

  if (contexts.length > SYNC_BULK_MAX) {
    const batchId = await submitDescriptionBatch(db, caller, contexts, input, deps);
    await auditAdmin(db, caller, "ai.descriptionsBatch", { count: contexts.length, batchId });
    return { mode: "batch", count: contexts.length, batchId, skipped };
  }

  const quota = await reserveQuota(db, {
    restaurantId: input.restaurantId,
    feature: "descriptions",
    limit: caller.access.dailyLimit,
    units: contexts.length,
    timeZone: str(caller.restaurant.timezone),
    now: deps.clock?.(),
  });
  const settled = await pool(contexts, BULK_CONCURRENCY, (c) => generateOne(db, caller, c.id, c.ctx, deps));
  const succeeded: string[] = [];
  const failed: { itemId: string; code: string }[] = [];
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") succeeded.push(contexts[i].id);
    else failed.push({ itemId: contexts[i].id, code: appErrorCodeOf(r.reason) ?? "ai-failed" });
  });
  if (failed.length > 0) await quota.release(failed.length);
  await auditAdmin(db, caller, "ai.descriptionsGenerate", { itemIds: succeeded });
  return { mode: "sync", count: contexts.length, succeeded, failed, skipped };
}

// ---- Batches ----------------------------------------------------------------

export type BatchStatus = "submitting" | "in_progress" | "processing" | "ended" | "failed";

/**
 * Sends a Message Batch. The `aiBatches/{id}` document is created first
 * (status `submitting`) in a transaction that refuses while another batch
 * of the restaurant is open, then updated with the Anthropic batch id.
 * Request `custom_id`s are the item's index (`i0`, `i1`, …) in `itemIds`.
 */
async function submitDescriptionBatch(
  db: Firestore,
  caller: AiCaller,
  contexts: { id: string; ctx: DishContext }[],
  input: z.infer<typeof generateForMenuSchema>,
  deps: DescriptionDeps,
): Promise<string> {
  const now = deps.clock?.() ?? new Date();
  const col = db.collection(`restaurants/${caller.restaurantId}/aiBatches`);
  const ref = col.doc();
  await db.runTransaction(async (tx) => {
    const open = await tx.get(col.where("status", "in", ["submitting", "in_progress", "processing"]).limit(1));
    if (!open.empty) {
      throw appError("already-exists", "A bulk description run is already in progress.", { batchId: open.docs[0].id });
    }
    tx.create(ref, {
      feature: "descriptions",
      status: "submitting" satisfies BatchStatus,
      itemIds: contexts.map((c) => c.id),
      inputHashes: contexts.map((c) => descriptionInputHash(c.ctx)),
      tone: input.tone,
      languages: input.languages,
      promptVersion: DESCRIPTIONS_PROMPT_VERSION,
      requestedBy: caller.uid,
      requestedByRole: caller.role,
      counts: { total: contexts.length, succeeded: 0, failed: 0 },
      submittedAt: Timestamp.fromDate(now),
      updatedAt: Timestamp.fromDate(now),
    });
  });

  let quota: Awaited<ReturnType<typeof reserveQuota>> | undefined;
  try {
    quota = await reserveQuota(db, {
      restaurantId: caller.restaurantId,
      feature: "descriptions",
      limit: caller.access.dailyLimit,
      units: contexts.length,
      timeZone: str(caller.restaurant.timezone),
      now,
    });
    const env = deps.env ?? process.env;
    const timeZone = str(caller.restaurant.timezone);
    const requests = contexts.map((c, i) => ({
      custom_id: `i${i}`,
      params: buildParams(descriptionRequest(c.ctx, caller.restaurantId, timeZone), env, { batch: true }),
    }));
    const api = deps.batches ?? defaultBatchesApi();
    const batch = await withRetries("descriptions", () => api.create({ requests }, { timeout: TIMEOUT_MS.text, maxRetries: 0 }), deps);
    await ref.update({
      status: "in_progress" satisfies BatchStatus,
      anthropicBatchId: batch.id,
      quotaDay: quota.day,
      updatedAt: Timestamp.fromDate(deps.clock?.() ?? new Date()),
    });
    logger.info("ai.batch.submitted", { restaurantId: caller.restaurantId, batchId: ref.id, count: contexts.length });
    return ref.id;
  } catch (error) {
    await quota?.release();
    await ref.delete().catch(() => undefined);
    throw error;
  }
}

/** A batch older than this without ending is marked failed (the API ends them within 24 h). */
const BATCH_GIVE_UP_MS = 30 * 3_600_000;
/** A `processing` claim older than this is taken over by the next poll. */
const PROCESSING_LEASE_MS = 10 * 60_000;

/**
 * Checks one open batch and, when it has ended, writes the drafts.
 *
 * The batch is claimed (`processing` with a lease) in a transaction, so two
 * overlapping polls never write the same results twice. A draft the owner
 * regenerated after the batch was sent is not overwritten. Quota units of
 * dishes that failed are given back.
 *
 * @param db Firestore.
 * @param ref `restaurants/{rid}/aiBatches/{id}`.
 * @param deps Batches API, usage recorder and clock.
 * @return The batch status after this check.
 */
export async function pollDescriptionBatch(db: Firestore, ref: DocumentReference, deps: DescriptionDeps = {}): Promise<BatchStatus> {
  const now = deps.clock?.() ?? new Date();
  const restaurantId = ref.parent.parent?.id ?? "";
  const api = deps.batches ?? defaultBatchesApi();

  const snap = await ref.get();
  const batch = dataOf(snap);
  if (!batch || typeof batch.anthropicBatchId !== "string") return (batch?.status as BatchStatus) ?? "failed";
  const submittedAt = batch.submittedAt instanceof Timestamp ? batch.submittedAt.toMillis() : now.getTime();

  const remote = await withRetries("descriptions", () => api.retrieve(batch.anthropicBatchId as string, undefined, { timeout: TIMEOUT_MS.text, maxRetries: 0 }), deps);
  if (remote.processing_status !== "ended") {
    if (now.getTime() - submittedAt > BATCH_GIVE_UP_MS) {
      await ref.update({ status: "failed", error: "timeout", updatedAt: Timestamp.fromDate(now) });
      return "failed";
    }
    await ref.update({ "counts.processing": remote.request_counts.processing, updatedAt: Timestamp.fromDate(now) });
    return "in_progress";
  }

  // Claim it, so an overlapping poll leaves it alone.
  const claimed = await db.runTransaction(async (tx) => {
    const s = dataOf(await tx.get(ref));
    if (!s) return false;
    const lease = s.processingSince instanceof Timestamp ? s.processingSince.toMillis() : 0;
    const free = s.status === "in_progress" || (s.status === "processing" && now.getTime() - lease > PROCESSING_LEASE_MS);
    if (!free) return false;
    tx.update(ref, { status: "processing", processingSince: Timestamp.fromDate(now) });
    return true;
  });
  if (!claimed) return "processing";

  const restaurant = dataOf(await db.doc(`restaurants/${restaurantId}`).get()) ?? {};
  const timeZone = str(restaurant.timezone);
  const record = recorderFor(db, deps);
  const itemIds = Array.isArray(batch.itemIds) ? (batch.itemIds as string[]) : [];
  const hashes = Array.isArray(batch.inputHashes) ? (batch.inputHashes as string[]) : [];
  const languages = (Array.isArray(batch.languages) ? batch.languages : DESCRIPTION_LANGUAGES) as DescriptionLanguage[];
  const schema = descriptionOutputSchema(languages);
  const outputs = new Map<string, { output: DescriptionOutput; model: string; hash: string }>();
  let failed = 0;

  const results = await withRetries("descriptions", () => api.results(batch.anthropicBatchId as string, undefined, { timeout: TIMEOUT_MS.vision, maxRetries: 0 }), deps);
  for await (const line of results) {
    const index = /^i(\d+)$/.exec(line.custom_id)?.[1];
    const itemId = index === undefined ? undefined : itemIds[Number(index)];
    if (!itemId) continue;
    if (line.result.type !== "succeeded") {
      failed++;
      await record({ feature: "descriptions", restaurantId, model: "unknown", promptVersion: String(batch.promptVersion ?? ""), inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, latencyMs: 0, ok: false, errorCode: `batch-${line.result.type}`, batch: true, timeZone });
      continue;
    }
    const message = line.result.message;
    const check = checkMessage(schema, message);
    const ok = check.ok && wrongScript(check.data, languages) === undefined;
    await record({ feature: "descriptions", restaurantId, model: message.model, promptVersion: String(batch.promptVersion ?? ""), ...usageOfMessage(message), latencyMs: 0, ok, errorCode: ok ? undefined : check.ok ? "wrong-script" : `output-${check.reason}`, batch: true, timeZone });
    if (!ok || !check.ok) {
      failed++;
      continue;
    }
    outputs.set(itemId, { output: check.data, model: message.model, hash: hashes[Number(index)] ?? "" });
  }
  // Requests with no result line at all count as failed.
  failed += Math.max(0, itemIds.length - outputs.size - failed);

  // Write drafts, skipping dishes regenerated or deleted since the batch was sent.
  const ids = [...outputs.keys()];
  let written = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const [drafts, items] = await Promise.all([
      db.getAll(...chunk.map((id) => db.doc(`restaurants/${restaurantId}/aiDescriptions/${id}`))),
      db.getAll(...chunk.map((id) => db.doc(`restaurants/${restaurantId}/items/${id}`))),
    ]);
    const writes = db.batch();
    chunk.forEach((id, k) => {
      const existing = drafts[k].exists ? drafts[k].data() : undefined;
      const newer = existing?.generatedAt instanceof Timestamp && existing.generatedAt.toMillis() > submittedAt;
      if (newer || !isLive(items[k].exists ? items[k].data() : undefined)) return;
      const o = outputs.get(id)!;
      const doc: Data = {
        status: "draft",
        tone: batch.tone,
        languages,
        facts: {},
        model: o.model,
        promptVersion: batch.promptVersion,
        inputHash: o.hash,
        generatedAt: Timestamp.fromDate(now),
        generatedBy: batch.requestedBy ?? "system",
        generatedByRole: batch.requestedByRole ?? "owner",
        reviewedAt: null,
        reviewedBy: null,
        batchId: ref.id,
      };
      for (const l of languages) doc[l] = o.output[l] ?? "";
      writes.set(drafts[k].ref, doc);
      written++;
    });
    await writes.commit();
  }

  if (failed > 0 && typeof batch.quotaDay === "string") {
    await db
      .doc(`restaurants/${restaurantId}/aiUsageDaily/${batch.quotaDay}`)
      .set({ counts: { descriptions: FieldValue.increment(-failed) } }, { merge: true })
      .catch((e: unknown) => logger.error("ai.quota.releaseFailed", { restaurantId, error: e instanceof Error ? e.message : String(e) }));
  }
  await ref.update({
    status: "ended" satisfies BatchStatus,
    counts: { total: itemIds.length, succeeded: outputs.size, failed, written },
    endedAt: Timestamp.fromDate(now),
    updatedAt: Timestamp.fromDate(now),
  });
  logger.info("ai.batch.ended", { restaurantId, batchId: ref.id, succeeded: outputs.size, failed, written });
  return "ended";
}

/**
 * Schedule body for `pollAiBatches`: every open batch of every restaurant.
 *
 * @return How many batches were checked.
 */
export async function pollAllBatches(db: Firestore, deps: DescriptionDeps = {}): Promise<number> {
  const open = await db.collectionGroup("aiBatches").where("status", "in", ["in_progress", "processing"]).limit(100).get();
  for (const doc of open.docs) {
    try {
      await pollDescriptionBatch(db, doc.ref, deps);
    } catch (error) {
      logger.error("ai.batch.pollFailed", { batchId: doc.id, code: appErrorCodeOf(error) ?? "unknown" });
    }
  }
  return open.size;
}

// ---- Review -----------------------------------------------------------------

/**
 * Callable `reviewDishDescription`: approve (optionally edited) or discard a
 * draft. Works even when the plan no longer includes the feature: it makes
 * no Claude call.
 *
 * Approve, in one transaction:
 * - the English (when the draft has it) becomes the item's `description`;
 * - Tamil and Arabic go to `translations/{iid}`, keyed to the item's English
 *   description (`forDescription`), so a later English edit retires them;
 * - the draft is marked `approved` (or `edited` when the owner changed it).
 *
 * Nothing reaches customers until the next publish.
 *
 * @param db Firestore.
 * @param auth The caller.
 * @param data `{restaurantId, itemId, action, text?}`.
 * @param deps Clock.
 * @return The new status.
 */
export async function reviewDishDescription(db: Firestore, auth: CallerAuth | undefined | null, data: unknown, deps: Pick<DescriptionDeps, "clock"> = {}): Promise<{ itemId: string; status: "approved" | "edited" | "discarded" }> {
  assertSignedIn(auth);
  const input = parseInput(reviewDescriptionSchema, data);
  const caller = await assertAiCaller(auth, input.restaurantId, "descriptions", { db: db as never, requireEnabled: false });
  const root = `restaurants/${input.restaurantId}`;
  const draftRef = db.doc(`${root}/aiDescriptions/${input.itemId}`);
  const itemRef = db.doc(`${root}/items/${input.itemId}`);
  const translationRef = db.doc(`${root}/translations/${input.itemId}`);
  const now = deps.clock?.() ?? new Date();

  const status = await db.runTransaction(async (tx) => {
    const [draftSnap, itemSnap, translationSnap] = await Promise.all([tx.get(draftRef), tx.get(itemRef), tx.get(translationRef)]);
    const draft = dataOf(draftSnap);
    if (!draft || draft.status !== "draft") throw appError("not-found", "There is no description waiting for review.", { itemId: input.itemId });
    const review = { reviewedAt: Timestamp.fromDate(now), reviewedBy: caller.uid };

    if (input.action === "discard") {
      tx.update(draftRef, { status: "discarded", ...review });
      return "discarded" as const;
    }

    const item = dataOf(itemSnap);
    if (!isLive(item)) throw appError("not-found", "Dish not found.", { itemId: input.itemId });
    const languages = (Array.isArray(draft.languages) ? draft.languages : []).filter((l): l is DescriptionLanguage => (DESCRIPTION_LANGUAGES as readonly string[]).includes(l as string));
    const final: DescriptionOutput = {};
    let edited = false;
    for (const l of languages) {
      const proposed = typeof draft[l] === "string" ? (draft[l] as string) : "";
      const given = input.text?.[l];
      if (given !== undefined && given !== proposed.trim()) edited = true;
      final[l] = (given ?? proposed).trim();
    }
    const parsed = descriptionOutputSchema(languages).safeParse(final);
    if (!parsed.success) {
      throw appError("invalid-input", "A description is empty or too long.", {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }

    const english = languages.includes("en") ? parsed.data.en : str(item.description);
    if (languages.includes("en") && parsed.data.en !== item.description) {
      tx.update(itemRef, { description: parsed.data.en, updatedAt: FieldValue.serverTimestamp() });
    }
    const translated: Data = {};
    for (const l of ["ta", "ar"] as const) if (languages.includes(l)) translated[l] = parsed.data[l];
    if (Object.keys(translated).length > 0) {
      // Keep the other language only while it was approved for the same English.
      const key = translationKey(english);
      const existing = dataOf(translationSnap);
      const kept = existing?.forDescription === key ? ((existing.description ?? {}) as Data) : {};
      tx.set(translationRef, {
        description: { ...kept, ...translated },
        forDescription: key,
        // The English itself, so the owner app can show "out of date".
        forText: english ?? "",
        source: edited ? "owner" : "ai",
        updatedAt: Timestamp.fromDate(now),
        updatedBy: caller.uid,
      });
    }
    const next = edited ? "edited" : "approved";
    tx.update(draftRef, { status: next, ...review });
    return next;
  });

  await auditAdmin(db, caller, "ai.descriptionsReview", { itemId: input.itemId, status });
  return { itemId: input.itemId, status };
}
