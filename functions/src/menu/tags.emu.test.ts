import { appErrorCodeOf } from "../lib/errors";
import { loadDraft } from "../publishing/draft-reader";
import { buildSnapshot } from "../publishing/snapshot";
import { admin, resetEmulators } from "../testing/emulator";
import { createItem } from "./menu-callables";
import { DIETARY_LABELS, ITEM_TAGS } from "./seed-data";
import { createTag, deleteTag, TAG_LIMITS, updateTag } from "./tags";

jest.mock("firebase-functions/logger");

const { db } = admin();
const RID = "rest_tags";
const OTHER = "rest_other";
const owner = (uid = "u1", rid = RID) => ({ uid, token: { email_verified: true, role: "owner", restaurantId: rid } });

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return appErrorCodeOf(e) ?? String(e);
  }
  throw new Error("expected rejection");
}

beforeEach(async () => {
  await resetEmulators();
  const restaurant = (ownerUid: string) => ({ name: "R", ownerUid, status: "active", planId: "pro", currency: "INR", counts: { items: 0, categories: 1 } });
  await Promise.all([
    db.doc(`restaurants/${RID}`).set(restaurant("u1")),
    db.doc(`restaurants/${OTHER}`).set(restaurant("u2")),
    db.doc(`restaurants/${RID}/categories/c1`).set({ name: "Mains", sequence: 1000, active: true, deletedAt: null }),
    db.doc(`restaurants/${OTHER}/categories/c1`).set({ name: "Mains", sequence: 1000, active: true, deletedAt: null }),
    ...DIETARY_LABELS.map(({ id, ...d }) => db.doc(`dietaryLabels/${id}`).set(d)),
    ...ITEM_TAGS.map(({ id, ...d }) => db.doc(`itemTags/${id}`).set(d)),
  ]);
});

describe("restaurant tags", () => {
  it("creates a tag once per name and gives it a colour", async () => {
    const a = await createTag(db, owner(), { restaurantId: RID, name: "Jain" });
    expect(a.created).toBe(true);
    const again = await createTag(db, owner(), { restaurantId: RID, name: " JAIN! " });
    expect(again).toEqual({ id: a.id, created: false });
    const doc = (await db.doc(`restaurants/${RID}/tags/${a.id}`).get()).data();
    expect(doc).toMatchObject({ name: "Jain", nameKey: "jain", deletedAt: null, sequence: 1000 });
    expect(doc?.color).toMatch(/^#[0-9A-F]{6}$/);
  });

  it("renames without duplicates and soft-deletes", async () => {
    const a = await createTag(db, owner(), { restaurantId: RID, name: "Jain" });
    const b = await createTag(db, owner(), { restaurantId: RID, name: "Kids" });
    expect(await codeOf(updateTag(db, owner(), { restaurantId: RID, tagId: b.id, name: "jain" }))).toBe("already-exists");
    await updateTag(db, owner(), { restaurantId: RID, tagId: b.id, name: "Kids menu", color: "#00695C" });
    expect((await db.doc(`restaurants/${RID}/tags/${b.id}`).get()).data()).toMatchObject({ name: "Kids menu", nameKey: "kidsmenu", color: "#00695C" });
    await deleteTag(db, owner(), { restaurantId: RID, tagId: a.id });
    expect((await db.doc(`restaurants/${RID}/tags/${a.id}`).get()).get("deletedAt")).not.toBeNull();
    // The name is free again.
    expect((await createTag(db, owner(), { restaurantId: RID, name: "Jain" })).created).toBe(true);
    expect(await codeOf(deleteTag(db, owner(), { restaurantId: RID, tagId: a.id }))).toBe("not-found");
  });

  it(`allows ${TAG_LIMITS.maxPerRestaurant} live tags`, async () => {
    await Promise.all(Array.from({ length: TAG_LIMITS.maxPerRestaurant }, (_, n) => db.doc(`restaurants/${RID}/tags/t${n}`).set({ name: `T${n}`, nameKey: `t${n}`, deletedAt: null })));
    expect(await codeOf(createTag(db, owner(), { restaurantId: RID, name: "One more" }))).toBe("limit-reached");
  });

  it("keeps tenants apart", async () => {
    const a = await createTag(db, owner(), { restaurantId: RID, name: "Jain" });
    expect(await codeOf(createTag(db, owner("u2", OTHER), { restaurantId: RID, name: "X" }))).toBe("permission-denied");
    expect(await codeOf(updateTag(db, owner("u2", OTHER), { restaurantId: OTHER, tagId: a.id, name: "X" }))).toBe("not-found");
    expect(await codeOf(deleteTag(db, owner("u2", OTHER), { restaurantId: RID, tagId: a.id }))).toBe("permission-denied");
    // Another restaurant's tag id is not a valid tag here.
    expect(await codeOf(createItem(db, owner("u2", OTHER), { restaurantId: OTHER, categoryId: "c1", name: "Dal", priceMinor: 100, dietaryLabelId: "vegetarian", tagIds: [a.id] }))).toBe("invalid-input");
    expect(await codeOf(createTag(db, null, { restaurantId: RID, name: "X" }))).toBe("unauthenticated");
  });

  it("items take platform and restaurant tags, and the snapshot shows live ones", async () => {
    const jain = await createTag(db, owner(), { restaurantId: RID, name: "Jain" });
    const kids = await createTag(db, owner(), { restaurantId: RID, name: "Kids" });
    const { id } = await createItem(db, owner(), { restaurantId: RID, categoryId: "c1", name: "Dal", priceMinor: 100, dietaryLabelId: "vegetarian", tagIds: ["spicy", jain.id, kids.id] });
    await deleteTag(db, owner(), { restaurantId: RID, tagId: kids.id });
    expect(await codeOf(createItem(db, owner(), { restaurantId: RID, categoryId: "c1", name: "X", priceMinor: 1, dietaryLabelId: "vegetarian", tagIds: [kids.id] }))).toBe("invalid-input");

    const draft = await loadDraft(db, RID);
    const snapshot = buildSnapshot({ ...draft.input, imageUrls: {} });
    const item = snapshot.items.find((i) => i.id === id)!;
    expect(item.tags.map((t) => [t.id, t.name])).toEqual([["spicy", "Spicy"], [jain.id, "Jain"]]);
  });
});
