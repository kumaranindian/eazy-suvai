/**
 * Dish illustrations drawn by Claude (M15).
 *
 * 1. `generateDishImages` (owner or support admin) reserves one unit of the
 *    `images` quota per dish and sets `restaurants/{rid}/aiImages/{iid}` to
 *    `queued`, with a progress document `aiImageJobs/{jobId}`.
 * 2. A Firestore trigger draws each queued dish on its own
 *    ({@link drawDishImage}), so a long menu never hits a function timeout:
 *    Claude writes an SVG, `sanitizeSvg` rebuilds it from an allow-list, sharp
 *    rasterises it to a 1024 px PNG under `restaurants/{rid}/ai-images/{iid}/`,
 *    and the document becomes `draft`.
 * 3. `reviewDishImage`: `approve` copies the PNG into
 *    `restaurants/{rid}/images/{uuid}/original.png` with the M02 target
 *    metadata, so `processImage` validates it, makes the renditions and sets
 *    the item's `image`; it goes live with the next publish. `discard` drops
 *    the draft.
 *
 * Nothing reaches a dish without the owner's approval.
 */
import { randomUUID } from "node:crypto";

import { FieldValue, Timestamp, type DocumentReference, type Firestore } from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";
import sharp from "sharp";
import { z } from "zod";

import { writeAudit } from "../lib/audit";
import { assertSignedIn, type CallerAuth } from "../lib/auth";
import { appError, appErrorCodeOf } from "../lib/errors";
import { parseInput } from "../lib/validation";
import { isLive } from "../menu/menu-callables";
import { assertAiCaller, type AiCaller } from "./access";
import { callStructured, type ClaudeDeps } from "./claudeClient";
import { MAX_TOKENS, TIMEOUT_MS } from "./config";
import {
  DISH_ILLUSTRATION_PROMPT_VERSION,
  dishIllustrationSchema,
  dishIllustrationSystem,
  dishIllustrationUserText,
} from "./prompts/dishIllustration";
import { reserveQuota } from "./quota";
import { sanitizeSvg, SvgRejected, SVG_LIMITS } from "./svgSanitize";
import { firestoreUsageRecorder } from "./usage";

type Data = Record<string, unknown>;

export const IMAGE_LIMITS = {
  /** Dishes per request. */
  maxPerRequest: 100,
  /** A `drawing` claim older than this is taken over. */
  leaseMs: 10 * 60_000,
  /** Drawings per dish when the SVG is rejected. */
  attempts: 2,
} as const;

export type AiImageStatus = "queued" | "drawing" | "draft" | "approved" | "discarded" | "failed";

/** The Storage objects illustrations use (tests pass a fake). */
export interface IllustrationStore {
  read(path: string): Promise<Buffer>;
  write(path: string, data: Buffer, options: { contentType: string; metadata?: Record<string, string> }): Promise<void>;
}

export interface IllustrationDeps extends ClaudeDeps {
  store: IllustrationStore;
  clock?: () => Date;
}

const docId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);

export const generateImagesSchema = z
  .object({
    restaurantId: docId,
    itemIds: z
      .array(docId)
      .min(1)
      .max(IMAGE_LIMITS.maxPerRequest)
      .transform((ids) => [...new Set(ids)]),
  })
  .strict();

export const reviewImageSchema = z
  .object({ restaurantId: docId, itemId: docId, action: z.enum(["approve", "discard"]) })
  .strict();

const imageRef = (db: Firestore, rid: string, iid: string) => db.doc(`restaurants/${rid}/aiImages/${iid}`);
export const draftImagePath = (rid: string, iid: string, id: string) => `restaurants/${rid}/ai-images/${iid}/${id}.png`;

function nowOf(deps: { clock?: () => Date }): Date {
  return deps.clock?.() ?? new Date();
}

function dataOf(snap: { exists: boolean; data(): Data | undefined }): Data | undefined {
  return snap.exists ? snap.data() : undefined;
}

async function auditAdmin(db: Firestore, caller: AiCaller, action: string, details: Data): Promise<void> {
  if (caller.role !== "platformAdmin") return;
  await writeAudit(
    { actorUid: caller.uid, actorRole: "platformAdmin", action, restaurantId: caller.restaurantId, target: `restaurants/${caller.restaurantId}`, details },
    { db: db as never },
  );
}

/**
 * Callable `generateDishImages`: queues an illustration for each dish.
 *
 * Dishes that are deleted or already being drawn are skipped. One quota
 * unit per queued dish, reserved up front (all or nothing).
 *
 * @return `{jobId, queued, skipped}`.
 */
export async function generateDishImages(
  db: Firestore,
  auth: CallerAuth | undefined | null,
  data: unknown,
  deps: { clock?: () => Date } = {},
): Promise<{ jobId: string | null; queued: string[]; skipped: string[] }> {
  assertSignedIn(auth);
  const input = parseInput(generateImagesSchema, data);
  const caller = await assertAiCaller(auth, input.restaurantId, "images", { db: db as never });
  const rid = input.restaurantId;
  const now = nowOf(deps);
  const items = await db.getAll(...input.itemIds.map((id) => db.doc(`restaurants/${rid}/items/${id}`)));
  const current = await db.getAll(...input.itemIds.map((id) => imageRef(db, rid, id)));
  const busy = (d: Data | undefined) => {
    if (d?.status === "queued") return true;
    const since = d?.drawingAt instanceof Timestamp ? d.drawingAt.toMillis() : 0;
    return d?.status === "drawing" && now.getTime() - since < IMAGE_LIMITS.leaseMs;
  };
  const queued = input.itemIds.filter((_, i) => isLive(dataOf(items[i])) && !busy(dataOf(current[i])));
  const skipped = input.itemIds.filter((id) => !queued.includes(id));
  if (queued.length === 0) return { jobId: null, queued, skipped };

  const quota = await reserveQuota(db, {
    restaurantId: rid,
    feature: "images",
    limit: caller.access.dailyLimit,
    units: queued.length,
    timeZone: typeof caller.restaurant.timezone === "string" ? caller.restaurant.timezone : undefined,
    now,
  });
  const job = db.collection(`restaurants/${rid}/aiImageJobs`).doc();
  try {
    const batch = db.batch();
    batch.create(job, {
      itemIds: queued,
      status: "running",
      counts: { total: queued.length, done: 0, failed: 0 },
      quotaDay: quota.day,
      createdBy: caller.uid,
      createdByRole: caller.role,
      createdAt: Timestamp.fromDate(now),
      updatedAt: Timestamp.fromDate(now),
    });
    for (const id of queued) {
      // merge: an earlier draft stays visible until the new one is drawn.
      batch.set(imageRef(db, rid, id), {
        status: "queued" satisfies AiImageStatus,
        jobId: job.id,
        quotaDay: quota.day,
        requestedAt: Timestamp.fromDate(now),
        requestedBy: caller.uid,
        error: FieldValue.delete(),
      }, { merge: true });
    }
    await batch.commit();
  } catch (error) {
    await quota.release();
    throw error;
  }
  await auditAdmin(db, caller, "ai.dishImages", { jobId: job.id, items: queued.length });
  return { jobId: job.id, queued, skipped };
}

/** The SVG for one dish, sanitised; a rejected SVG is drawn once more. */
export async function drawSvg(
  dish: Parameters<typeof dishIllustrationUserText>[0],
  ctx: { restaurantId: string; timeZone?: string },
  deps: ClaudeDeps,
): Promise<{ svg: string; model: string }> {
  let last: unknown;
  for (let attempt = 1; attempt <= IMAGE_LIMITS.attempts; attempt++) {
    const r = await callStructured(
      {
        feature: "images",
        restaurantId: ctx.restaurantId,
        timeZone: ctx.timeZone,
        tier: "quality",
        promptVersion: DISH_ILLUSTRATION_PROMPT_VERSION,
        system: dishIllustrationSystem(),
        messages: [{ role: "user", content: [{ type: "text", text: dishIllustrationUserText(dish) }] }],
        schema: dishIllustrationSchema,
        maxTokens: MAX_TOKENS.illustration,
        timeoutMs: TIMEOUT_MS.illustration,
      },
      deps,
    );
    try {
      return { svg: sanitizeSvg(r.data.svg).svg, model: r.model };
    } catch (error) {
      if (!(error instanceof SvgRejected)) throw error;
      last = error;
      logger.warn("ai.images.svgRejected", { restaurantId: ctx.restaurantId, reason: error.reason, attempt });
    }
  }
  throw appError("ai-failed", "The illustration could not be drawn.", { reason: last instanceof SvgRejected ? last.reason : "unknown" });
}

/** A sanitised SVG as the PNG the owner reviews. */
export async function rasterize(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg), { limitInputPixels: SVG_LIMITS.size * SVG_LIMITS.size * 4 })
    .resize(SVG_LIMITS.size, SVG_LIMITS.size, { fit: "contain", background: "#ffffff" })
    .flatten({ background: "#ffffff" })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/**
 * Trigger body: draws one queued dish. Claims it first (`drawing`), so a
 * repeated trigger never draws it twice.
 *
 * @return The final status, or null when another run has it.
 */
export async function drawDishImage(db: Firestore, ref: DocumentReference, deps: IllustrationDeps): Promise<AiImageStatus | null> {
  const rid = ref.parent.parent?.id ?? "";
  const iid = ref.id;
  const now = nowOf(deps);
  const claimed = await db.runTransaction(async (tx) => {
    const s = dataOf(await tx.get(ref));
    if (!s) return null;
    const since = s.drawingAt instanceof Timestamp ? s.drawingAt.toMillis() : 0;
    const free = s.status === "queued" || (s.status === "drawing" && now.getTime() - since > IMAGE_LIMITS.leaseMs);
    if (!free) return null;
    tx.update(ref, { status: "drawing", drawingAt: Timestamp.fromDate(now) });
    return s;
  });
  if (!claimed) return null;
  const jobRef = typeof claimed.jobId === "string" ? db.doc(`restaurants/${rid}/aiImageJobs/${claimed.jobId}`) : null;

  const finish = async (status: "draft" | "failed", patch: Data) => {
    await ref.update({ status, ...patch });
    if (jobRef) {
      await jobRef
        .update({
          [status === "draft" ? "counts.done" : "counts.failed"]: FieldValue.increment(1),
          updatedAt: Timestamp.fromDate(nowOf(deps)),
        })
        .catch(() => undefined);
    }
    return status;
  };

  try {
    const [restaurantSnap, itemSnap] = await db.getAll(db.doc(`restaurants/${rid}`), db.doc(`restaurants/${rid}/items/${iid}`));
    const item = dataOf(itemSnap);
    if (!isLive(item)) throw appError("not-found", "Item not found.");
    const restaurant = dataOf(restaurantSnap) ?? {};
    const [category, label] = await db.getAll(
      db.doc(`restaurants/${rid}/categories/${String(item?.categoryId ?? "-")}`),
      db.doc(`dietaryLabels/${String(item?.dietaryLabelId ?? "-")}`),
    );
    const timeZone = typeof restaurant.timezone === "string" ? restaurant.timezone : undefined;
    const recordUsage = deps.recordUsage ?? firestoreUsageRecorder(db, deps.clock);
    const { svg, model } = await drawSvg(
      {
        name: String(item?.name ?? ""),
        description: String(item?.description ?? ""),
        category: String(category.get("name") ?? ""),
        dietary: String(label.get("icon") ?? ""),
        cuisine: typeof restaurant.businessType === "string" ? restaurant.businessType : undefined,
      },
      { restaurantId: rid, timeZone },
      { ...deps, recordUsage },
    );
    const png = await rasterize(svg);
    const path = draftImagePath(rid, iid, randomUUID());
    await deps.store.write(path, png, { contentType: "image/png" });
    return await finish("draft", {
      path,
      svgBytes: Buffer.byteLength(svg),
      model,
      promptVersion: DISH_ILLUSTRATION_PROMPT_VERSION,
      generatedAt: Timestamp.fromDate(nowOf(deps)),
    });
  } catch (error) {
    const code = appErrorCodeOf(error) ?? "internal";
    logger.warn("ai.images.failed", { restaurantId: rid, itemId: iid, code });
    if (typeof claimed.quotaDay === "string") {
      await db
        .doc(`restaurants/${rid}/aiUsageDaily/${claimed.quotaDay}`)
        .set({ counts: { images: FieldValue.increment(-1) } }, { merge: true })
        .catch(() => undefined);
    }
    // A failed redraw keeps the earlier draft's path, so the owner still has it.
    return finish("failed", { error: code });
  }
}

/**
 * Callable `reviewDishImage`: approve or discard a drawn illustration. No
 * Claude call, so it works after a downgrade.
 *
 * - `approve`: the PNG is copied into the M02 upload path with the item as
 *   the target; `processImage` makes the renditions and sets `image`.
 * - `discard`: the draft is dropped (the dish keeps its current image).
 */
export async function reviewDishImage(
  db: Firestore,
  auth: CallerAuth | undefined | null,
  data: unknown,
  deps: Pick<IllustrationDeps, "store" | "clock">,
): Promise<{ status: AiImageStatus; imagePath?: string }> {
  assertSignedIn(auth);
  const input = parseInput(reviewImageSchema, data);
  const caller = await assertAiCaller(auth, input.restaurantId, "images", { db: db as never, requireEnabled: false });
  const rid = input.restaurantId;
  const ref = imageRef(db, rid, input.itemId);
  const now = nowOf(deps);
  const [snap, itemSnap] = await db.getAll(ref, db.doc(`restaurants/${rid}/items/${input.itemId}`));
  const doc = dataOf(snap);
  if (!doc || typeof doc.path !== "string" || !["draft", "failed"].includes(String(doc.status))) {
    throw appError("invalid-input", "There is no illustration to review.", { status: doc?.status ?? null });
  }
  const review = { reviewedAt: Timestamp.fromDate(now), reviewedBy: caller.uid };

  if (input.action === "discard") {
    await ref.update({ status: "discarded" satisfies AiImageStatus, ...review });
    return { status: "discarded" };
  }

  if (!isLive(dataOf(itemSnap))) throw appError("not-found", "Item not found.");
  const png = await deps.store.read(doc.path);
  const imagePath = `restaurants/${rid}/images/${randomUUID()}/original.png`;
  await deps.store.write(imagePath, png, {
    contentType: "image/png",
    metadata: { purpose: "item", targetPath: `restaurants/${rid}/items/${input.itemId}`, field: "image", source: "ai-illustration" },
  });
  await ref.update({ status: "approved" satisfies AiImageStatus, imagePath, ...review });
  await auditAdmin(db, caller, "ai.dishImageApprove", { itemId: input.itemId });
  return { status: "approved", imagePath };
}
