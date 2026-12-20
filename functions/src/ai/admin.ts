/**
 * Admin side of the AI features (M14): per-restaurant overrides and usage.
 *
 * - `setAiOverrides`: turn a feature on or off and change a daily quota
 *   for one restaurant, over its plan. TOTP admins only, a reason is
 *   required, and the before/after go to the audit log in the same
 *   transaction (BR-014).
 * - `adminGetRestaurantAi`: what applies to one restaurant (plan, override,
 *   effective) and its last 30 days of usage.
 * - `adminAiUsage`: platform totals, by day, feature and model, and the
 *   restaurants that cost the most, over 1 to 90 days.
 *
 * Usage and cost come from `aiUsageDaily` (token counts and estimated cost
 * at list prices; the Anthropic invoice is the real number).
 */
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { z } from "zod";

import { dayKeyIn } from "../analytics/collect";
import { assertAdmin, type CallerAuth } from "../lib/auth";
import { writeAudit } from "../lib/audit";
import { appError } from "../lib/errors";
import { DEFAULT_PLAN_FEATURES } from "../lib/plan-limits";
import { parseInput } from "../lib/validation";
import { aiAccessFor } from "./access";
import { AI_FEATURES, type AiFeature } from "./config";

type Data = Record<string, unknown>;

const docId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const flag = z.boolean().nullable();
const quota = (max: number) => z.number().int().min(0).max(max).nullable();

/** Override keys; null clears one (the plan applies again). */
export const aiOverridesSchema = z
  .object({
    descriptions: flag.optional(),
    menuImport: flag.optional(),
    chat: flag.optional(),
    images: flag.optional(),
    dailyDescriptions: quota(100_000).optional(),
    dailyImports: quota(1_000).optional(),
    dailyChat: quota(1_000_000).optional(),
    dailyImages: quota(10_000).optional(),
  })
  .strict();

export const setAiOverridesSchema = z
  .object({
    restaurantId: docId,
    overrides: aiOverridesSchema,
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

const PLAN_KEYS: Readonly<Record<AiFeature, { flag: string; quota: string; override: string; overrideQuota: string }>> = {
  descriptions: { flag: "aiDescriptions", quota: "aiDailyDescriptions", override: "descriptions", overrideQuota: "dailyDescriptions" },
  menuImport: { flag: "aiMenuImport", quota: "aiDailyImports", override: "menuImport", overrideQuota: "dailyImports" },
  chat: { flag: "aiChat", quota: "aiDailyChat", override: "chat", overrideQuota: "dailyChat" },
  images: { flag: "aiImages", quota: "aiDailyImages", override: "images", overrideQuota: "dailyImages" },
};

function asMap(v: unknown): Data {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Data) : {};
}

/**
 * Callable `setAiOverrides` (admin): replaces the given override keys.
 *
 * @return The overrides now stored.
 */
export async function setAiOverrides(db: Firestore, auth: CallerAuth | undefined | null, data: unknown): Promise<{ overrides: Data }> {
  const { uid } = assertAdmin(auth);
  const input = parseInput(setAiOverridesSchema, data);
  const ref = db.doc(`restaurants/${input.restaurantId}`);
  const overrides = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw appError("not-found", "Restaurant not found.");
    const before = asMap(snap.get("aiOverrides"));
    const next: Data = { ...before };
    for (const [k, v] of Object.entries(input.overrides)) {
      if (v === null) delete next[k];
      else if (v !== undefined) next[k] = v;
    }
    tx.update(ref, { aiOverrides: Object.keys(next).length > 0 ? next : FieldValue.delete() });
    await writeAudit(
      {
        actorUid: uid,
        actorRole: "platformAdmin",
        action: "ai.overrides",
        restaurantId: input.restaurantId,
        target: `restaurants/${input.restaurantId}`,
        reason: input.reason,
        details: { before, after: next },
      },
      { db: db as never, transaction: tx },
    );
    return next;
  });
  return { overrides };
}

interface DayRow {
  day: string;
  calls: Data;
  errors: Data;
  counts: Data;
  costMicroUsd: number;
  tokens: Data;
  byModel: Data;
}

function dayRow(id: string, d: Data): DayRow {
  return {
    day: typeof d.day === "string" ? d.day : id,
    calls: asMap(d.calls),
    errors: asMap(d.errors),
    counts: asMap(d.counts),
    costMicroUsd: typeof d.costMicroUsd === "number" ? d.costMicroUsd : 0,
    tokens: asMap(d.tokens),
    byModel: asMap(d.byModel),
  };
}

/**
 * Callable `adminGetRestaurantAi` (admin): per feature, the plan's value,
 * the override and what applies, plus 30 days of usage, newest first.
 */
export async function adminGetRestaurantAi(db: Firestore, auth: CallerAuth | undefined | null, data: unknown): Promise<Data> {
  assertAdmin(auth);
  const input = parseInput(z.object({ restaurantId: docId }).strict(), data);
  const ref = db.doc(`restaurants/${input.restaurantId}`);
  const snap = await ref.get();
  if (!snap.exists) throw appError("not-found", "Restaurant not found.");
  const r = snap.data() as Data;
  const planId = typeof r.planId === "string" ? r.planId : "free";
  const plan = { ...(DEFAULT_PLAN_FEATURES[planId] ?? DEFAULT_PLAN_FEATURES.free), ...asMap(r.planFeatures) } as Data;
  const overrides = asMap(r.aiOverrides);
  const features: Data = {};
  for (const f of AI_FEATURES) {
    const k = PLAN_KEYS[f];
    const access = aiAccessFor(r, f);
    features[f] = {
      planEnabled: plan[k.flag] === true,
      planDailyLimit: typeof plan[k.quota] === "number" ? plan[k.quota] : 0,
      overrideEnabled: typeof overrides[k.override] === "boolean" ? overrides[k.override] : null,
      overrideDailyLimit: typeof overrides[k.overrideQuota] === "number" ? overrides[k.overrideQuota] : null,
      enabled: access.enabled,
      dailyLimit: access.dailyLimit,
    };
  }
  const usage = await ref.collection("aiUsageDaily").orderBy("day", "desc").limit(30).get();
  return { restaurantId: input.restaurantId, planId, features, overrides, usage: usage.docs.map((d) => dayRow(d.id, d.data())) };
}

/** Most daily documents read by one `adminAiUsage` call. */
export const MAX_USAGE_DOCS = 20_000;

/**
 * Callable `adminAiUsage` (admin): platform AI usage over the last `days`
 * days (restaurant-local day keys, so the window is approximate at its
 * edges).
 */
export async function adminAiUsage(db: Firestore, auth: CallerAuth | undefined | null, data: unknown, deps: { clock?: () => Date } = {}): Promise<Data> {
  assertAdmin(auth);
  const input = parseInput(z.object({ days: z.number().int().min(1).max(90).default(30) }).strict(), data ?? {});
  const now = deps.clock?.() ?? new Date();
  const from = dayKeyIn(new Date(now.getTime() - (input.days - 1) * 86_400_000), "UTC");
  const snap = await db.collectionGroup("aiUsageDaily").where("day", ">=", from).limit(MAX_USAGE_DOCS).get();

  const byDay = new Map<string, { costMicroUsd: number; calls: number; errors: number }>();
  const byRestaurant = new Map<string, { costMicroUsd: number; calls: number }>();
  const byFeature: Record<string, { calls: number; errors: number }> = {};
  const byModel: Record<string, { calls: number; costMicroUsd: number }> = {};
  const tokens = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
  let costMicroUsd = 0;
  let calls = 0;
  let errors = 0;
  const num = (v: unknown) => (typeof v === "number" ? v : 0);

  for (const d of snap.docs) {
    const rid = d.ref.parent.parent?.id ?? "";
    const row = dayRow(d.id, d.data());
    const c = Object.values(row.calls).reduce<number>((n, v) => n + num(v), 0);
    const e = Object.values(row.errors).reduce<number>((n, v) => n + num(v), 0);
    costMicroUsd += row.costMicroUsd;
    calls += c;
    errors += e;
    for (const k of Object.keys(tokens) as (keyof typeof tokens)[]) tokens[k] += num(row.tokens[k]);
    const day = byDay.get(row.day) ?? { costMicroUsd: 0, calls: 0, errors: 0 };
    byDay.set(row.day, { costMicroUsd: day.costMicroUsd + row.costMicroUsd, calls: day.calls + c, errors: day.errors + e });
    const rest = byRestaurant.get(rid) ?? { costMicroUsd: 0, calls: 0 };
    byRestaurant.set(rid, { costMicroUsd: rest.costMicroUsd + row.costMicroUsd, calls: rest.calls + c });
    for (const f of AI_FEATURES) {
      const cur = byFeature[f] ?? { calls: 0, errors: 0 };
      byFeature[f] = { calls: cur.calls + num(row.calls[f]), errors: cur.errors + num(row.errors[f]) };
    }
    for (const [m, v] of Object.entries(row.byModel)) {
      const cur = byModel[m] ?? { calls: 0, costMicroUsd: 0 };
      const mv = asMap(v);
      byModel[m] = { calls: cur.calls + num(mv.calls), costMicroUsd: cur.costMicroUsd + num(mv.costMicroUsd) };
    }
  }

  const top = [...byRestaurant.entries()].sort((a, b) => b[1].costMicroUsd - a[1].costMicroUsd).slice(0, 20);
  const names = top.length > 0 ? await db.getAll(...top.map(([rid]) => db.doc(`restaurants/${rid}`))) : [];
  return {
    days: input.days,
    from,
    truncated: snap.size >= MAX_USAGE_DOCS,
    totals: { costMicroUsd, calls, errors, tokens },
    byFeature,
    byModel,
    byDay: [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([day, v]) => ({ day, ...v })),
    topRestaurants: top.map(([restaurantId, v], i) => ({
      restaurantId,
      name: typeof names[i]?.get("name") === "string" ? names[i].get("name") : "",
      planId: typeof names[i]?.get("planId") === "string" ? names[i].get("planId") : "free",
      ...v,
    })),
  };
}
