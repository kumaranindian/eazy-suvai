import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { HttpsError } from "firebase-functions/v2/https";
import { z } from "zod";

import type { CallerAuth, DocReader } from "../lib/auth";
import { appErrorCodeOf } from "../lib/errors";
import { DEFAULT_PLAN_FEATURES, planFeaturesFrom, restaurantPlanFeatures } from "../lib/plan-limits";
import { aiAccessFor, assertAiCaller } from "./access";
import { backoffMs, buildParams, callStructured, failureClass, isRetryable, validateOutput, type MessagesApi, type StructuredRequest } from "./claudeClient";
import { DEFAULT_MODELS, modelFor, RETRY } from "./config";
import { estimateCostMicroUsd, type UsageEvent } from "./usage";

jest.mock("firebase-functions/logger");

// ---- helpers -----------------------------------------------------------------

const Schema = z.object({ en: z.string().min(1).max(160) }).strict();

function request(overrides: Partial<StructuredRequest<typeof Schema>> = {}): StructuredRequest<typeof Schema> {
  return {
    feature: "descriptions",
    restaurantId: "rest_1",
    tier: "quality",
    promptVersion: "test-1",
    system: [{ type: "text", text: "Write a dish description." }],
    messages: [{ role: "user", content: "Idli" }],
    schema: Schema,
    maxTokens: 500,
    timeoutMs: 1000,
    ...overrides,
  };
}

function message(text: string | null, opts: { stop?: BetaMessage["stop_reason"]; model?: string } = {}): BetaMessage {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: opts.model ?? "claude-sonnet-5-5",
    content: text === null ? [] : [{ type: "text", text, citations: null }],
    stop_reason: opts.stop ?? "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5, cache_creation_input_tokens: 0 },
  } as unknown as BetaMessage;
}

type Step = BetaMessage | Error;

function fakeApi(steps: Step[]): MessagesApi & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    async create(params) {
      calls.push(params);
      const next = steps.shift();
      if (!next) throw new Error("no more steps");
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

const rateLimited = (retryAfter?: string) =>
  new Anthropic.RateLimitError(429, { type: "error" }, "rate limited", new Headers(retryAfter ? { "retry-after": retryAfter } : {}));
const overloaded = () => new Anthropic.InternalServerError(529, { type: "error" }, "overloaded", new Headers());
const badRequest = () => new Anthropic.BadRequestError(400, { type: "error" }, "bad", new Headers());

function deps(api: MessagesApi) {
  const usage: UsageEvent[] = [];
  const sleeps: number[] = [];
  return {
    usage,
    sleeps,
    deps: {
      api,
      recordUsage: async (e: UsageEvent) => {
        usage.push(e);
      },
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
      now: () => 1000,
      env: {},
    },
  };
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(HttpsError);
    return appErrorCodeOf(e);
  }
  throw new Error("expected rejection");
}

// ---- config --------------------------------------------------------------------

describe("modelFor", () => {
  it("uses the defaults", () => {
    expect(modelFor("quality", {})).toBe("claude-sonnet-5-5");
    expect(modelFor("fast", {})).toBe("claude-haiku-5-5");
  });
  it("reads the environment", () => {
    expect(modelFor("quality", { AI_MODEL_QUALITY: "claude-opus-5-5" })).toBe("claude-opus-5-5");
    expect(modelFor("fast", { AI_MODEL_FAST: "claude-haiku-4-5" })).toBe("claude-haiku-4-5");
  });
  it("ignores an implausible value", () => {
    expect(modelFor("quality", { AI_MODEL_QUALITY: "Robert'); DROP" })).toBe(DEFAULT_MODELS.quality);
  });
});

// ---- retries ----------------------------------------------------------------------

describe("retry policy", () => {
  it("retries 429, 5xx, 529 and connection errors, never other 4xx", () => {
    expect(isRetryable(rateLimited())).toBe(true);
    expect(isRetryable(overloaded())).toBe(true);
    expect(isRetryable(new Anthropic.InternalServerError(500, {}, "x", new Headers()))).toBe(true);
    expect(isRetryable(new Anthropic.APIConnectionTimeoutError())).toBe(true);
    expect(isRetryable(badRequest())).toBe(false);
    expect(isRetryable(new Anthropic.AuthenticationError(401, {}, "x", new Headers()))).toBe(false);
    expect(isRetryable(new Error("plain"))).toBe(false);
  });

  it("uses full jitter under an exponential cap", () => {
    expect(backoffMs(1, () => 0.999)).toBeLessThan(RETRY.baseDelayMs);
    expect(backoffMs(2, () => 0.999)).toBeLessThan(RETRY.baseDelayMs * 2);
    expect(backoffMs(10, () => 0.999)).toBeLessThan(RETRY.maxDelayMs);
    expect(backoffMs(1, () => 0)).toBe(0);
    expect(backoffMs(1, () => 0, 3000)).toBe(3000);
  });

  it("names failures without echoing messages", () => {
    expect(failureClass(rateLimited())).toBe("rate-limited");
    expect(failureClass(overloaded())).toBe("overloaded");
    expect(failureClass(badRequest())).toBe("http-400");
    expect(failureClass(new Anthropic.APIConnectionTimeoutError())).toBe("timeout");
  });
});

// ---- request body -----------------------------------------------------------------

describe("buildParams", () => {
  it("sets the model from config, max_tokens and a JSON schema format", () => {
    const p = buildParams(request(), {});
    expect(p.model).toBe("claude-sonnet-5-5");
    expect(p.max_tokens).toBe(500);
    expect(p.output_config?.format?.type).toBe("json_schema");
    expect(p.output_config?.effort).toBe("low");
    expect(p.tool_choice).toBeUndefined();
  });
  it("asks for the refusal fallback on quality calls only", () => {
    expect(buildParams(request(), {}).fallbacks).toBe("default");
    expect(buildParams(request({ tier: "fast" }), {}).fallbacks).toBeUndefined();
    expect(buildParams(request(), { AI_REFUSAL_FALLBACK: "false" }).fallbacks).toBeUndefined();
    expect(buildParams(request(), {}, { batch: true }).fallbacks).toBeUndefined();
  });
});

describe("validateOutput", () => {
  it("accepts valid JSON that matches", () => {
    expect(validateOutput(Schema, '{"en":"Soft steamed rice cakes."}')).toEqual({ ok: true, data: { en: "Soft steamed rice cakes." } });
  });
  it("rejects free text, extra fields and over-long values", () => {
    expect(validateOutput(Schema, "Here you go: soft idli")).toEqual({ ok: false, reason: "invalid-json" });
    expect(validateOutput(Schema, '{"en":"x","ta":"y"}')).toEqual({ ok: false, reason: "schema" });
    expect(validateOutput(Schema, JSON.stringify({ en: "x".repeat(161) }))).toEqual({ ok: false, reason: "schema" });
    expect(validateOutput(Schema, undefined)).toEqual({ ok: false, reason: "no-text" });
  });
});

// ---- callStructured -----------------------------------------------------------------

describe("callStructured", () => {
  it("returns validated data and logs usage without text", async () => {
    const api = fakeApi([message('{"en":"Soft steamed rice cakes."}')]);
    const t = deps(api);
    const r = await callStructured(request(), t.deps);
    expect(r.data).toEqual({ en: "Soft steamed rice cakes." });
    expect(r.requests).toBe(1);
    expect(t.usage).toHaveLength(1);
    expect(t.usage[0]).toMatchObject({ feature: "descriptions", restaurantId: "rest_1", model: "claude-sonnet-5-5", ok: true, inputTokens: 100, outputTokens: 20, cacheReadTokens: 5 });
    expect(JSON.stringify(t.usage)).not.toContain("Soft steamed");
    expect(JSON.stringify(t.usage)).not.toContain("Idli");
  });

  it("retries once when the output fails validation", async () => {
    const api = fakeApi([message('{"en":""}'), message('{"en":"Crisp golden dosa."}')]);
    const t = deps(api);
    const r = await callStructured(request(), t.deps);
    expect(r.data.en).toBe("Crisp golden dosa.");
    expect(api.calls).toHaveLength(2);
    expect(t.usage.map((u) => u.ok)).toEqual([false, true]);
    expect(t.usage[0].errorCode).toBe("output-schema");
    expect(r.usage.inputTokens).toBe(200);
  });

  it("fails with ai-failed after a second invalid output", async () => {
    const api = fakeApi([message("not json"), message('{"wrong":1}')]);
    expect(await codeOf(callStructured(request(), deps(api).deps))).toBe("ai-failed");
    expect(api.calls).toHaveLength(2);
  });

  it("treats a max_tokens stop as invalid output", async () => {
    const api = fakeApi([message('{"en":"Cut', { stop: "max_tokens" }), message('{"en":"Whole."}')]);
    expect((await callStructured(request(), deps(api).deps)).data.en).toBe("Whole.");
  });

  it("retries a 429 with backoff, then succeeds", async () => {
    const api = fakeApi([rateLimited(), message('{"en":"Ghee roast."}')]);
    const t = deps(api);
    const r = await callStructured(request(), t.deps);
    expect(r.data.en).toBe("Ghee roast.");
    expect(t.sleeps).toEqual([500]); // 0.5 × 1000 ms
    expect(t.usage[0]).toMatchObject({ ok: false, errorCode: "rate-limited" });
  });

  it("honours retry-after", async () => {
    const api = fakeApi([rateLimited("2"), message('{"en":"Ok."}')]);
    const t = deps(api);
    await callStructured(request(), t.deps);
    expect(t.sleeps).toEqual([2000]);
  });

  it("does not wait for a very long retry-after", async () => {
    const api = fakeApi([rateLimited("60")]);
    expect(await codeOf(callStructured(request(), deps(api).deps))).toBe("ai-unavailable");
    expect(api.calls).toHaveLength(1);
  });

  it("gives up after 3 attempts on 529 with ai-unavailable", async () => {
    const api = fakeApi([overloaded(), overloaded(), overloaded()]);
    const t = deps(api);
    expect(await codeOf(callStructured(request(), t.deps))).toBe("ai-unavailable");
    expect(api.calls).toHaveLength(RETRY.maxAttempts);
    expect(t.sleeps).toHaveLength(RETRY.maxAttempts - 1);
  });

  it("retries connection errors", async () => {
    const api = fakeApi([new Anthropic.APIConnectionTimeoutError(), message('{"en":"Ok."}')]);
    expect((await callStructured(request(), deps(api).deps)).requests).toBe(2);
  });

  it("never retries a 400", async () => {
    const api = fakeApi([badRequest(), message('{"en":"never"}')]);
    expect(await codeOf(callStructured(request(), deps(api).deps))).toBe("ai-failed");
    expect(api.calls).toHaveLength(1);
  });

  it("fails cleanly on a refusal", async () => {
    const api = fakeApi([message(null, { stop: "refusal" })]);
    const t = deps(api);
    expect(await codeOf(callStructured(request(), t.deps))).toBe("ai-failed");
    expect(api.calls).toHaveLength(1);
    expect(t.usage[0].errorCode).toBe("refusal");
  });

  it("logs the model that answered (a fallback may differ)", async () => {
    const api = fakeApi([message('{"en":"Ok."}', { model: "claude-opus-5-5" })]);
    const t = deps(api);
    expect((await callStructured(request(), t.deps)).model).toBe("claude-opus-5-5");
    expect(t.usage[0].model).toBe("claude-opus-5-5");
  });
});

// ---- cost ------------------------------------------------------------------------------

describe("estimateCostMicroUsd", () => {
  it("prices each token class", () => {
    // Sonnet 5.5: 1M in = $2, 1M out = $10.
    expect(estimateCostMicroUsd("claude-sonnet-5-5", { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(2_000_000);
    expect(estimateCostMicroUsd("claude-sonnet-5-5", { inputTokens: 0, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(10_000);
    expect(estimateCostMicroUsd("claude-haiku-5-5", { inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000, cacheWriteTokens: 0 })).toBe(10_000);
  });
  it("halves batch calls and prices unknown models as the quality model", () => {
    const u = { inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(estimateCostMicroUsd("claude-sonnet-5-5", u, true)).toBe(6000);
    expect(estimateCostMicroUsd("claude-new-9", u)).toBe(estimateCostMicroUsd("claude-sonnet-5-5", u));
  });
});

// ---- plan flags and access ----------------------------------------------------------------

describe("plan AI features", () => {
  it("are off on Free and on for Pro by default", () => {
    expect(DEFAULT_PLAN_FEATURES.free.aiDescriptions).toBe(false);
    expect(DEFAULT_PLAN_FEATURES.pro).toMatchObject({ aiDescriptions: true, aiMenuImport: true, aiChat: true, aiDailyDescriptions: 100, aiDailyImports: 5, aiDailyChat: 500 });
  });
  it("read from the plan document and are copied to the restaurant", () => {
    const f = planFeaturesFrom("free", { limits: { aiChat: true, aiDailyChat: 50 } });
    expect(f.aiChat).toBe(true);
    expect(f.aiDailyChat).toBe(50);
    expect(restaurantPlanFeatures(f)).toMatchObject({ aiChat: true, aiDailyChat: 50, aiDescriptions: false });
  });
});

describe("aiAccessFor", () => {
  it("follows the plan copy", () => {
    expect(aiAccessFor({ planId: "pro", planFeatures: { aiChat: true, aiDailyChat: 200 } }, "chat")).toEqual({ enabled: true, dailyLimit: 200 });
    expect(aiAccessFor({ planId: "free", planFeatures: { aiChat: false } }, "chat").enabled).toBe(false);
  });
  it("falls back to the plan id's defaults before a sync", () => {
    expect(aiAccessFor({ planId: "pro", planFeatures: {} }, "menuImport")).toEqual({ enabled: true, dailyLimit: 5 });
    expect(aiAccessFor({ planId: "free" }, "descriptions").enabled).toBe(false);
  });
  it("lets admin overrides win both ways", () => {
    expect(aiAccessFor({ planId: "free", aiOverrides: { descriptions: true, dailyDescriptions: 10 } }, "descriptions")).toEqual({ enabled: true, dailyLimit: 10 });
    expect(aiAccessFor({ planId: "pro", planFeatures: { aiChat: true }, aiOverrides: { chat: false } }, "chat").enabled).toBe(false);
  });
  it("ignores malformed values", () => {
    expect(aiAccessFor({ planId: "pro", planFeatures: { aiChat: "yes", aiDailyChat: -3 } }, "chat")).toEqual({ enabled: true, dailyLimit: 500 });
  });
});

describe("assertAiCaller", () => {
  const RID = "rest_1";
  const pro = { ownerUid: "u1", status: "active", planId: "pro", planFeatures: { aiDescriptions: true } };
  function db(data: Record<string, unknown> | undefined): DocReader {
    return { doc: () => ({ get: async () => ({ exists: data !== undefined, data: () => data }) }) };
  }
  const owner = (rid = RID): CallerAuth => ({ uid: "u1", token: { email_verified: true, role: "owner", restaurantId: rid } });
  const admin = (mfa = true): CallerAuth => ({
    uid: "a1",
    token: { email_verified: true, role: "platformAdmin", firebase: mfa ? { sign_in_second_factor: "totp" } : {} },
  });

  it("accepts the owner when the plan has the feature", async () => {
    const c = await assertAiCaller(owner(), RID, "descriptions", { db: db(pro) });
    expect(c).toMatchObject({ uid: "u1", role: "owner", access: { enabled: true, dailyLimit: 100 } });
  });
  it("refuses a signed-out caller", async () => {
    expect(await codeOf(assertAiCaller(null, RID, "descriptions", { db: db(pro) }))).toBe("unauthenticated");
  });
  it("refuses another restaurant's owner", async () => {
    expect(await codeOf(assertAiCaller(owner("other"), RID, "descriptions", { db: db(pro) }))).toBe("permission-denied");
  });
  it("refuses with ai-disabled when the flag is off", async () => {
    const free = { ownerUid: "u1", status: "active", planId: "free" };
    expect(await codeOf(assertAiCaller(owner(), RID, "descriptions", { db: db(free) }))).toBe("ai-disabled");
  });
  it("accepts a platform admin with TOTP on any active restaurant", async () => {
    const c = await assertAiCaller(admin(), RID, "descriptions", { db: db(pro) });
    expect(c).toMatchObject({ uid: "a1", role: "platformAdmin" });
  });
  it("refuses an admin without the second factor", async () => {
    const prev = process.env.FUNCTIONS_EMULATOR;
    delete process.env.FUNCTIONS_EMULATOR;
    expect(await codeOf(assertAiCaller(admin(false), RID, "descriptions", { db: db(pro) }))).toBe("mfa-required");
    if (prev !== undefined) process.env.FUNCTIONS_EMULATOR = prev;
  });
  it("refuses an admin on a suspended or missing restaurant", async () => {
    expect(await codeOf(assertAiCaller(admin(), RID, "descriptions", { db: db({ ...pro, status: "suspended" }) }))).toBe("account-inactive");
    expect(await codeOf(assertAiCaller(admin(), RID, "descriptions", { db: db(undefined) }))).toBe("not-found");
    expect(await codeOf(assertAiCaller(admin(), "../x", "descriptions", { db: db(pro) }))).toBe("invalid-input");
  });
});
