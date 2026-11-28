import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";

import { dayKeyIn } from "../analytics/collect";
import { BATCH_PRICE_FACTOR, DEFAULT_MODELS, PRICES_PER_MTOK, USAGE_RETENTION_DAYS, type AiFeature } from "./config";

/** Token counts of one API response (or a sum of several). */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export const ZERO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

/**
 * One AI call, as logged. Holds no prompt, reply or customer text, and no
 * customer identifier (FR-075 spirit: no personal data in logs).
 */
export interface UsageEvent extends TokenUsage {
  feature: AiFeature;
  restaurantId: string;
  model: string;
  promptVersion: string;
  latencyMs: number;
  ok: boolean;
  /** App error code or API failure class when `ok` is false. */
  errorCode?: string;
  /** Billed at the Message Batches rate. */
  batch?: boolean;
  /** Restaurant's IANA zone for the daily roll-up; UTC when unknown. */
  timeZone?: string;
}

/** Writes a usage event; tests pass a fake. */
export type UsageRecorder = (event: UsageEvent) => Promise<void>;

/** Adds two usage records. */
export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  };
}

/**
 * Estimated cost in micro-dollars (integer, BR-019: no floating-point money
 * stored). Unknown models are priced as the default quality model.
 *
 * @param model Model id that served the call.
 * @param usage Tokens.
 * @param batch Whether the Batches discount applies.
 * @return Cost in millionths of a US dollar.
 */
export function estimateCostMicroUsd(model: string, usage: TokenUsage, batch = false): number {
  const p = PRICES_PER_MTOK[model] ?? PRICES_PER_MTOK[DEFAULT_MODELS.quality];
  // Price per million tokens × tokens / 1e6 dollars = price × tokens micro-dollars.
  const micro =
    p.input * usage.inputTokens +
    p.output * usage.outputTokens +
    p.cacheWrite * usage.cacheWriteTokens +
    p.cacheRead * usage.cacheReadTokens;
  return Math.round(micro * (batch ? BATCH_PRICE_FACTOR : 1));
}

/** A model id as a Firestore map key. */
function modelKey(model: string): string {
  return model.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "unknown";
}

/**
 * Builds the usage recorder that writes `aiUsage/{auto}` (TTL 90 days) and
 * increments `restaurants/{rid}/aiUsageDaily/{day}`. It never throws: losing a
 * usage row must not fail a customer's request, so errors are only logged.
 *
 * @param db Firestore.
 * @param now Clock (tests).
 * @return The recorder.
 */
export function firestoreUsageRecorder(db: Firestore, now: () => Date = () => new Date()): UsageRecorder {
  return async (e) => {
    const at = now();
    const cost = estimateCostMicroUsd(e.model, e, e.batch);
    logger.info("ai.call", {
      feature: e.feature,
      restaurantId: e.restaurantId,
      model: e.model,
      promptVersion: e.promptVersion,
      latencyMs: e.latencyMs,
      inputTokens: e.inputTokens,
      outputTokens: e.outputTokens,
      cacheReadTokens: e.cacheReadTokens,
      cacheWriteTokens: e.cacheWriteTokens,
      ok: e.ok,
      errorCode: e.errorCode ?? null,
      batch: e.batch === true,
      costMicroUsd: cost,
    });
    try {
      const day = dayKeyIn(at, e.timeZone ?? "UTC");
      const batch = db.batch();
      batch.create(db.collection("aiUsage").doc(), {
        feature: e.feature,
        restaurantId: e.restaurantId,
        model: e.model,
        promptVersion: e.promptVersion,
        inputTokens: e.inputTokens,
        outputTokens: e.outputTokens,
        cacheReadTokens: e.cacheReadTokens,
        cacheWriteTokens: e.cacheWriteTokens,
        latencyMs: e.latencyMs,
        ok: e.ok,
        errorCode: e.errorCode ?? null,
        batch: e.batch === true,
        costMicroUsd: cost,
        day,
        at: Timestamp.fromDate(at),
        expireAt: Timestamp.fromMillis(at.getTime() + USAGE_RETENTION_DAYS * 86_400_000),
      });
      const inc = FieldValue.increment;
      batch.set(
        db.doc(`restaurants/${e.restaurantId}/aiUsageDaily/${day}`),
        {
          day,
          calls: { [e.feature]: inc(1) },
          errors: e.ok ? {} : { [e.feature]: inc(1) },
          tokens: {
            in: inc(e.inputTokens),
            out: inc(e.outputTokens),
            cacheRead: inc(e.cacheReadTokens),
            cacheWrite: inc(e.cacheWriteTokens),
          },
          costMicroUsd: inc(cost),
          byModel: { [modelKey(e.model)]: { calls: inc(1), costMicroUsd: inc(cost) } },
          updatedAt: Timestamp.fromDate(at),
        },
        { merge: true },
      );
      await batch.commit();
    } catch (error) {
      logger.error("ai.usage.writeFailed", {
        feature: e.feature,
        restaurantId: e.restaurantId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
}
