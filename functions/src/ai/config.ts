/**
 * Configuration of the AI features (M14). Nothing here is a secret: the API
 * key is the Secret Manager secret `ANTHROPIC_API_KEY` (see claudeClient.ts).
 *
 * Models come from the environment (`functions/.env.<projectId>`), so a model
 * change is a config change, not a code change at every call site.
 */

/** The three sellable AI features. */
/**
 * Whether the AI endpoints require App Check: `ENFORCE_APP_CHECK=true`
 * (prod, all callables) or `AI_ENFORCE_APP_CHECK=true` (the AI functions
 * alone, for example in dev once debug tokens exist).
 */
export function aiEnforceAppCheck(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ENFORCE_APP_CHECK === "true" || env.AI_ENFORCE_APP_CHECK === "true";
}

export type AiFeature = "descriptions" | "menuImport" | "chat" | "images";

export const AI_FEATURES: readonly AiFeature[] = ["descriptions", "menuImport", "chat", "images"];

/**
 * Which model class a call needs. `quality` writes and reads images
 * (descriptions, menu import); `fast` answers high-volume customer chat.
 */
export type ModelTier = "quality" | "fast";

export const DEFAULT_MODELS: Readonly<Record<ModelTier, string>> = {
  quality: "claude-sonnet-5-5",
  fast: "claude-haiku-5-5",
};

const MODEL_ID = /^[a-z0-9][a-z0-9.-]{2,63}$/;

/**
 * The model for a tier: `AI_MODEL_QUALITY` / `AI_MODEL_FAST`, else the
 * default. An env value that is not a plausible model id is ignored.
 *
 * @param tier The model class.
 * @param env Environment (tests pass their own).
 * @return The model id.
 */
export function modelFor(tier: ModelTier, env: NodeJS.ProcessEnv = process.env): string {
  const value = tier === "quality" ? env.AI_MODEL_QUALITY : env.AI_MODEL_FAST;
  return value && MODEL_ID.test(value) ? value : DEFAULT_MODELS[tier];
}

/**
 * Whether quality-tier calls ask the API to retry a declined request on a
 * fallback model (server-side refusal fallback, routed by refusal category).
 * On by default; set `AI_REFUSAL_FALLBACK=false` to turn it off.
 */
export function refusalFallbackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AI_REFUSAL_FALLBACK !== "false";
}

/** Retries for 429, 5xx (including 529 overloaded) and connection errors. */
export const RETRY = {
  maxAttempts: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 8_000,
  /** A `retry-after` above this is not waited for: the call fails as busy. */
  maxRetryAfterMs: 15_000,
} as const;

/** Per-attempt request timeouts. */
export const TIMEOUT_MS = {
  /** Descriptions: short text output. */
  text: 45_000,
  /** Customer chat: the customer is waiting on a phone. */
  chat: 20_000,
  /** Menu photo extraction: one page per call. */
  vision: 120_000,
  /** Organising an import (M15): one call over every dish. */
  organize: 120_000,
  /** One illustration (M15). */
  illustration: 120_000,
} as const;

/**
 * `max_tokens` per call type. These include thinking tokens (the current
 * models think adaptively), so they leave room above the visible JSON.
 */
export const MAX_TOKENS = {
  descriptions: 2_000,
  chat: 1_200,
  menuPage: 16_000,
  /** Organising a whole import (M15): up to 500 dish refs and their tags. */
  menuOrganize: 24_000,
  /** One SVG illustration (M15), thinking included. */
  illustration: 12_000,
} as const;

/**
 * Estimated prices in USD per million tokens, for the usage view only (the
 * Anthropic invoice is the source of truth). Cache writes are the 5-minute
 * rate (1.25 × input), cache reads 0.1 × input. Batch calls cost half.
 * Unknown models are priced as the quality model, so a new model never shows
 * as free.
 */
export const PRICES_PER_MTOK: Readonly<Record<string, { input: number; output: number; cacheWrite: number; cacheRead: number }>> = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
};

export const BATCH_PRICE_FACTOR = 0.5;

/**
 * Default daily quotas per restaurant (agreed 2026-11-28). Plans
 * (`limits.aiDaily*`) and admin overrides change them.
 */
export const DEFAULT_DAILY_QUOTAS: Readonly<Record<AiFeature, number>> = {
  descriptions: 100,
  menuImport: 5,
  chat: 500,
  /** M15: dish illustrations, per dish. */
  images: 50,
};

/** Customer chat abuse limits (Feature 2). */
export const CHAT_LIMITS = {
  perSession: 20,
  perIpPerHour: 30,
} as const;

/** Raw `aiUsage` events are kept 90 days (Firestore TTL on `expireAt`). */
export const USAGE_RETENTION_DAYS = 90;
