/**
 * The only place that talks to the Claude API (M14).
 *
 * - The key is the Secret Manager secret `ANTHROPIC_API_KEY`. Every function
 *   that calls Claude lists `secrets: [anthropicApiKey]`; nothing else can
 *   read it, and it never leaves the server.
 * - Models come from config (`modelFor`), never from call sites.
 * - Every call has a timeout and a `max_tokens`, and is retried with
 *   exponential backoff and full jitter on 429, 5xx (529 included) and
 *   connection errors, at most `RETRY.maxAttempts` times. Other 4xx are not
 *   retried.
 * - JSON comes from structured outputs (`output_config.format`, built from a
 *   zod schema) and is validated again with zod. A response that fails
 *   validation is retried once, then the call fails with `ai-failed`.
 *   (Forced `tool_choice` is not used: the current Sonnet rejects it.)
 * - Each API response is logged through the usage recorder: tokens, model,
 *   feature, restaurant, latency, outcome. No prompt or reply text.
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type {
  BatchCreateParams,
  BetaMessageBatch,
  BetaMessageBatchIndividualResponse,
} from "@anthropic-ai/sdk/resources/beta/messages/batches";
import type {
  BetaMessage,
  BetaMessageParam,
  BetaTextBlockParam,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { defineSecret } from "firebase-functions/params";
import * as logger from "firebase-functions/logger";
import type { z } from "zod";

import { appError } from "../lib/errors";
import { modelFor, refusalFallbackEnabled, RETRY, type AiFeature, type ModelTier } from "./config";
import { addUsage, ZERO_USAGE, type TokenUsage, type UsageRecorder } from "./usage";

/** Secret Manager secret holding the Anthropic API key. */
export const anthropicApiKey = defineSecret("ANTHROPIC_API_KEY");

/** Beta flag for server-side refusal fallback (routed by refusal category). */
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** The part of the SDK this module uses, so tests can pass a fake. */
export interface MessagesApi {
  create(params: MessageCreateParamsNonStreaming, options?: { timeout?: number; maxRetries?: number }): Promise<BetaMessage>;
}

/** The Message Batches part of the SDK (Feature 1 bulk runs over 20 dishes). */
export interface BatchesApi {
  create(params: BatchCreateParams, options?: { timeout?: number; maxRetries?: number }): Promise<BetaMessageBatch>;
  retrieve(id: string, params?: undefined, options?: { timeout?: number; maxRetries?: number }): Promise<BetaMessageBatch>;
  results(id: string, params?: undefined, options?: { timeout?: number; maxRetries?: number }): Promise<AsyncIterable<BetaMessageBatchIndividualResponse>>;
}

let sharedClient: Anthropic | undefined;

/** The SDK client, created on first use inside a function that binds the secret. */
function client(): Anthropic {
  if (!sharedClient) sharedClient = new Anthropic({ apiKey: anthropicApiKey.value(), maxRetries: 0 });
  return sharedClient;
}

function defaultApi(): MessagesApi {
  return client().beta.messages as unknown as MessagesApi;
}

/** The SDK batches API (real key); tests pass a fake instead. */
export function defaultBatchesApi(): BatchesApi {
  return client().beta.messages.batches as unknown as BatchesApi;
}

export interface StructuredRequest<S extends z.ZodType> {
  feature: AiFeature;
  restaurantId: string;
  /** For the usage roll-up's day key. */
  timeZone?: string;
  tier: ModelTier;
  promptVersion: string;
  /** Stable instructions. Blocks marked with `cache_control` are cached. */
  system: BetaTextBlockParam[];
  messages: BetaMessageParam[];
  /** The JSON the model must return; validated after the call too. */
  schema: S;
  maxTokens: number;
  timeoutMs: number;
  /** Thinking depth; low for short structured tasks. */
  effort?: "low" | "medium" | "high";
}

export interface StructuredResult<T> {
  data: T;
  /** The model that answered (may be a fallback model). */
  model: string;
  usage: TokenUsage;
  latencyMs: number;
  /** API requests made, retries included. */
  requests: number;
}

export interface ClaudeDeps {
  api?: MessagesApi;
  recordUsage?: UsageRecorder;
  sleep?: (ms: number) => Promise<void>;
  /** Random number in [0, 1), for jitter. */
  random?: () => number;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** HTTP status of an SDK error, if it has one. */
function statusOf(error: unknown): number | undefined {
  return error instanceof Anthropic.APIError && typeof error.status === "number" ? error.status : undefined;
}

/**
 * Whether a failed request may be retried: 429, any 5xx (529 overloaded
 * included), and connection errors or timeouts. Never other 4xx.
 */
export function isRetryable(error: unknown): boolean {
  if (error instanceof Anthropic.APIConnectionError) return true; // timeouts are a subclass
  const status = statusOf(error);
  return status === 429 || (status !== undefined && status >= 500);
}

/** `retry-after` (seconds) from an SDK error, in milliseconds. */
function retryAfterMs(error: unknown): number | undefined {
  if (!(error instanceof Anthropic.APIError)) return undefined;
  const value = error.headers?.get?.("retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

/**
 * Delay before retry number `attempt` (1-based): full jitter over an
 * exponentially growing cap, or the server's `retry-after` when it is longer.
 */
export function backoffMs(attempt: number, random: () => number, retryAfter?: number): number {
  const cap = Math.min(RETRY.maxDelayMs, RETRY.baseDelayMs * 2 ** (attempt - 1));
  const jittered = Math.floor(random() * cap);
  return retryAfter !== undefined ? Math.max(jittered, retryAfter) : jittered;
}

/** A short failure class for logs (never the message, which can echo input). */
export function failureClass(error: unknown): string {
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (error instanceof Anthropic.APIConnectionError) return "connection";
  const status = statusOf(error);
  if (status === 429) return "rate-limited";
  if (status === 529) return "overloaded";
  if (status !== undefined) return `http-${status}`;
  return "unknown";
}

function usageOf(message: BetaMessage): TokenUsage {
  const u = message.usage;
  return {
    inputTokens: u?.input_tokens ?? 0,
    outputTokens: u?.output_tokens ?? 0,
    cacheReadTokens: u?.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u?.cache_creation_input_tokens ?? 0,
  };
}

/** The response's text, or undefined when it has none. */
function textOf(message: BetaMessage): string | undefined {
  const parts: string[] = [];
  for (const block of message.content) {
    if (block.type === "text") parts.push(block.text);
  }
  return parts.length > 0 ? parts.join("") : undefined;
}

/**
 * Parses and validates the structured output. JSON comes from the
 * structured-outputs constraint, but is still never trusted: zod checks every
 * field, length and enum.
 */
export function validateOutput<S extends z.ZodType>(schema: S, text: string | undefined): { ok: true; data: z.infer<S> } | { ok: false; reason: string } {
  if (text === undefined) return { ok: false, reason: "no-text" };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: "invalid-json" };
  }
  const result = schema.safeParse(json);
  if (!result.success) return { ok: false, reason: "schema" };
  return { ok: true, data: result.data };
}

/** Outcome of reading one response against a schema. */
export type OutputCheck<T> =
  | { ok: true; data: T }
  | { ok: false; reason: "refusal" | "max-tokens" | "no-text" | "invalid-json" | "schema" };

/**
 * Reads a response: a refusal, a cut-off answer or output that fails the
 * schema is not usable. Shared by direct calls and batch results.
 */
export function checkMessage<S extends z.ZodType>(schema: S, message: BetaMessage): OutputCheck<z.infer<S>> {
  if (message.stop_reason === "refusal") return { ok: false, reason: "refusal" };
  if (message.stop_reason === "max_tokens") return { ok: false, reason: "max-tokens" };
  return validateOutput(schema, textOf(message)) as OutputCheck<z.infer<S>>;
}

/** Token usage of a response. */
export function usageOfMessage(message: BetaMessage): TokenUsage {
  return usageOf(message);
}

/**
 * Runs one non-message API call (batch create or retrieve) with the same
 * retry policy as {@link callStructured}.
 *
 * @throws `ai-unavailable` when still busy after the retries, `ai-failed` for other errors.
 */
export async function withRetries<T>(feature: AiFeature, fn: () => Promise<T>, deps: Pick<ClaudeDeps, "sleep" | "random"> = {}): Promise<T> {
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      const after = retryAfterMs(error);
      const retry = isRetryable(error) && attempt < RETRY.maxAttempts && (after === undefined || after <= RETRY.maxRetryAfterMs);
      logger.warn("ai.request.failed", { feature, attempt, failure: failureClass(error), retry });
      if (!retry) {
        if (isRetryable(error)) throw appError("ai-unavailable", "The AI service is busy. Try again.", { feature });
        throw appError("ai-failed", "The AI request was rejected.", { feature, reason: failureClass(error) });
      }
      await sleep(backoffMs(attempt, random, after));
    }
  }
}

/** Builds the request body; exported for the Batches path and tests. */
export function buildParams<S extends z.ZodType>(req: StructuredRequest<S>, env: NodeJS.ProcessEnv = process.env, options: { batch?: boolean } = {}): MessageCreateParamsNonStreaming {
  const model = modelFor(req.tier, env);
  const format = zodOutputFormat(req.schema);
  const params: MessageCreateParamsNonStreaming = {
    model,
    max_tokens: req.maxTokens,
    system: req.system,
    messages: req.messages,
    output_config: {
      effort: req.effort ?? "low",
      format: { type: "json_schema", schema: format.schema },
    },
  };
  if (req.tier === "quality" && !options.batch && refusalFallbackEnabled(env)) {
    params.betas = [FALLBACK_BETA];
    params.fallbacks = "default";
  }
  return params;
}

/**
 * Calls Claude for a JSON result that matches `req.schema`.
 *
 * @param req What to ask and how.
 * @param deps API, usage recorder and clock (tests).
 * @return The validated data and usage.
 * @throws `ai-unavailable` after the retries for busy/unreachable errors,
 *   `ai-failed` for a refusal, unusable output after one retry, or any
 *   non-retryable API error.
 */
export async function callStructured<S extends z.ZodType>(req: StructuredRequest<S>, deps: ClaudeDeps = {}): Promise<StructuredResult<z.infer<S>>> {
  const api = deps.api ?? defaultApi();
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;
  const now = deps.now ?? Date.now;
  const record: UsageRecorder = deps.recordUsage ?? (async () => undefined);
  const params = buildParams(req, deps.env ?? process.env);
  const base = { feature: req.feature, restaurantId: req.restaurantId, promptVersion: req.promptVersion, timeZone: req.timeZone };

  const started = now();
  let usage = ZERO_USAGE;
  let requests = 0;

  // One retry on unusable output; inside each, up to maxAttempts on transient errors.
  for (let outputTry = 1; outputTry <= 2; outputTry++) {
    let message: BetaMessage | undefined;
    for (let attempt = 1; attempt <= RETRY.maxAttempts; attempt++) {
      const t0 = now();
      requests++;
      try {
        message = await api.create(params, { timeout: req.timeoutMs, maxRetries: 0 });
        break;
      } catch (error) {
        const cls = failureClass(error);
        await record({ ...base, ...ZERO_USAGE, model: params.model, latencyMs: now() - t0, ok: false, errorCode: cls });
        const after = retryAfterMs(error);
        const retry = isRetryable(error) && attempt < RETRY.maxAttempts && (after === undefined || after <= RETRY.maxRetryAfterMs);
        logger.warn("ai.request.failed", { feature: req.feature, restaurantId: req.restaurantId, attempt, failure: cls, retry });
        if (!retry) {
          if (isRetryable(error)) {
            throw appError("ai-unavailable", "The AI service is busy. Try again.", { feature: req.feature });
          }
          logger.error("ai.request.rejected", { feature: req.feature, restaurantId: req.restaurantId, failure: cls });
          throw appError("ai-failed", "The AI request was rejected.", { feature: req.feature, reason: cls });
        }
        await sleep(backoffMs(attempt, random, after));
      }
    }
    if (!message) throw appError("ai-unavailable", "The AI service is busy. Try again.", { feature: req.feature });

    const u = usageOf(message);
    usage = addUsage(usage, u);
    const latencyMs = now() - started;

    const result = checkMessage(req.schema, message);
    if (!result.ok && result.reason === "refusal") {
      await record({ ...base, ...u, model: message.model, latencyMs, ok: false, errorCode: "refusal" });
      throw appError("ai-failed", "The AI declined this request.", { feature: req.feature, reason: "refusal" });
    }
    if (result.ok) {
      await record({ ...base, ...u, model: message.model, latencyMs, ok: true });
      return { data: result.data, model: message.model, usage, latencyMs, requests };
    }
    await record({ ...base, ...u, model: message.model, latencyMs, ok: false, errorCode: `output-${result.reason}` });
    logger.warn("ai.output.invalid", { feature: req.feature, restaurantId: req.restaurantId, reason: result.reason, outputTry });
  }
  throw appError("ai-failed", "The AI returned an unusable result.", { feature: req.feature, reason: "invalid-output" });
}

/** Resets the cached SDK client (tests). */
export function resetClaudeClientForTests(): void {
  sharedClient = undefined;
}
