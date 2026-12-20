import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import sharp from "sharp";

import { appErrorCodeOf } from "../lib/errors";
import { DIETARY_LABELS } from "../menu/seed-data";
import { admin, resetEmulators } from "../testing/emulator";
import type { MessagesApi } from "./claudeClient";
import { drawDishImage, generateDishImages, reviewDishImage, type IllustrationStore } from "./dishImages";

jest.mock("firebase-functions/logger");

const { db } = admin();
const RID = "rest_img";
const FREE = "rest_free_img";
const NOW = new Date("2026-11-29T06:00:00Z");
const owner = (uid = "u1", rid = RID) => ({ uid, token: { email_verified: true, role: "owner", restaurantId: rid } });

const GOOD_SVG =
  "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1024 1024\"><rect width=\"1024\" height=\"1024\" fill=\"#FDF6E3\"/>" +
  "<ellipse cx=\"512\" cy=\"600\" rx=\"380\" ry=\"120\" fill=\"#ffffff\"/>" +
  Array.from({ length: 8 }, (_, n) => `<circle cx="${380 + n * 35}" cy="560" r="30" fill="#E6A23C"/>`).join("") +
  "<script>alert(1)</script></svg>";

function reply(svg: string): BetaMessage {
  return {
    id: "m",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text: JSON.stringify({ svg }) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 900, output_tokens: 4000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as BetaMessage;
}

function memoryStore(): IllustrationStore & { files: Map<string, { data: Buffer; metadata?: Record<string, string> }> } {
  const files = new Map<string, { data: Buffer; metadata?: Record<string, string> }>();
  return {
    files,
    async read(path) {
      const f = files.get(path);
      if (!f) throw new Error(`missing ${path}`);
      return f.data;
    },
    async write(path, data, { metadata }) {
      files.set(path, { data, metadata });
    },
  };
}

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return appErrorCodeOf(e) ?? String(e);
  }
  throw new Error("expected rejection");
}

let store: ReturnType<typeof memoryStore>;
const imageDoc = (iid: string) => db.doc(`restaurants/${RID}/aiImages/${iid}`);
const quotaUsed = async () => (await db.doc(`restaurants/${RID}/aiUsageDaily/2026-11-29`).get()).get("counts.images") ?? 0;
const deps = (api: MessagesApi) => ({ api, store, sleep: async () => undefined, clock: () => NOW });

beforeEach(async () => {
  await resetEmulators();
  store = memoryStore();
  const restaurant = (ownerUid: string, planId: string) => ({ name: "Spice Garden", ownerUid, status: "active", planId, currency: "INR", timezone: "Asia/Kolkata", businessType: "South Indian" });
  await Promise.all([
    db.doc(`restaurants/${RID}`).set(restaurant("u1", "pro")),
    db.doc(`restaurants/${FREE}`).set(restaurant("u2", "free")),
    db.doc(`restaurants/${RID}/categories/c1`).set({ name: "Biryani", sequence: 1000, active: true, deletedAt: null }),
    db.doc(`restaurants/${RID}/items/i1`).set({ name: "Veg Biryani", description: "Basmati, vegetables", categoryId: "c1", dietaryLabelId: "vegetarian", sequence: 1000, deletedAt: null, image: null }),
    db.doc(`restaurants/${RID}/items/i2`).set({ name: "Chicken 65", description: "", categoryId: "c1", dietaryLabelId: "non-vegetarian", sequence: 2000, deletedAt: null, image: null }),
    db.doc(`restaurants/${RID}/items/gone`).set({ name: "Old", categoryId: "c1", sequence: 3000, deletedAt: new Date() }),
    ...DIETARY_LABELS.map(({ id, ...d }) => db.doc(`dietaryLabels/${id}`).set(d)),
  ]);
});

describe("generateDishImages", () => {
  it("queues live dishes with one quota unit each and skips deleted or busy ones", async () => {
    const res = await generateDishImages(db, owner(), { restaurantId: RID, itemIds: ["i1", "i2", "gone", "i1"] }, { clock: () => NOW });
    expect(res.queued).toEqual(["i1", "i2"]);
    expect(res.skipped).toEqual(["gone"]);
    expect(await quotaUsed()).toBe(2);
    expect((await imageDoc("i1").get()).data()).toMatchObject({ status: "queued", jobId: res.jobId, quotaDay: "2026-11-29" });
    const job = (await db.doc(`restaurants/${RID}/aiImageJobs/${res.jobId}`).get()).data();
    expect(job).toMatchObject({ status: "running", counts: { total: 2, done: 0, failed: 0 }, createdBy: "u1" });

    const again = await generateDishImages(db, owner(), { restaurantId: RID, itemIds: ["i1"] }, { clock: () => NOW });
    expect(again).toEqual({ jobId: null, queued: [], skipped: ["i1"] });
    expect(await quotaUsed()).toBe(2);
  });

  it("refuses plans without illustrations, other owners and the daily quota", async () => {
    expect(await codeOf(generateDishImages(db, owner("u2", FREE), { restaurantId: FREE, itemIds: ["i1"] }))).toBe("ai-disabled");
    expect(await codeOf(generateDishImages(db, owner("u2", FREE), { restaurantId: RID, itemIds: ["i1"] }))).toBe("permission-denied");
    expect(await codeOf(generateDishImages(db, null, { restaurantId: RID, itemIds: ["i1"] }))).toBe("unauthenticated");
    await db.doc(`restaurants/${RID}`).update({ aiOverrides: { dailyImages: 1 } });
    expect(await codeOf(generateDishImages(db, owner(), { restaurantId: RID, itemIds: ["i1", "i2"] }))).toBe("ai-quota-reached");
    expect((await imageDoc("i1").get()).exists).toBe(false);
    // An admin override turns it on for a Free restaurant.
    await db.doc(`restaurants/${FREE}/items/f1`).set({ name: "Dosa", categoryId: "x", deletedAt: null });
    await db.doc(`restaurants/${FREE}`).update({ aiOverrides: { images: true } });
    expect((await generateDishImages(db, owner("u2", FREE), { restaurantId: FREE, itemIds: ["f1"] })).queued).toEqual(["f1"]);
  });
});

describe("drawDishImage", () => {
  it("draws a sanitised SVG into a 1024 px PNG draft", async () => {
    const { jobId } = await generateDishImages(db, owner(), { restaurantId: RID, itemIds: ["i1"] }, { clock: () => NOW });
    const sent: unknown[] = [];
    const api: MessagesApi = { async create(p) { sent.push(p); return reply(GOOD_SVG); } };
    expect(await drawDishImage(db, imageDoc("i1"), deps(api))).toBe("draft");

    const doc = (await imageDoc("i1").get()).data()!;
    expect(doc).toMatchObject({ status: "draft", model: "claude-sonnet-5-5" });
    expect(doc.path).toMatch(new RegExp(`^restaurants/${RID}/ai-images/i1/[0-9a-f-]{36}\\.png$`));
    const meta = await sharp(store.files.get(doc.path)!.data).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["png", 1024, 1024]);
    expect((await db.doc(`restaurants/${RID}/aiImageJobs/${jobId}`).get()).get("counts")).toEqual({ total: 1, done: 1, failed: 0 });

    // The prompt says vegetarian, with the category and cuisine.
    const text = JSON.stringify((sent[0] as { messages: unknown }).messages);
    expect(text).toContain("Veg Biryani");
    expect(text).toContain("vegetarian");
    expect(text).toContain("South Indian");
    // A second trigger does nothing.
    expect(await drawDishImage(db, imageDoc("i1"), deps(api))).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it("draws again once when the SVG is rejected, then fails and gives the unit back", async () => {
    await generateDishImages(db, owner(), { restaurantId: RID, itemIds: ["i1"] }, { clock: () => NOW });
    let n = 0;
    const api: MessagesApi = { async create() { n++; return reply("<svg xmlns=\"http://www.w3.org/2000/svg\"><rect width=\"1\" height=\"1\"/></svg>"); } };
    expect(await drawDishImage(db, imageDoc("i1"), deps(api))).toBe("failed");
    expect(n).toBe(2);
    expect((await imageDoc("i1").get()).data()).toMatchObject({ status: "failed", error: "ai-failed" });
    expect(await quotaUsed()).toBe(0);
  });
});

describe("reviewDishImage", () => {
  async function drafted(iid = "i1"): Promise<string> {
    await generateDishImages(db, owner(), { restaurantId: RID, itemIds: [iid] }, { clock: () => NOW });
    await drawDishImage(db, imageDoc(iid), deps({ async create() { return reply(GOOD_SVG); } }));
    return String((await imageDoc(iid).get()).get("path"));
  }

  it("approve hands the PNG to the image pipeline with the dish as target", async () => {
    await drafted();
    const res = await reviewDishImage(db, owner(), { restaurantId: RID, itemId: "i1", action: "approve" }, { store, clock: () => NOW });
    expect(res.status).toBe("approved");
    expect(res.imagePath).toMatch(new RegExp(`^restaurants/${RID}/images/[0-9a-f-]{36}/original\\.png$`));
    expect(store.files.get(res.imagePath!)?.metadata).toEqual({ purpose: "item", targetPath: `restaurants/${RID}/items/i1`, field: "image", source: "ai-illustration" });
    expect((await imageDoc("i1").get()).data()).toMatchObject({ status: "approved", reviewedBy: "u1" });
    expect(await codeOf(reviewDishImage(db, owner(), { restaurantId: RID, itemId: "i1", action: "approve" }, { store }))).toBe("invalid-input");
  });

  it("discard drops the draft; other owners can't review", async () => {
    await drafted();
    expect(await codeOf(reviewDishImage(db, owner("u2", FREE), { restaurantId: RID, itemId: "i1", action: "approve" }, { store }))).toBe("permission-denied");
    expect((await reviewDishImage(db, owner(), { restaurantId: RID, itemId: "i1", action: "discard" }, { store })).status).toBe("discarded");
    expect([...store.files.keys()].some((k) => k.includes("/images/"))).toBe(false);
  });
});
