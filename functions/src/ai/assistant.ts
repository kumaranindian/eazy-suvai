/**
 * Feature 2: "Help me choose" on the public menu (M14).
 *
 * `POST /{slug}/assist` (Hosting rewrites it to `menuAssistant`), JSON
 * `{sessionId, lang?, messages: [{role, text}]}`; the conversation lives
 * only in the customer's page and is sent each turn. Nothing a customer
 * writes is stored or logged: only token counts go to the usage log.
 *
 * Every request, in order:
 * 1. POST, JSON, at most 16 KB, from the menu site's own origin;
 * 2. a valid, unused App Check token (`X-Firebase-AppCheck`, limited use,
 *    consumed here) when App Check is enforced;
 * 3. zod-validated input;
 * 4. a live menu whose plan includes the chat;
 * 5. rate limits: 30 messages an hour per IP (stored only as a keyed hash),
 *    20 per session, then the restaurant's daily quota;
 * 6. one Claude call (the fast model, the menu block cached);
 * 7. grounding: only refs that map to an available dish become dish cards,
 *    with name, price and label from the published menu.
 */
import { createHmac } from "node:crypto";

import { Timestamp, type Firestore } from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";
import { z } from "zod";

import { appErrorCodeOf } from "../lib/errors";
import type { SnapshotItem } from "../publishing/snapshot";
import { formatPrice } from "../public/format";
import { loadMenu } from "../public/loader";
import { aiAccessFor } from "./access";
import { callStructured, type ClaudeDeps } from "./claudeClient";
import { CHAT_LIMITS, MAX_TOKENS, TIMEOUT_MS } from "./config";
import { CHAT_PROMPT_VERSION, chatOutputSchema, chatSystem, MAX_RECOMMENDATIONS, menuForPrompt } from "./prompts/chat";
import { reserveQuota } from "./quota";
import { firestoreUsageRecorder } from "./usage";

/** Largest request body accepted. */
export const MAX_BODY_BYTES = 16 * 1024;
/** Longest customer message. */
export const MAX_MESSAGE_CHARS = 500;

export interface AssistRequest {
  method: string;
  /** Path without query, for example `/spice-garden/assist`. */
  path: string;
  /** Lower-case header names. */
  headers: Record<string, string | undefined>;
  /** The raw body. */
  body: Buffer | string | undefined;
  /** The caller's IP address (first `x-forwarded-for` hop, or the socket). */
  ip: string;
}

export interface AssistResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface AssistDeps extends ClaudeDeps {
  /** Whether App Check is required. */
  enforceAppCheck: boolean;
  /** Verifies and consumes a limited-use App Check token; false when invalid or already used. */
  verifyAppCheck: (token: string) => Promise<boolean>;
  /** Origins allowed to call (the menu site; the emulator Hosting in tests). */
  allowedOrigins: readonly string[];
  /** Key for hashing IP addresses (never stored). */
  ipKey: string;
  clock?: () => Date;
}

const messageSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS * 2),
  })
  .strict();

export const assistSchema = z
  .object({
    sessionId: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
    lang: z.enum(["en", "ta", "ar"]).default("en"),
    messages: z
      .array(messageSchema)
      .min(1)
      .max(CHAT_LIMITS.perSession * 2)
      .refine((m) => m[m.length - 1].role === "user", "the last message must be the customer's")
      .refine((m) => m[m.length - 1].text.length <= MAX_MESSAGE_CHARS, "message too long"),
  })
  .strict();

/** A dish card: everything shown comes from the published menu, except the reason. */
export interface AssistDish {
  id: string;
  name: string;
  price: string;
  label: string | null;
  reason: string;
}

export interface AssistReply {
  reply: string;
  dishes: AssistDish[];
  followUps: string[];
  /** Messages left in this session. */
  remaining: number;
}

function json(status: number, body: unknown, extra: Record<string, string> = {}): AssistResponse {
  return {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      ...extra,
    },
    body: JSON.stringify(body),
  };
}

const error = (status: number, code: string, extra: Record<string, string> = {}) => json(status, { error: code }, extra);

/** The slug of `/{slug}/assist`, or null. */
export function assistSlug(path: string): string | null {
  const m = /^\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\/assist\/?$/.exec(path);
  return m ? m[1] : null;
}

/** A keyed hash of the IP: rate limits without storing the address. */
export function ipBucket(ip: string, key: string): string {
  return createHmac("sha256", key).update(ip.trim().toLowerCase()).digest("base64url").slice(0, 22);
}

/**
 * Counts one message against the per-IP (rolling hour bucket) and
 * per-session limits in one transaction.
 *
 * @return Messages left in the session, or the limit that was hit.
 */
export async function hitRateLimits(
  db: Firestore,
  keys: { ip: string; session: string },
  now: Date,
): Promise<{ ok: true; sessionRemaining: number } | { ok: false; limit: "ip" | "session" }> {
  const hour = Math.floor(now.getTime() / 3_600_000);
  const ipRef = db.doc(`aiRateLimits/ip_${keys.ip}_${hour}`);
  const sessionRef = db.doc(`aiRateLimits/s_${keys.session}`);
  return db.runTransaction(async (tx) => {
    const [ip, session] = await tx.getAll(ipRef, sessionRef);
    const ipCount = (ip.get("count") as number | undefined) ?? 0;
    const sessionCount = (session.get("count") as number | undefined) ?? 0;
    if (ipCount >= CHAT_LIMITS.perIpPerHour) return { ok: false as const, limit: "ip" as const };
    if (sessionCount >= CHAT_LIMITS.perSession) return { ok: false as const, limit: "session" as const };
    tx.set(ipRef, { count: ipCount + 1, expireAt: Timestamp.fromMillis((hour + 2) * 3_600_000) });
    tx.set(sessionRef, { count: sessionCount + 1, expireAt: Timestamp.fromMillis(now.getTime() + 86_400_000) });
    return { ok: true as const, sessionRemaining: CHAT_LIMITS.perSession - sessionCount - 1 };
  });
}

function parseBody(body: AssistRequest["body"]): unknown {
  if (body === undefined) return undefined;
  const text = typeof body === "string" ? body : body.toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Maps the model's refs to available dishes: unknown refs and repeats are
 * dropped, at most {@link MAX_RECOMMENDATIONS} are kept.
 *
 * @return The dish cards and how many refs were dropped.
 */
export function groundRecommendations(
  recs: { ref: string; reason: string }[],
  byRef: Map<string, SnapshotItem>,
  money: { currency: string; locale: string },
): { dishes: AssistDish[]; dropped: number } {
  const seen = new Set<string>();
  const dishes: AssistDish[] = [];
  let dropped = 0;
  for (const r of recs) {
    const item = byRef.get(r.ref);
    if (!item || seen.has(item.id) || dishes.length >= MAX_RECOMMENDATIONS) {
      if (!item) dropped++;
      continue;
    }
    seen.add(item.id);
    dishes.push({
      id: item.id,
      name: item.name,
      price: formatPrice(item.priceMinor, money.currency, money.locale),
      label: item.dietaryLabel?.name ?? null,
      reason: r.reason,
    });
  }
  return { dishes, dropped };
}

/**
 * Handles one chat request.
 *
 * @param db Firestore.
 * @param req The request.
 * @param deps App Check, Claude, origins, clock.
 * @return The JSON response.
 */
export async function handleAssistRequest(db: Firestore, req: AssistRequest, deps: AssistDeps): Promise<AssistResponse> {
  if (req.method !== "POST") return error(405, "method-not-allowed", { Allow: "POST" });
  const slug = assistSlug(req.path);
  if (!slug) return error(404, "not-found");
  const origin = req.headers.origin;
  if (!origin || !deps.allowedOrigins.includes(origin)) return error(403, "permission-denied");
  if (!(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return error(415, "invalid-input");
  const size = typeof req.body === "string" ? Buffer.byteLength(req.body) : (req.body?.length ?? 0);
  if (size > MAX_BODY_BYTES) return error(413, "invalid-input");

  if (deps.enforceAppCheck) {
    const token = req.headers["x-firebase-appcheck"];
    if (!token || !(await deps.verifyAppCheck(token).catch(() => false))) return error(401, "app-check");
  }

  const parsed = assistSchema.safeParse(parseBody(req.body));
  if (!parsed.success) return error(400, "invalid-input");
  const input = parsed.data;

  const menu = await loadMenu(db, slug);
  if (menu.kind !== "live") return error(404, "not-found");
  const access = aiAccessFor(menu.restaurant, "chat");
  if (!access.enabled) return error(403, "ai-disabled");

  const now = deps.clock?.() ?? new Date();
  const limits = await hitRateLimits(db, { ip: ipBucket(req.ip, deps.ipKey), session: input.sessionId }, now);
  if (!limits.ok) return error(429, limits.limit === "session" ? "session-limit" : "rate-limited", { "Retry-After": "600" });

  const timeZone = typeof menu.restaurant.timezone === "string" ? menu.restaurant.timezone : undefined;
  let quota: Awaited<ReturnType<typeof reserveQuota>>;
  try {
    quota = await reserveQuota(db, { restaurantId: menu.restaurantId, feature: "chat", limit: access.dailyLimit, timeZone, now });
  } catch (e) {
    if (appErrorCodeOf(e) === "ai-quota-reached") return error(429, "ai-quota-reached");
    throw e;
  }

  const s = menu.snapshot;
  const isAvailable = (i: SnapshotItem) => menu.availability[i.id] ?? i.available;
  const refs = menuForPrompt(s, isAvailable, input.lang);
  try {
    const result = await callStructured(
      {
        feature: "chat",
        restaurantId: menu.restaurantId,
        timeZone,
        tier: "fast",
        promptVersion: CHAT_PROMPT_VERSION,
        system: chatSystem(refs.text),
        messages: input.messages.map((m) => ({ role: m.role, content: m.text })),
        schema: chatOutputSchema,
        maxTokens: MAX_TOKENS.chat,
        timeoutMs: TIMEOUT_MS.chat,
      },
      { ...deps, recordUsage: deps.recordUsage ?? firestoreUsageRecorder(db, deps.clock) },
    );
    const grounded = groundRecommendations(result.data.recommendations, refs.byRef, { currency: s.currency, locale: s.locale });
    if (grounded.dropped > 0) {
      // A count only: never the reply or the customer's words.
      logger.warn("ai.chat.ungrounded", { restaurantId: menu.restaurantId, dropped: grounded.dropped });
    }
    const reply: AssistReply = {
      reply: result.data.reply,
      dishes: grounded.dishes,
      followUps: result.data.followUps,
      remaining: limits.sessionRemaining,
    };
    return json(200, reply);
  } catch (e) {
    await quota.release();
    const code = appErrorCodeOf(e);
    if (code === "ai-unavailable") return error(503, code, { "Retry-After": "30" });
    logger.error("ai.chat.failed", { restaurantId: menu.restaurantId, code: code ?? "internal" });
    return error(502, "ai-failed");
  }
}

