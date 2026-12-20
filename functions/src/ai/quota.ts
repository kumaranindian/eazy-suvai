/**
 * Daily AI quotas per restaurant (M14).
 *
 * The count lives in `restaurants/{rid}/aiUsageDaily/{day}.counts.{feature}`,
 * next to the usage roll-up. The day is the restaurant's local day, as in
 * analytics. A call reserves its units in a transaction before it reaches
 * Claude, so two concurrent calls can never both pass the last unit. A call
 * that then fails releases its units: owners are not charged for our errors.
 */
import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";

import { dayKeyIn } from "../analytics/collect";
import { appError } from "../lib/errors";
import type { AiFeature } from "./config";

export interface QuotaRequest {
  restaurantId: string;
  feature: AiFeature;
  /** Units allowed per day. */
  limit: number;
  /** Units this call uses (a bulk run reserves one per dish). */
  units?: number;
  timeZone?: string;
  now?: Date;
}

export interface QuotaReservation {
  day: string;
  units: number;
  /** Units used today including this reservation. */
  used: number;
  limit: number;
  /**
   * Gives units back (best effort, never throws): all that are still held,
   * or `units` of them (a bulk run releases the dishes that failed).
   */
  release(units?: number): Promise<void>;
}

/** The quota day key for a restaurant. */
export function quotaDay(now: Date, timeZone: string | undefined): string {
  return dayKeyIn(now, timeZone ?? "UTC");
}

/**
 * Units of today's quota still free (0 when none). A read, not a
 * reservation: use it to size a bulk run, then reserve.
 *
 * @param db Firestore.
 * @param req Restaurant, feature, limit, time zone and clock.
 * @return Free units and units used so far today.
 */
export async function quotaLeft(db: Firestore, req: Omit<QuotaRequest, "units">): Promise<{ left: number; used: number }> {
  const day = quotaDay(req.now ?? new Date(), req.timeZone);
  const snap = await db.doc(`restaurants/${req.restaurantId}/aiUsageDaily/${day}`).get();
  const counts = (snap.get("counts") ?? {}) as Record<string, unknown>;
  const used = typeof counts[req.feature] === "number" ? (counts[req.feature] as number) : 0;
  return { left: Math.max(0, req.limit - used), used };
}

/**
 * Reserves `units` of today's quota.
 *
 * @param db Firestore.
 * @param req Restaurant, feature, limit and units.
 * @return The reservation.
 * @throws `ai-quota-reached` with `{feature, limit, used}` when it would go over.
 */
export async function reserveQuota(db: Firestore, req: QuotaRequest): Promise<QuotaReservation> {
  const units = req.units ?? 1;
  if (!Number.isInteger(units) || units < 1) throw appError("invalid-input", "Quota units must be a positive integer.");
  const now = req.now ?? new Date();
  const day = quotaDay(now, req.timeZone);
  const ref = db.doc(`restaurants/${req.restaurantId}/aiUsageDaily/${day}`);

  const used = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const counts = (snap.get("counts") ?? {}) as Record<string, unknown>;
    const current = typeof counts[req.feature] === "number" ? (counts[req.feature] as number) : 0;
    if (current + units > req.limit) {
      throw appError("ai-quota-reached", "Today's AI limit is reached.", { feature: req.feature, limit: req.limit, used: current });
    }
    tx.set(ref, { day, counts: { [req.feature]: current + units }, updatedAt: Timestamp.fromDate(now) }, { merge: true });
    return current + units;
  });

  let held = units;
  return {
    day,
    units,
    used,
    limit: req.limit,
    async release(count?: number) {
      const give = Math.min(held, count === undefined ? held : Math.max(0, Math.floor(count)));
      if (give <= 0) return;
      held -= give;
      try {
        await ref.set({ counts: { [req.feature]: FieldValue.increment(-give) } }, { merge: true });
      } catch (error) {
        logger.error("ai.quota.releaseFailed", {
          feature: req.feature,
          restaurantId: req.restaurantId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}
