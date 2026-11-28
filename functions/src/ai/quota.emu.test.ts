import { admin, resetEmulators } from "../testing/emulator";
import { appErrorCodeOf } from "../lib/errors";
import { reserveQuota, quotaDay } from "./quota";
import { firestoreUsageRecorder } from "./usage";

jest.mock("firebase-functions/logger");

const { db } = admin();
const RID = "rest_ai";
const NOW = new Date("2026-11-28T20:00:00Z"); // 29 Nov in Asia/Kolkata

beforeEach(async () => {
  await resetEmulators();
});

describe("reserveQuota", () => {
  it("counts per restaurant-local day and stops at the limit", async () => {
    const day = quotaDay(NOW, "Asia/Kolkata");
    expect(day).toBe("2026-11-29");
    const a = await reserveQuota(db, { restaurantId: RID, feature: "descriptions", limit: 3, units: 2, timeZone: "Asia/Kolkata", now: NOW });
    expect(a.used).toBe(2);
    await reserveQuota(db, { restaurantId: RID, feature: "descriptions", limit: 3, timeZone: "Asia/Kolkata", now: NOW });
    let code: string | undefined;
    try {
      await reserveQuota(db, { restaurantId: RID, feature: "descriptions", limit: 3, timeZone: "Asia/Kolkata", now: NOW });
    } catch (e) {
      code = appErrorCodeOf(e);
    }
    expect(code).toBe("ai-quota-reached");
    const snap = await db.doc(`restaurants/${RID}/aiUsageDaily/${day}`).get();
    expect(snap.get("counts.descriptions")).toBe(3);
  });

  it("never lets concurrent calls pass the last unit", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => reserveQuota(db, { restaurantId: RID, feature: "chat", limit: 4, now: NOW })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(4);
    expect(results.filter((r) => r.status === "rejected").map((r) => appErrorCodeOf((r as PromiseRejectedResult).reason))).toEqual(["ai-quota-reached", "ai-quota-reached"]);
  });

  it("gives units back on release, once", async () => {
    const r = await reserveQuota(db, { restaurantId: RID, feature: "menuImport", limit: 1, now: NOW });
    await r.release();
    await r.release();
    const again = await reserveQuota(db, { restaurantId: RID, feature: "menuImport", limit: 1, now: NOW });
    expect(again.used).toBe(1);
  });

  it("keeps features apart", async () => {
    await reserveQuota(db, { restaurantId: RID, feature: "chat", limit: 1, now: NOW });
    const d = await reserveQuota(db, { restaurantId: RID, feature: "descriptions", limit: 1, now: NOW });
    expect(d.used).toBe(1);
  });
});

describe("firestoreUsageRecorder", () => {
  it("writes a text-free event with TTL and rolls it up per day", async () => {
    const record = firestoreUsageRecorder(db, () => NOW);
    const e = {
      feature: "descriptions" as const,
      restaurantId: RID,
      model: "claude-sonnet-5-5",
      promptVersion: "desc-1",
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      latencyMs: 900,
      ok: true,
      timeZone: "Asia/Kolkata",
    };
    await record(e);
    await record({ ...e, ok: false, errorCode: "output-schema" });

    const events = await db.collection("aiUsage").where("restaurantId", "==", RID).get();
    expect(events.size).toBe(2);
    const first = events.docs[0].data();
    expect(Object.keys(first).sort()).toEqual(
      ["at", "batch", "cacheReadTokens", "cacheWriteTokens", "costMicroUsd", "day", "errorCode", "expireAt", "feature", "inputTokens", "latencyMs", "model", "ok", "outputTokens", "promptVersion", "restaurantId"].sort(),
    );
    expect(first.expireAt.toMillis() - NOW.getTime()).toBe(90 * 86_400_000);

    const daily = (await db.doc(`restaurants/${RID}/aiUsageDaily/2026-11-29`).get()).data();
    // 1000 × $2 + 200 × $10 per MTok = 4000 micro-dollars per call.
    expect(daily).toMatchObject({ calls: { descriptions: 2 }, errors: { descriptions: 1 }, tokens: { in: 2000, out: 400 }, costMicroUsd: 8000 });
    expect(daily?.byModel["claude-sonnet-5-5"]).toEqual({ calls: 2, costMicroUsd: 8000 });
  });
});
