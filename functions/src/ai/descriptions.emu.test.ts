import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { BetaMessageBatch, BetaMessageBatchIndividualResponse } from "@anthropic-ai/sdk/resources/beta/messages/batches";

import { appErrorCodeOf } from "../lib/errors";
import { translationKey } from "../publishing/snapshot";
import { admin, resetEmulators } from "../testing/emulator";
import type { BatchesApi, MessagesApi } from "./claudeClient";
import {
  generateDescriptionsForMenu,
  generateDishDescriptions,
  pollAllBatches,
  reviewDishDescription,
  SYNC_BULK_MAX,
  type DescriptionDeps,
} from "./descriptions";
import { DESCRIPTIONS_PROMPT_VERSION } from "./prompts/descriptions";

jest.mock("firebase-functions/logger");

const { db } = admin();
const RID = "rest_ai";
const OTHER = "rest_other";
const NOW = new Date("2026-11-28T10:00:00Z");
const DAY = "2026-11-28"; // Asia/Kolkata

const owner = (uid = "u1", rid = RID) => ({ uid, token: { email_verified: true, role: "owner", restaurantId: rid } });
const adminCaller = { uid: "a1", token: { email_verified: true, role: "platformAdmin", firebase: { sign_in_second_factor: "totp" } } };

const GOOD = {
  en: "Fragrant basmati rice layered with tender chicken and slow-cooked spices.",
  ta: "மென்மையான கோழி இறைச்சியுடன் மசாலா சேர்த்து சமைத்த மணமுள்ள பாசுமதி பிரியாணி.",
  ar: "أرز بسمتي عطري بطبقات من الدجاج الطري والتوابل المطهوة ببطء.",
};

function message(output: unknown, extra: Partial<BetaMessage> = {}): BetaMessage {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text: typeof output === "string" ? output : JSON.stringify(output) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 600, output_tokens: 150, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    ...extra,
  } as unknown as BetaMessage;
}

/** A fake Messages API that answers from a queue (last answer repeats). */
function fakeApi(...answers: (BetaMessage | Error)[]): MessagesApi & { calls: number; params: unknown[] } {
  const api = {
    calls: 0,
    params: [] as unknown[],
    async create(params: unknown) {
      api.params.push(params);
      const a = answers[Math.min(api.calls, answers.length - 1)];
      api.calls++;
      if (a instanceof Error) throw a;
      return a;
    },
  };
  return api as MessagesApi & { calls: number; params: unknown[] };
}

const deps = (api: MessagesApi, extra: DescriptionDeps = {}): DescriptionDeps => ({
  api,
  sleep: async () => undefined,
  clock: () => NOW,
  ...extra,
});

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return appErrorCodeOf(e) ?? String(e);
  }
  throw new Error("expected rejection");
}

const doc = async (path: string) => (await db.doc(path).get()).data();
const quotaUsed = async () => (await doc(`restaurants/${RID}/aiUsageDaily/${DAY}`))?.counts?.descriptions ?? 0;

async function seed(): Promise<void> {
  const restaurant = (ownerUid: string, extra: Record<string, unknown> = {}) => ({
    name: "Spice Garden",
    businessType: "restaurant",
    country: "IN",
    ownerUid,
    status: "active",
    planId: "pro",
    timezone: "Asia/Kolkata",
    ...extra,
  });
  await Promise.all([
    db.doc(`restaurants/${RID}`).set(restaurant("u1")),
    db.doc(`restaurants/${OTHER}`).set(restaurant("u2", { planId: "free" })),
    db.doc(`restaurants/${RID}/categories/c1`).set({ name: "Biryani", deletedAt: null }),
    db.doc("dietaryLabels/nonVeg").set({ name: "Non-vegetarian" }),
    db.doc("itemTags/spicy").set({ name: "Spicy" }),
    db.doc(`restaurants/${RID}/items/i1`).set({
      name: "Chicken Biryani",
      categoryId: "c1",
      dietaryLabelId: "nonVeg",
      tagIds: ["spicy"],
      priceMinor: 25000,
      description: "",
      deletedAt: null,
    }),
    db.doc(`restaurants/${RID}/items/gone`).set({ name: "Old dish", categoryId: "c1", deletedAt: new Date() }),
  ]);
}

beforeEach(async () => {
  await resetEmulators();
  await seed();
});

describe("generateDishDescriptions", () => {
  it("writes a draft in three languages and leaves the dish alone", async () => {
    const api = fakeApi(message(GOOD));
    const res = await generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1", facts: { spiceLevel: "hot" } }, deps(api));
    expect(res).toEqual({ itemId: "i1", status: "draft", text: GOOD, promptVersion: DESCRIPTIONS_PROMPT_VERSION });

    const draft = await doc(`restaurants/${RID}/aiDescriptions/i1`);
    expect(draft).toMatchObject({ ...GOOD, status: "draft", languages: ["en", "ta", "ar"], tone: "classic", facts: { spiceLevel: "hot" }, model: "claude-sonnet-5-5", promptVersion: DESCRIPTIONS_PROMPT_VERSION, generatedBy: "u1" });
    expect((await doc(`restaurants/${RID}/items/i1`))?.description).toBe("");
    expect(await quotaUsed()).toBe(1);

    // The prompt carries the dish's facts as data, and nothing from the key.
    const sent = JSON.stringify(api.params[0]);
    expect(sent).toContain("Chicken Biryani");
    expect(sent).toContain("Biryani");
    expect(sent).toContain("Non-vegetarian");
    expect(sent).toContain("Spicy");
    expect(sent).toContain("spice level: hot");

    const usage = await db.collection("aiUsage").where("restaurantId", "==", RID).get();
    expect(usage.size).toBe(1);
    expect(JSON.stringify(usage.docs[0].data())).not.toContain("Biryani");
  });

  it("retries once on output that fails validation", async () => {
    const api = fakeApi(message({ en: "" }), message(GOOD));
    await generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1" }, deps(api));
    expect(api.calls).toBe(2);
  });

  it("retries a 429 and then succeeds", async () => {
    const limited = new Anthropic.RateLimitError(429, { type: "error" }, "busy", new Headers());
    const api = fakeApi(limited, message(GOOD));
    await generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1" }, deps(api));
    expect(api.calls).toBe(2);
  });

  it("fails with ai-failed and gives the quota back when a language is in the wrong script", async () => {
    const api = fakeApi(message({ ...GOOD, ta: "Chicken biryani in English" }));
    expect(await codeOf(generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1" }, deps(api)))).toBe("ai-failed");
    expect(await quotaUsed()).toBe(0);
    expect(await doc(`restaurants/${RID}/aiDescriptions/i1`)).toBeUndefined();
  });

  it("asks only for the requested languages", async () => {
    const api = fakeApi(message({ ta: GOOD.ta }));
    const res = await generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1", languages: ["ta"] }, deps(api));
    expect(res.text).toEqual({ ta: GOOD.ta });
  });

  it("stops at the daily quota", async () => {
    await db.doc(`restaurants/${RID}`).update({ aiOverrides: { dailyDescriptions: 1 } });
    const api = fakeApi(message(GOOD));
    await generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1" }, deps(api));
    expect(await codeOf(generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1" }, deps(api)))).toBe("ai-quota-reached");
    expect(api.calls).toBe(1);
  });

  it("refuses when the plan or an override turns the feature off", async () => {
    const api = fakeApi(message(GOOD));
    expect(await codeOf(generateDishDescriptions(db, owner("u2", OTHER), { restaurantId: OTHER, itemId: "i1" }, deps(api)))).toBe("ai-disabled");
    await db.doc(`restaurants/${RID}`).update({ aiOverrides: { descriptions: false } });
    expect(await codeOf(generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1" }, deps(api)))).toBe("ai-disabled");
    expect(api.calls).toBe(0);
  });

  it("refuses strangers, other owners and bad input before calling Claude", async () => {
    const api = fakeApi(message(GOOD));
    expect(await codeOf(generateDishDescriptions(db, null, { restaurantId: RID, itemId: "i1" }, deps(api)))).toBe("unauthenticated");
    expect(await codeOf(generateDishDescriptions(db, owner("u2", OTHER), { restaurantId: RID, itemId: "i1" }, deps(api)))).toBe("permission-denied");
    expect(await codeOf(generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1", languages: ["fr"] }, deps(api)))).toBe("invalid-input");
    expect(await codeOf(generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1", extra: 1 }, deps(api)))).toBe("invalid-input");
    expect(await codeOf(generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "gone" }, deps(api)))).toBe("not-found");
    expect(api.calls).toBe(0);
  });

  it("lets a platform admin run it for support, with an audit entry", async () => {
    await generateDishDescriptions(db, adminCaller, { restaurantId: RID, itemId: "i1" }, deps(fakeApi(message(GOOD))));
    const audit = await db.collection("auditLogs").where("action", "==", "ai.descriptionsGenerate").get();
    expect(audit.docs.map((d) => d.get("actorUid"))).toEqual(["a1"]);
  });
});

describe("reviewDishDescription", () => {
  beforeEach(async () => {
    await generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1" }, deps(fakeApi(message(GOOD))));
  });

  it("approve: English to the dish, Tamil and Arabic to translations, keyed to the English", async () => {
    const res = await reviewDishDescription(db, owner(), { restaurantId: RID, itemId: "i1", action: "approve" }, { clock: () => NOW });
    expect(res.status).toBe("approved");
    expect((await doc(`restaurants/${RID}/items/i1`))?.description).toBe(GOOD.en);
    expect(await doc(`restaurants/${RID}/translations/i1`)).toMatchObject({
      description: { ta: GOOD.ta, ar: GOOD.ar },
      forDescription: translationKey(GOOD.en),
      forText: GOOD.en,
      source: "ai",
      updatedBy: "u1",
    });
    expect((await doc(`restaurants/${RID}/aiDescriptions/i1`))?.status).toBe("approved");
  });

  it("approve with edits marks the source as the owner", async () => {
    const res = await reviewDishDescription(db, owner(), { restaurantId: RID, itemId: "i1", action: "approve", text: { en: "Layered chicken biryani." } });
    expect(res.status).toBe("edited");
    expect((await doc(`restaurants/${RID}/items/i1`))?.description).toBe("Layered chicken biryani.");
    expect((await doc(`restaurants/${RID}/translations/i1`))?.source).toBe("owner");
    expect((await doc(`restaurants/${RID}/translations/i1`))?.forDescription).toBe(translationKey("Layered chicken biryani."));
  });

  it("rejects an empty or too long edit", async () => {
    expect(await codeOf(reviewDishDescription(db, owner(), { restaurantId: RID, itemId: "i1", action: "approve", text: { en: " " } }))).toBe("invalid-input");
    expect(await codeOf(reviewDishDescription(db, owner(), { restaurantId: RID, itemId: "i1", action: "approve", text: { en: "x".repeat(501) } }))).toBe("invalid-input");
  });

  it("discard changes nothing on the menu, and a second review finds nothing", async () => {
    await reviewDishDescription(db, owner(), { restaurantId: RID, itemId: "i1", action: "discard" });
    expect((await doc(`restaurants/${RID}/items/i1`))?.description).toBe("");
    expect(await doc(`restaurants/${RID}/translations/i1`)).toBeUndefined();
    expect(await codeOf(reviewDishDescription(db, owner(), { restaurantId: RID, itemId: "i1", action: "approve" }))).toBe("not-found");
  });

  it("drops the other language when the English changed since it was approved", async () => {
    await reviewDishDescription(db, owner(), { restaurantId: RID, itemId: "i1", action: "approve" });
    await db.doc(`restaurants/${RID}/items/i1`).update({ description: "Owner rewrote this." });
    await generateDishDescriptions(db, owner(), { restaurantId: RID, itemId: "i1", languages: ["ta"] }, deps(fakeApi(message({ ta: GOOD.ta }))));
    await reviewDishDescription(db, owner(), { restaurantId: RID, itemId: "i1", action: "approve" });
    expect(await doc(`restaurants/${RID}/translations/i1`)).toMatchObject({
      description: { ta: GOOD.ta },
      forDescription: translationKey("Owner rewrote this."),
    });
    expect((await doc(`restaurants/${RID}/translations/i1`))?.description.ar).toBeUndefined();
  });

  it("still works after the plan loses the feature, but only for the owner", async () => {
    await db.doc(`restaurants/${RID}`).update({ aiOverrides: { descriptions: false } });
    expect(await codeOf(reviewDishDescription(db, owner("u2", OTHER), { restaurantId: RID, itemId: "i1", action: "approve" }))).toBe("permission-denied");
    expect((await reviewDishDescription(db, owner(), { restaurantId: RID, itemId: "i1", action: "approve" })).status).toBe("approved");
  });
});

async function addItems(n: number): Promise<string[]> {
  const ids = Array.from({ length: n }, (_, i) => `d${String(i).padStart(2, "0")}`);
  const batch = db.batch();
  for (const id of ids) batch.set(db.doc(`restaurants/${RID}/items/${id}`), { name: `Dish ${id}`, categoryId: "c1", description: "", deletedAt: null });
  await batch.commit();
  return ids;
}

describe("generateDescriptionsForMenu", () => {
  it("does nothing when every dish has a description", async () => {
    await db.doc(`restaurants/${RID}/items/i1`).update({ description: "Has one." });
    expect(await generateDescriptionsForMenu(db, owner(), { restaurantId: RID }, deps(fakeApi(message(GOOD))))).toEqual({ mode: "none", count: 0 });
  });

  it("runs small menus in the call and gives back the units of dishes that failed", async () => {
    await addItems(2);
    // i1, d00, d01: every answer for d00 is unusable (it fails after one retry).
    const api: MessagesApi = {
      async create(params) {
        return JSON.stringify(params.messages).includes("Dish d00") ? message({ en: "" }) : message(GOOD);
      },
    };
    const res = await generateDescriptionsForMenu(db, owner(), { restaurantId: RID }, deps(api));
    expect(res.mode).toBe("sync");
    if (res.mode !== "sync") return;
    expect(res.count).toBe(3);
    expect(res.succeeded).toHaveLength(2);
    expect(res.failed).toEqual([expect.objectContaining({ code: "ai-failed" })]);
    expect(await quotaUsed()).toBe(2);
  });

  it("writes as many as today's quota allows and says how many are left", async () => {
    await addItems(3); // plus i1 = 4 dishes
    await db.doc(`restaurants/${RID}`).update({ aiOverrides: { dailyDescriptions: 2 } });
    const api = fakeApi(message(GOOD));
    const res = await generateDescriptionsForMenu(db, owner(), { restaurantId: RID }, deps(api));
    expect(res).toEqual(expect.objectContaining({ mode: "sync", count: 2, skipped: 2 }));
    expect(api.calls).toBe(2);
    expect(await quotaUsed()).toBe(2);
    // Nothing left today: refused before any call.
    expect(await codeOf(generateDescriptionsForMenu(db, owner(), { restaurantId: RID }, deps(api)))).toBe("ai-quota-reached");
    expect(api.calls).toBe(2);
  });

  it("sends large menus as a batch, then writes the drafts when it ends", async () => {
    const ids = await addItems(SYNC_BULK_MAX + 4); // plus i1 = 25 dishes
    let state: "in_progress" | "ended" = "in_progress";
    let created: { requests: { custom_id: string; params: Record<string, unknown> }[] } | undefined;
    const batches: BatchesApi = {
      async create(params) {
        created = params as never;
        return { id: "msgbatch_1", processing_status: "in_progress" } as BetaMessageBatch;
      },
      async retrieve() {
        return { id: "msgbatch_1", processing_status: state, request_counts: { processing: state === "ended" ? 0 : 25, succeeded: 0, errored: 0, canceled: 0, expired: 0 } } as BetaMessageBatch;
      },
      async results() {
        const lines: BetaMessageBatchIndividualResponse[] = (created?.requests ?? []).map((r, i) => ({
          custom_id: r.custom_id,
          result: i === 0 ? { type: "errored", error: { type: "error", error: { type: "api_error", message: "x" } } } : { type: "succeeded", message: message(GOOD) },
        }) as BetaMessageBatchIndividualResponse);
        return (async function* () {
          yield* lines;
        })();
      },
    };
    const d = deps(fakeApi(message(GOOD)), { batches });

    const res = await generateDescriptionsForMenu(db, owner(), { restaurantId: RID }, d);
    expect(res).toMatchObject({ mode: "batch", count: 25 });
    if (res.mode !== "batch") return;
    expect(created?.requests).toHaveLength(25);
    // Batches get no refusal-fallback beta (not supported there).
    expect(created?.requests[0].params.betas).toBeUndefined();
    expect(await quotaUsed()).toBe(25);

    // A second run while one is open is refused.
    expect(await codeOf(generateDescriptionsForMenu(db, owner(), { restaurantId: RID, scope: "all" }, d))).toBe("already-exists");

    await pollAllBatches(db, d);
    expect((await doc(`restaurants/${RID}/aiBatches/${res.batchId}`))?.status).toBe("in_progress");

    state = "ended";
    await pollAllBatches(db, d);
    const batch = await doc(`restaurants/${RID}/aiBatches/${res.batchId}`);
    expect(batch).toMatchObject({ status: "ended", counts: { total: 25, succeeded: 24, failed: 1, written: 24 } });
    const drafts = await db.collection(`restaurants/${RID}/aiDescriptions`).get();
    expect(drafts.size).toBe(24);
    expect(drafts.docs[0].data()).toMatchObject({ status: "draft", batchId: res.batchId, en: GOOD.en });
    expect(await quotaUsed()).toBe(24);
    expect(ids.length).toBe(24);

    // Polling again does nothing more.
    await pollAllBatches(db, d);
    expect(await quotaUsed()).toBe(24);
  });
});

describe("generateDescriptionsForMenu refusals", () => {
  it("refuses Free plans, other owners, strangers and bad input before calling Claude", async () => {
    const api = fakeApi(message(GOOD));
    expect(await codeOf(generateDescriptionsForMenu(db, owner("u2", OTHER), { restaurantId: OTHER }, deps(api)))).toBe("ai-disabled");
    expect(await codeOf(generateDescriptionsForMenu(db, owner("u2", OTHER), { restaurantId: RID }, deps(api)))).toBe("permission-denied");
    expect(await codeOf(generateDescriptionsForMenu(db, null, { restaurantId: RID }, deps(api)))).toBe("unauthenticated");
    expect(await codeOf(generateDescriptionsForMenu(db, owner(), { restaurantId: RID, scope: "some" }, deps(api)))).toBe("invalid-input");
    expect(await codeOf(generateDescriptionsForMenu(db, owner(), { restaurantId: RID, itemIds: [] }, deps(api)))).toBe("invalid-input");
    expect(api.calls).toBe(0);
  });

  it("a 429 inside a bulk run is retried and the dish still succeeds", async () => {
    const limited = new Anthropic.RateLimitError(429, { type: "error" }, "busy", new Headers());
    const api = fakeApi(limited, message(GOOD));
    const res = await generateDescriptionsForMenu(db, owner(), { restaurantId: RID }, deps(api));
    expect(res).toMatchObject({ mode: "sync", count: 1, succeeded: ["i1"], failed: [] });
  });
});
