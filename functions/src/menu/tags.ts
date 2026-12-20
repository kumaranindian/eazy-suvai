/**
 * Restaurant tags (M15): tags a restaurant makes for itself ("Jain",
 * "Kids", "Ramadan special"), next to the platform tags in `itemTags`
 * (M04, admin only).
 *
 * `restaurants/{rid}/tags/{tid}`: `{name, nameKey, color, sequence,
 * deletedAt, createdAt, updatedAt, importId?}`. Written only by `createTag`,
 * `updateTag`, `deleteTag` and a confirmed menu import, so names stay unique
 * per restaurant (by `nameKey`). Item `tagIds` hold platform
 * and restaurant tag ids alike; the snapshot resolves both.
 */
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { z } from "zod";

import { assertOwner, assertSignedIn, type CallerAuth } from "../lib/auth";
import { appError } from "../lib/errors";
import { parseInput } from "../lib/validation";
import { SEQUENCE_GAP } from "./schemas";

type Data = Record<string, unknown>;

export const TAG_LIMITS = {
  name: 30,
  /** Live tags per restaurant. */
  maxPerRestaurant: 30,
} as const;

/** Colours offered for new tags (all pass WCAG AA with white text). */
export const TAG_COLORS = ["#7B1FA2", "#1565C0", "#2E7D32", "#C62828", "#EF6C00", "#00695C", "#AD1457", "#4E342E"] as const;

const docId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

export const tagName = z.string().trim().min(1).max(TAG_LIMITS.name);

export const createTagSchema = z.object({ restaurantId: docId, name: tagName, color: color.optional() }).strict();
export const updateTagSchema = z.object({ restaurantId: docId, tagId: docId, name: tagName.optional(), color: color.optional() }).strict();
export const deleteTagSchema = z.object({ restaurantId: docId, tagId: docId }).strict();

/** Lower case, letters and digits only (any script): tag names are unique by this. */
export function tagKey(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** A colour for the n-th tag of a restaurant. */
export function tagColorFor(n: number): string {
  return TAG_COLORS[((n % TAG_COLORS.length) + TAG_COLORS.length) % TAG_COLORS.length];
}

function isLive(d: Data | undefined): boolean {
  return d !== undefined && (d.deletedAt === null || d.deletedAt === undefined);
}

export const tagsCol = (db: Firestore, rid: string) => db.collection(`restaurants/${rid}/tags`);

/**
 * Throws `invalid-input` unless every id is a platform tag that is not
 * retired or a live tag of this restaurant. Reads inside `tx`.
 */
export async function assertTagIds(tx: Transaction, db: Firestore, rid: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const platform = await tx.getAll(...ids.map((id) => db.doc(`itemTags/${id}`)));
  const missing = ids.filter((_, i) => !platform[i].exists || platform[i].get("retired") === true);
  if (missing.length === 0) return;
  const own = await tx.getAll(...missing.map((id) => tagsCol(db, rid).doc(id)));
  if (own.some((s) => !isLive(s.exists ? s.data() : undefined))) {
    throw appError("invalid-input", "Unknown tag.", { field: "tagIds" });
  }
}

/**
 * Callable `createTag`: a new restaurant tag. A live tag with the same name
 * (any case or punctuation) is returned instead of a duplicate.
 *
 * @return `{id, created}`.
 * @throws `limit-reached` at {@link TAG_LIMITS.maxPerRestaurant} live tags.
 */
export async function createTag(db: Firestore, auth: CallerAuth | undefined | null, data: unknown): Promise<{ id: string; created: boolean }> {
  assertSignedIn(auth);
  const input = parseInput(createTagSchema, data);
  const { restaurantId } = await assertOwner(auth, input.restaurantId, { db });
  const key = tagKey(input.name);
  if (!key) throw appError("invalid-input", "Tag name needs a letter or digit.", { field: "name" });
  const col = tagsCol(db, restaurantId);
  return db.runTransaction(async (tx) => {
    const all = await tx.get(col);
    const live = all.docs.filter((d) => isLive(d.data()));
    const same = live.find((d) => d.get("nameKey") === key);
    if (same) return { id: same.id, created: false };
    if (live.length >= TAG_LIMITS.maxPerRestaurant) {
      throw appError("limit-reached", `A restaurant can have ${TAG_LIMITS.maxPerRestaurant} tags.`, { limit: "tags", max: TAG_LIMITS.maxPerRestaurant });
    }
    const ref = col.doc();
    const sequence = all.docs.reduce((m, d) => Math.max(m, Number(d.get("sequence")) || 0), 0) + SEQUENCE_GAP;
    const now = FieldValue.serverTimestamp();
    tx.create(ref, {
      name: input.name,
      nameKey: key,
      color: input.color ?? tagColorFor(all.size),
      sequence,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    return { id: ref.id, created: true };
  });
}

/**
 * Callable `updateTag`: renames or recolours a restaurant tag.
 *
 * @throws `already-exists` when another live tag has the new name.
 */
export async function updateTag(db: Firestore, auth: CallerAuth | undefined | null, data: unknown): Promise<{ updated: boolean }> {
  assertSignedIn(auth);
  const input = parseInput(updateTagSchema, data);
  const { restaurantId } = await assertOwner(auth, input.restaurantId, { db });
  const col = tagsCol(db, restaurantId);
  const ref = col.doc(input.tagId);
  const key = input.name === undefined ? undefined : tagKey(input.name);
  if (key === "") throw appError("invalid-input", "Tag name needs a letter or digit.", { field: "name" });
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!isLive(snap.exists ? snap.data() : undefined)) throw appError("not-found", "Tag not found.");
    const patch: Data = { updatedAt: FieldValue.serverTimestamp() };
    if (input.name !== undefined && key !== undefined) {
      const same = await tx.get(col.where("nameKey", "==", key));
      if (same.docs.some((d) => d.id !== ref.id && isLive(d.data()))) {
        throw appError("already-exists", "A tag with this name already exists.", { field: "name" });
      }
      patch.name = input.name;
      patch.nameKey = key;
    }
    if (input.color !== undefined) patch.color = input.color;
    tx.update(ref, patch);
    tx.update(db.doc(`restaurants/${restaurantId}`), { draftUpdatedAt: FieldValue.serverTimestamp() });
    return { updated: true };
  });
}

/**
 * Callable `deleteTag`: soft-deletes a restaurant tag. Items keep the id;
 * the snapshot drops tags that are gone, so the next publish removes it
 * from the public menu.
 */
export async function deleteTag(db: Firestore, auth: CallerAuth | undefined | null, data: unknown): Promise<{ deleted: boolean }> {
  assertSignedIn(auth);
  const input = parseInput(deleteTagSchema, data);
  const { restaurantId } = await assertOwner(auth, input.restaurantId, { db });
  const ref = tagsCol(db, restaurantId).doc(input.tagId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!isLive(snap.exists ? snap.data() : undefined)) throw appError("not-found", "Tag not found.");
    const now = FieldValue.serverTimestamp();
    tx.update(ref, { deletedAt: now, updatedAt: now });
    tx.update(db.doc(`restaurants/${restaurantId}`), { draftUpdatedAt: now });
    return { deleted: true };
  });
}

/** Live restaurant tags as `{id: data}`, for the snapshot's tag map. */
export function liveTagMap(docs: readonly { id: string; data: Data }[]): Record<string, Data> {
  return Object.fromEntries(docs.filter((d) => isLive(d.data)).map((d) => [d.id, d.data]));
}
