/**
 * Who may use an AI feature for a restaurant, and how much (M14).
 *
 * Flags and quotas come from the plan (`restaurants/{rid}.planFeatures`,
 * copied from `plans/{planId}.limits`). A platform admin can override them per
 * restaurant (`restaurants/{rid}.aiOverrides`, through an audited callable).
 * Platform admins may also run the owner features on any restaurant (support).
 */
import { getFirestore } from "firebase-admin/firestore";

import { assertAdmin, assertOwner, assertSignedIn, type CallerAuth, type DocReader } from "../lib/auth";
import { appError } from "../lib/errors";
import { DEFAULT_PLAN_FEATURES } from "../lib/plan-limits";
import type { AiFeature } from "./config";

type Data = Record<string, unknown>;

/** Field names per feature in `planFeatures` and `aiOverrides`. */
const FIELDS: Readonly<Record<AiFeature, { flag: string; quota: string; override: string; overrideQuota: string }>> = {
  descriptions: { flag: "aiDescriptions", quota: "aiDailyDescriptions", override: "descriptions", overrideQuota: "dailyDescriptions" },
  menuImport: { flag: "aiMenuImport", quota: "aiDailyImports", override: "menuImport", overrideQuota: "dailyImports" },
  chat: { flag: "aiChat", quota: "aiDailyChat", override: "chat", overrideQuota: "dailyChat" },
  images: { flag: "aiImages", quota: "aiDailyImages", override: "images", overrideQuota: "dailyImages" },
};

export interface AiAccess {
  enabled: boolean;
  /** Daily quota for the feature. 0 means none left to use. */
  dailyLimit: number;
}

function asMap(v: unknown): Data {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Data) : {};
}

function quotaOf(v: unknown): number | undefined {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;
}

/**
 * The feature's flag and quota for a restaurant document. Order: admin
 * override, then the plan copy, then the plan id's defaults (restaurants that
 * have not been synced since M14 behave as their plan says).
 *
 * @param restaurant `restaurants/{rid}` data.
 * @param feature The AI feature.
 * @return Whether it is on and the daily quota.
 */
export function aiAccessFor(restaurant: Data, feature: AiFeature): AiAccess {
  const f = FIELDS[feature];
  const planId = typeof restaurant.planId === "string" ? restaurant.planId : "free";
  const fallback = (DEFAULT_PLAN_FEATURES[planId] ?? DEFAULT_PLAN_FEATURES.free) as unknown as Data;
  const plan = asMap(restaurant.planFeatures);
  const overrides = asMap(restaurant.aiOverrides);

  const flag = [overrides[f.override], plan[f.flag], fallback[f.flag]].find((v) => typeof v === "boolean") as boolean | undefined;
  const quota = [overrides[f.overrideQuota], plan[f.quota], fallback[f.quota]].map(quotaOf).find((v) => v !== undefined);
  return { enabled: flag === true, dailyLimit: quota ?? 0 };
}

export interface AiCaller {
  uid: string;
  role: "owner" | "platformAdmin";
  restaurantId: string;
  restaurant: Data;
  access: AiAccess;
}

/**
 * Checks that the caller may use `feature` on `restaurantId`:
 *
 * - an owner passes `assertOwner` (verified email, claims, `ownerUid`, active
 *   restaurant); a platform admin passes `assertAdmin` (TOTP) and the
 *   restaurant must exist and be active;
 * - the feature must be on for the restaurant (`ai-disabled` otherwise),
 *   unless `requireEnabled` is false (reviewing results already generated
 *   needs no Claude call, so it keeps working after a downgrade).
 *
 * @param auth The callable request's `auth`.
 * @param restaurantId Restaurant to act on.
 * @param feature The AI feature.
 * @param options Firestore override (tests).
 * @return The caller, restaurant data and access.
 */
export async function assertAiCaller(
  auth: CallerAuth | undefined | null,
  restaurantId: string,
  feature: AiFeature,
  options: { db?: DocReader; requireEnabled?: boolean } = {},
): Promise<AiCaller> {
  const caller = assertSignedIn(auth);
  let uid: string;
  let role: AiCaller["role"];
  let restaurant: Data;
  if (caller.token.role === "platformAdmin") {
    uid = assertAdmin(caller).uid;
    role = "platformAdmin";
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(restaurantId)) throw appError("invalid-input", "restaurantId is invalid.");
    const db: DocReader = options.db ?? getFirestore();
    const snap = await db.doc(`restaurants/${restaurantId}`).get();
    const data = snap.exists ? snap.data() : undefined;
    if (!data) throw appError("not-found", "Restaurant not found.");
    if (data.status !== "active") throw appError("account-inactive", "Restaurant is not active.", { status: data.status });
    restaurant = data;
  } else {
    const owner = await assertOwner(caller, restaurantId, { db: options.db });
    uid = owner.uid;
    role = "owner";
    restaurant = owner.restaurant;
  }
  const access = aiAccessFor(restaurant, feature);
  if (!access.enabled && options.requireEnabled !== false) {
    throw appError("ai-disabled", "This AI feature is not included in the restaurant's plan.", { feature });
  }
  return { uid, role, restaurantId, restaurant, access };
}
