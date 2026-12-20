import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { Timestamp } from "firebase-admin/firestore";
import sharp from "sharp";

import { appErrorCodeOf } from "../lib/errors";
import { DIETARY_LABELS, ITEM_TAGS } from "../menu/seed-data";
import { admin, resetEmulators } from "../testing/emulator";
import type { MessagesApi } from "./claudeClient";
import {
  commitMenuImport,
  discardMenuImport,
  importPrefix,
  processMenuImport,
  purgeMenuImports,
  runMenuImport,
  startMenuImport,
  type ImportDeps,
  type ImportStore,
} from "./menuImport";
import type { ImportedPage } from "./prompts/menuImport";
import type { OrganizeAnswer } from "./prompts/menuOrganize";

jest.mock("firebase-functions/logger");

const { db } = admin();
const RID = "rest_imp";
const OTHER = "rest_free";
const NOW = new Date("2026-11-29T06:00:00Z");
const owner = (uid = "u1", rid = RID) => ({ uid, token: { email_verified: true, role: "owner", restaurantId: rid } });

/** Storage in memory. */
function memoryStore(): ImportStore & { files: Map<string, Buffer>; deleted: string[] } {
  const files = new Map<string, Buffer>();
  const deleted: string[] = [];
  return {
    files,
    deleted,
    async stat(path) {
      const f = files.get(path);
      return f ? { size: f.length } : null;
    },
    async read(path) {
      const f = files.get(path);
      if (!f) throw new Error(`missing ${path}`);
      return f;
    },
    async deletePrefix(prefix) {
      deleted.push(prefix);
      for (const k of [...files.keys()]) if (k.startsWith(prefix)) files.delete(k);
    },
  };
}

function reply(page: ImportedPage | OrganizeAnswer): BetaMessage {
  return {
    id: "m",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text: JSON.stringify(page) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 2500, output_tokens: 900, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as BetaMessage;
}

const PAGE: ImportedPage = {
  isMenu: true,
  currency: "₹",
  categories: [
    {
      name: "Starters",
      description: "",
      items: [
        { name: "Paneer Tikka", description: "Cottage cheese, tandoor", price: "249", variants: [], marks: [], dietary: "veg", confidence: "high" },
        { name: "Chicken 65", description: "", price: "279", variants: [], marks: [], dietary: "nonVeg", confidence: "high" },
      ],
    },
    {
      name: "Biryani",
      description: "",
      items: [{ name: "Chicken Biryani", description: "", price: "", variants: [{ label: "Half", price: "180", dietary: "unknown" }, { label: "Full", price: "320", dietary: "unknown" }], marks: [], dietary: "unknown", confidence: "medium" }],
    },
  ],
};

/** The organise call (M15) is the one whose system prompt starts "You organise". */
const isOrganize = (p: unknown) => JSON.stringify((p as { system: unknown }).system).includes("You organise");

const ORGANIZED: OrganizeAnswer = {
  categories: [
    { name: "Starters", existingRef: "e0", dishRefs: ["c0i0", "c0i1"] },
    { name: "Biryani & Rice", existingRef: "", dishRefs: ["c1i0", "c1i1"] },
  ],
  dishTags: [
    { ref: "c0i1", tags: ["Spicy"] },
    { ref: "c1i1", tags: ["Family pack", "chefs special"] },
  ],
};

/** Pages get PAGE, the organise call gets `organized` (null: an invalid answer). */
const menuApi = (organized: OrganizeAnswer | null = ORGANIZED, sent: unknown[] = []): MessagesApi => ({
  async create(p) {
    sent.push(p);
    if (isOrganize(p)) return reply(organized ?? ({ bad: true } as never));
    return reply(PAGE);
  },
});

let store: ReturnType<typeof memoryStore>;
let jpeg: Buffer;
const deps = (api: MessagesApi): ImportDeps => ({ api, store, sleep: async () => undefined, clock: () => NOW });

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return appErrorCodeOf(e) ?? String(e);
  }
  throw new Error("expected rejection");
}

const importDoc = (id: string) => db.doc(`restaurants/${RID}/menuImports/${id}`);
const quotaUsed = async () => (await db.doc(`restaurants/${RID}/aiUsageDaily/2026-11-29`).get()).get("counts.menuImport") ?? 0;

beforeAll(async () => {
  jpeg = await sharp({ create: { width: 3000, height: 4000, channels: 3, background: "#fafafa" } }).jpeg().toBuffer();
});

beforeEach(async () => {
  await resetEmulators();
  store = memoryStore();
  const restaurant = (ownerUid: string, planId: string) => ({ name: "Spice Garden", ownerUid, status: "active", planId, currency: "INR", timezone: "Asia/Kolkata", counts: { items: 1, categories: 1 } });
  await Promise.all([
    db.doc(`restaurants/${RID}`).set(restaurant("u1", "pro")),
    db.doc(`restaurants/${OTHER}`).set(restaurant("u2", "free")),
    db.doc(`restaurants/${RID}/categories/c1`).set({ name: "Starters", sequence: 1000, active: true, deletedAt: null }),
    db.doc(`restaurants/${RID}/items/i1`).set({ name: "Paneer tikka", categoryId: "c1", sequence: 1000, deletedAt: null }),
    ...DIETARY_LABELS.map(({ id, ...d }) => db.doc(`dietaryLabels/${id}`).set(d)),
    ...ITEM_TAGS.map(({ id, ...d }) => db.doc(`itemTags/${id}`).set(d)),
  ]);
});

/** Start, upload one photo, process: an import that is queued. */
async function queued(): Promise<string> {
  const { importId } = await startMenuImport(db, owner(), { restaurantId: RID }, { clock: () => NOW });
  store.files.set(importPrefix(RID, importId) + "page1.jpg", jpeg);
  await processMenuImport(db, owner(), { restaurantId: RID, importId, files: ["page1.jpg"] }, { store, clock: () => NOW });
  return importId;
}

describe("start and process", () => {
  it("creates an uploading import with a 30-day expiry, then queues it with one quota unit", async () => {
    const { importId, maxFiles } = await startMenuImport(db, owner(), { restaurantId: RID }, { clock: () => NOW });
    expect(maxFiles).toBe(10);
    const doc = (await importDoc(importId).get()).data();
    expect(doc).toMatchObject({ status: "uploading", createdBy: "u1" });
    expect(doc?.expireAt.toMillis() - NOW.getTime()).toBe(30 * 86_400_000);

    expect(await codeOf(processMenuImport(db, owner(), { restaurantId: RID, importId, files: ["missing.jpg"] }, { store }))).toBe("invalid-input");
    store.files.set(importPrefix(RID, importId) + "big.pdf", Buffer.alloc(10 * 1024 * 1024 + 1));
    expect(await codeOf(processMenuImport(db, owner(), { restaurantId: RID, importId, files: ["big.pdf"] }, { store }))).toBe("invalid-input");
    expect(await codeOf(processMenuImport(db, owner(), { restaurantId: RID, importId, files: ["../x.jpg"] }, { store }))).toBe("invalid-input");
    expect(await quotaUsed()).toBe(0);

    store.files.set(importPrefix(RID, importId) + "page1.jpg", jpeg);
    await processMenuImport(db, owner(), { restaurantId: RID, importId, files: ["page1.jpg"] }, { store, clock: () => NOW });
    expect((await importDoc(importId).get()).data()).toMatchObject({ status: "queued", files: [{ name: "page1.jpg", size: jpeg.length }], quotaDay: "2026-11-29" });
    expect(await quotaUsed()).toBe(1);
    // Sending it twice does not charge twice.
    expect(await codeOf(processMenuImport(db, owner(), { restaurantId: RID, importId, files: ["page1.jpg"] }, { store }))).toBe("invalid-input");
    expect(await quotaUsed()).toBe(1);
  });

  it("allows three open imports at a time", async () => {
    for (let i = 0; i < 3; i++) await startMenuImport(db, owner(), { restaurantId: RID });
    expect(await codeOf(startMenuImport(db, owner(), { restaurantId: RID }))).toBe("already-exists");
  });

  it("refuses Free plans, other owners and the daily quota", async () => {
    expect(await codeOf(startMenuImport(db, owner("u2", OTHER), { restaurantId: OTHER }))).toBe("ai-disabled");
    expect(await codeOf(startMenuImport(db, owner("u2", OTHER), { restaurantId: RID }))).toBe("permission-denied");
    await db.doc(`restaurants/${RID}`).update({ aiOverrides: { dailyImports: 1 } });
    await queued();
    const { importId } = await startMenuImport(db, owner(), { restaurantId: RID }, { clock: () => NOW });
    store.files.set(importPrefix(RID, importId) + "p.jpg", jpeg);
    // Same clock as `queued()`, so both count against the same day.
    expect(await codeOf(processMenuImport(db, owner(), { restaurantId: RID, importId, files: ["p.jpg"] }, { store, clock: () => NOW }))).toBe("ai-quota-reached");
    expect((await importDoc(importId).get()).get("status")).toBe("uploading");
  });
});

describe("runMenuImport", () => {
  it("reads the page into a review list with labels, prices and existing matches", async () => {
    const id = await queued();
    const sent: unknown[] = [];
    // The organise answer is invalid here: the printed grouping stays (M15).
    const api = menuApi(null, sent);
    expect(await runMenuImport(db, importDoc(id), deps(api))).toBe("ready_for_review");

    const doc = (await importDoc(id).get()).data()!;
    expect(doc.status).toBe("ready_for_review");
    const [starters, biryani] = doc.result.categories;
    expect(starters).toMatchObject({ name: "Starters", existingCategoryId: "c1" });
    expect(starters.items[0]).toMatchObject({ name: "Paneer Tikka", priceMinor: 24900, dietaryLabelId: "vegetarian", duplicateOfItemId: "i1" });
    expect(biryani.items.map((i: { name: string; priceMinor: number; dietaryLabelId: string | null }) => [i.name, i.priceMinor, i.dietaryLabelId])).toEqual([
      ["Chicken Biryani (Half)", 18000, null],
      ["Chicken Biryani (Full)", 32000, null],
    ]);
    expect(doc.result.currency).toBe("INR");
    expect(doc.result).toMatchObject({ organized: false, tags: [] });
    // Live progress: every page counted, last stage the organise step.
    expect(doc.progress).toEqual({ stage: "organizing", pagesTotal: 1, pagesDone: 1 });
    expect(doc.result.warnings).toContain("organize-failed");

    // The photo went as a 2048 px JPEG, never the 4000 px original.
    const block = (sent[0] as { messages: { content: { type: string; source: { data: string; media_type: string } }[] }[] }).messages[0].content[0];
    expect(block.type).toBe("image");
    const sentMeta = await sharp(Buffer.from(block.source.data, "base64")).metadata();
    expect([sentMeta.format, sentMeta.height]).toEqual(["jpeg", 2048]);

    // A second trigger does nothing. (One page call, then the organise call and its validation retry.)
    const calls = sent.length;
    expect(sent.filter((x) => !isOrganize(x))).toHaveLength(1);
    expect(await runMenuImport(db, importDoc(id), deps(api))).toBeNull();
    expect(sent).toHaveLength(calls);
  });

  it("organises the dishes into categories and proposes tags (M15)", async () => {
    const id = await queued();
    const sent: unknown[] = [];
    expect(await runMenuImport(db, importDoc(id), deps(menuApi(ORGANIZED, sent)))).toBe("ready_for_review");
    const doc = (await importDoc(id).get()).data()!;
    expect(doc.result.organized).toBe(true);
    expect(doc.organizePromptVersion).toMatch(/^organize-/);
    expect(doc.result.categories.map((c: { name: string; existingCategoryId: string | null; items: unknown[] }) => [c.name, c.existingCategoryId, c.items.length])).toEqual([
      ["Starters", "c1", 2],
      ["Biryani & Rice", null, 2],
    ]);
    expect(doc.result.tags).toEqual([
      { key: "t0", name: "Spicy", existingTagId: "spicy", platform: true },
      { key: "t1", name: "Family pack", existingTagId: null, platform: false },
      { key: "t2", name: "Chef's special", existingTagId: "chefs-special", platform: true },
    ]);
    expect(doc.result.categories[1].items[1]).toMatchObject({ name: "Chicken Biryani (Full)", tagKeys: ["t1", "t2"] });
    // The organise call saw the dishes and the restaurant's categories, never prices.
    const call = sent.find(isOrganize) as { messages: { content: { text: string }[] }[] };
    const text = call.messages[0].content[0].text;
    expect(text).toContain("Paneer Tikka");
    expect(text).toContain('"existingCategories":[{"ref":"e0","name":"Starters"}]');
    expect(text).not.toContain("24900");
  });

  it("fails and gives the quota back when nothing could be read", async () => {
    const id = await queued();
    const api: MessagesApi = { async create() { return reply({ isMenu: false, currency: "", categories: [] }); } };
    expect(await runMenuImport(db, importDoc(id), deps(api))).toBe("failed");
    expect((await importDoc(id).get()).get("error")).toBe("nothing-found");
    expect(await quotaUsed()).toBe(0);
  });

  it("fails with the AI error when every page fails", async () => {
    const id = await queued();
    const api: MessagesApi = { async create() { return reply({ bad: true } as never); } };
    expect(await runMenuImport(db, importDoc(id), deps(api))).toBe("failed");
    expect((await importDoc(id).get()).get("error")).toBe("ai-failed");
  });
});

describe("commit and discard", () => {
  async function ready(): Promise<string> {
    const id = await queued();
    await runMenuImport(db, importDoc(id), deps(menuApi()));
    return id;
  }

  it("creates the confirmed tags and tags the dishes (M15)", async () => {
    const id = await ready();
    await db.doc(`restaurants/${RID}/tags/own1`).set({ name: "Family Pack", nameKey: "familypack", color: "#1565C0", sequence: 1000, deletedAt: null });
    const res = await commitMenuImport(db, owner(), {
      restaurantId: RID,
      importId: id,
      tags: [
        { key: "t0", name: "Spicy", existingTagId: "spicy" },
        { key: "t1", name: "family pack" },
        { key: "t2", name: "Jain" },
        { key: "t3", name: "Unused" },
      ],
      categories: [
        { name: "Starters", existingCategoryId: "c1", items: [{ name: "Chicken 65", priceMinor: 27900, dietaryLabelId: "non-vegetarian", tagKeys: ["t0"] }] },
        { name: "Biryani", items: [{ name: "Veg Biryani", priceMinor: 20000, dietaryLabelId: "vegetarian", tagKeys: ["t1", "t2", "t0"] }] },
      ],
    }, { clock: () => NOW });
    // "family pack" reuses the restaurant's tag; only "Jain" is new; "Unused" is not created.
    expect(res.tagIds).toHaveLength(1);
    const jain = (await db.doc(`restaurants/${RID}/tags/${res.tagIds[0]}`).get()).data();
    expect(jain).toMatchObject({ name: "Jain", nameKey: "jain", sequence: 2000, deletedAt: null, importId: id });
    expect(jain?.color).toMatch(/^#[0-9A-F]{6}$/);
    const items = await Promise.all(res.itemIds.map((i) => db.doc(`restaurants/${RID}/items/${i}`).get()));
    expect(items[0].get("tagIds")).toEqual(["spicy"]);
    expect(items[1].get("tagIds")).toEqual(["own1", res.tagIds[0], "spicy"]);
    expect((await importDoc(id).get()).get("created")).toEqual({ categories: 1, items: 2, tags: 1 });
    expect((await db.collection(`restaurants/${RID}/tags`).get()).size).toBe(2);
  });

  it("refuses unknown tag keys, unknown tag ids and more than 30 restaurant tags (M15)", async () => {
    const id = await ready();
    const base = { restaurantId: RID, importId: id };
    const cat = (tagKeys: string[]) => [{ name: "New", items: [{ name: "Dish", priceMinor: 100, dietaryLabelId: "vegan", tagKeys }] }];
    expect(await codeOf(commitMenuImport(db, owner(), { ...base, tags: [], categories: cat(["t9"]) }))).toBe("invalid-input");
    expect(await codeOf(commitMenuImport(db, owner(), { ...base, tags: [{ key: "t0", name: "X", existingTagId: "made-up" }], categories: cat(["t0"]) }))).toBe("invalid-input");
    await Promise.all(Array.from({ length: 30 }, (_, n) => db.doc(`restaurants/${RID}/tags/x${n}`).set({ name: `T${n}`, nameKey: `t${n}`, deletedAt: null })));
    expect(await codeOf(commitMenuImport(db, owner(), { ...base, tags: [{ key: "t0", name: "Brand new" }], categories: cat(["t0"]) }))).toBe("limit-reached");
    expect((await importDoc(id).get()).get("status")).toBe("ready_for_review");
  });


  it("writes reviewed dishes: into the existing category, and a new inactive one", async () => {
    const id = await ready();
    const res = await commitMenuImport(db, owner(), {
      restaurantId: RID,
      importId: id,
      categories: [
        { name: "Starters", existingCategoryId: "c1", items: [{ name: "Chicken 65", priceMinor: 27900, dietaryLabelId: "non-vegetarian" }] },
        { name: "Biryani", items: [{ name: "Chicken Biryani (Half)", priceMinor: 18000, dietaryLabelId: "non-vegetarian" }, { name: "Chicken Biryani (Full)", description: "Serves two", priceMinor: 32000, dietaryLabelId: "non-vegetarian" }] },
      ],
    }, { clock: () => NOW });
    expect(res.categoryIds).toHaveLength(1);
    expect(res.itemIds).toHaveLength(3);

    const cat = (await db.doc(`restaurants/${RID}/categories/${res.categoryIds[0]}`).get()).data();
    expect(cat).toMatchObject({ name: "Biryani", active: false, sequence: 2000, deletedAt: null, importId: id });
    const items = await Promise.all(res.itemIds.map((i) => db.doc(`restaurants/${RID}/items/${i}`).get()));
    expect(items[0].data()).toMatchObject({ categoryId: "c1", name: "Chicken 65", sequence: 2000, available: true, tagIds: [], image: null, deletedAt: null });
    expect(items[2].data()).toMatchObject({ categoryId: res.categoryIds[0], description: "Serves two", priceMinor: 32000, sequence: 2000 });
    expect((await importDoc(id).get()).data()).toMatchObject({ status: "committed", created: { categories: 1, items: 3 } });
    expect((await db.doc(`restaurants/${RID}`).get()).get("counts")).toEqual({ items: 4, categories: 2 });

    // Only once.
    expect(await codeOf(commitMenuImport(db, owner(), { restaurantId: RID, importId: id, categories: [{ name: "X", items: [{ name: "Y", priceMinor: 1, dietaryLabelId: "vegan" }] }] }))).toBe("invalid-input");
  });

  it("checks plan limits, labels and categories", async () => {
    const id = await ready();
    const one = (extra: Record<string, unknown> = {}) => ({ restaurantId: RID, importId: id, categories: [{ name: "New", items: [{ name: "Dish", priceMinor: 100, dietaryLabelId: "vegan" }] }], ...extra });
    expect(await codeOf(commitMenuImport(db, owner(), { ...one(), categories: [{ name: "New", items: [{ name: "Dish", priceMinor: 100, dietaryLabelId: "made-up" }] }] }))).toBe("invalid-input");
    expect(await codeOf(commitMenuImport(db, owner(), { ...one(), categories: [{ name: "New", existingCategoryId: "gone", items: [{ name: "Dish", priceMinor: 100, dietaryLabelId: "vegan" }] }] }))).toBe("category-deleted");
    expect(await codeOf(commitMenuImport(db, owner(), { ...one(), categories: [{ name: "New", items: [{ name: "Dish", priceMinor: 1.5, dietaryLabelId: "vegan" }] }] }))).toBe("invalid-input");
    await db.doc("plans/pro").set({ limits: { maxItems: 2, maxCategories: 10 } });
    expect(await codeOf(commitMenuImport(db, owner(), { ...one(), categories: [{ name: "New", items: [{ name: "A", priceMinor: 1, dietaryLabelId: "vegan" }, { name: "B", priceMinor: 1, dietaryLabelId: "vegan" }] }] }))).toBe("limit-reached");
    expect((await importDoc(id).get()).get("status")).toBe("ready_for_review");
  });

  it("discard deletes the files; the purge removes old imports", async () => {
    const id = await ready();
    await discardMenuImport(db, owner(), { restaurantId: RID, importId: id }, { store });
    expect(store.deleted).toEqual([importPrefix(RID, id)]);
    expect((await importDoc(id).get()).data()).toMatchObject({ status: "discarded" });
    expect((await importDoc(id).get()).get("result")).toBeUndefined();

    await importDoc("old").set({ status: "committed", expireAt: Timestamp.fromMillis(NOW.getTime() - 1) });
    const deleted: string[] = [];
    expect(await purgeMenuImports(db, NOW, async (p) => { deleted.push(p); })).toBe(1);
    expect(deleted).toEqual([importPrefix(RID, "old")]);
    expect((await importDoc("old").get()).exists).toBe(false);
    expect((await importDoc(id).get()).exists).toBe(true);
  });
});

describe("menu import refusals", () => {
  it("other owners cannot process, commit or discard; a running import can't be discarded", async () => {
    const id = await queued();
    const other = owner("u2", OTHER);
    expect(await codeOf(processMenuImport(db, other, { restaurantId: RID, importId: id, files: ["page1.jpg"] }, { store }))).toBe("permission-denied");
    expect(await codeOf(commitMenuImport(db, other, { restaurantId: RID, importId: id, categories: [{ name: "X", items: [{ name: "Y", priceMinor: 1, dietaryLabelId: "vegan" }] }] }))).toBe("permission-denied");
    expect(await codeOf(discardMenuImport(db, other, { restaurantId: RID, importId: id }, { store }))).toBe("permission-denied");
    expect(await codeOf(discardMenuImport(db, owner(), { restaurantId: RID, importId: id }, { store }))).toBe("invalid-input");
    expect(await codeOf(commitMenuImport(db, owner(), { restaurantId: RID, importId: id, categories: [] }))).toBe("invalid-input");
    expect(await codeOf(startMenuImport(db, null, { restaurantId: RID }))).toBe("unauthenticated");
  });

  it("a 429 on a page is retried and the import still succeeds", async () => {
    const id = await queued();
    let n = 0;
    const api: MessagesApi = {
      async create() {
        n++;
        if (n === 1) throw new Anthropic.RateLimitError(429, { type: "error" }, "busy", new Headers());
        return reply(PAGE);
      },
    };
    expect(await runMenuImport(db, importDoc(id), deps(api))).toBe("ready_for_review");
    // The page (429, then OK), then the organise call and its validation retry.
    expect(n).toBe(4);
  });
});
