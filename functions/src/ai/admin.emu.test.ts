import { appErrorCodeOf } from "../lib/errors";
import { admin, resetEmulators } from "../testing/emulator";
import { adminAiUsage, adminGetRestaurantAi, setAiOverrides } from "./admin";
import { firestoreUsageRecorder } from "./usage";

jest.mock("firebase-functions/logger");

const { db } = admin();
const ADMIN = { uid: "a1", token: { email_verified: true, role: "platformAdmin", firebase: { sign_in_second_factor: "totp" } } };
const NO_MFA = { uid: "a1", token: { email_verified: true, role: "platformAdmin", firebase: {} } };
const OWNER = { uid: "u1", token: { email_verified: true, role: "owner", restaurantId: "r1" } };
const NOW = new Date("2026-11-29T06:00:00Z");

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
  await Promise.all([
    db.doc("restaurants/r1").set({ name: "Spice Garden", planId: "free", status: "active", timezone: "Asia/Kolkata" }),
    db.doc("restaurants/r2").set({ name: "Al Bait", planId: "pro", status: "active", timezone: "Asia/Dubai" }),
  ]);
});

describe("setAiOverrides", () => {
  it("turns a feature on for one restaurant, with an audited reason; null clears it", async () => {
    await setAiOverrides(db, ADMIN, { restaurantId: "r1", overrides: { chat: true, dailyChat: 50 }, reason: "Pilot for the chat" });
    expect((await db.doc("restaurants/r1").get()).get("aiOverrides")).toEqual({ chat: true, dailyChat: 50 });
    const res = await adminGetRestaurantAi(db, ADMIN, { restaurantId: "r1" });
    expect((res.features as Record<string, unknown>).chat).toEqual({ planEnabled: false, planDailyLimit: 500, overrideEnabled: true, overrideDailyLimit: 50, enabled: true, dailyLimit: 50 });

    await setAiOverrides(db, ADMIN, { restaurantId: "r1", overrides: { chat: null, dailyChat: null }, reason: "Pilot over" });
    expect((await db.doc("restaurants/r1").get()).get("aiOverrides")).toBeUndefined();

    const audit = await db.collection("auditLogs").where("action", "==", "ai.overrides").get();
    const entries = audit.docs.map((d) => d.data()).sort((a, b) => String(a.reason).localeCompare(String(b.reason)));
    expect(entries.map((e) => [e.reason, e.details.after])).toEqual([
      ["Pilot for the chat", { chat: true, dailyChat: 50 }],
      ["Pilot over", {}],
    ]);
  });

  it("needs a TOTP admin, a reason and valid values", async () => {
    expect(await codeOf(setAiOverrides(db, OWNER, { restaurantId: "r1", overrides: { chat: true }, reason: "x y z" }))).toBe("permission-denied");
    expect(await codeOf(setAiOverrides(db, NO_MFA, { restaurantId: "r1", overrides: { chat: true }, reason: "x y z" }))).toBe("mfa-required");
    expect(await codeOf(setAiOverrides(db, ADMIN, { restaurantId: "r1", overrides: { chat: true } }))).toBe("invalid-input");
    expect(await codeOf(setAiOverrides(db, ADMIN, { restaurantId: "r1", overrides: { dailyChat: -1 }, reason: "x y z" }))).toBe("invalid-input");
    expect(await codeOf(setAiOverrides(db, ADMIN, { restaurantId: "r1", overrides: { other: true }, reason: "x y z" }))).toBe("invalid-input");
    expect(await codeOf(setAiOverrides(db, ADMIN, { restaurantId: "nope", overrides: { chat: true }, reason: "x y z" }))).toBe("not-found");
  });
});

describe("usage", () => {
  it("sums cost and calls by day, feature, model and restaurant", async () => {
    const record = firestoreUsageRecorder(db, () => NOW);
    const base = { model: "claude-sonnet-5-5", promptVersion: "v", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, latencyMs: 1, ok: true };
    await record({ ...base, feature: "descriptions", restaurantId: "r2", timeZone: "Asia/Dubai" });
    await record({ ...base, feature: "descriptions", restaurantId: "r2", timeZone: "Asia/Dubai", ok: false, errorCode: "output-schema" });
    await record({ ...base, feature: "chat", restaurantId: "r1", timeZone: "Asia/Kolkata", model: "claude-haiku-5-5" });

    const u = await adminAiUsage(db, ADMIN, { days: 7 }, { clock: () => NOW });
    expect(u.totals).toMatchObject({ calls: 3, errors: 1, costMicroUsd: 4000 + 4000 + 200 });
    expect(u.byFeature).toMatchObject({ descriptions: { calls: 2, errors: 1 }, chat: { calls: 1, errors: 0 } });
    expect(u.byModel).toMatchObject({ "claude-sonnet-5-5": { calls: 2, costMicroUsd: 8000 }, "claude-haiku-5-5": { calls: 1, costMicroUsd: 200 } });
    expect((u.topRestaurants as { restaurantId: string; name: string }[]).map((r) => [r.restaurantId, r.name])).toEqual([["r2", "Al Bait"], ["r1", "Spice Garden"]]);
    expect(u.byDay).toEqual([{ day: "2026-11-29", costMicroUsd: 8200, calls: 3, errors: 1 }]);

    const one = await adminGetRestaurantAi(db, ADMIN, { restaurantId: "r2" });
    expect((one.usage as { day: string; costMicroUsd: number }[])[0]).toMatchObject({ day: "2026-11-29", costMicroUsd: 8000 });
    expect(await codeOf(adminAiUsage(db, OWNER, {}))).toBe("permission-denied");
    expect(await codeOf(adminAiUsage(db, ADMIN, { days: 365 }))).toBe("invalid-input");
  });
});
