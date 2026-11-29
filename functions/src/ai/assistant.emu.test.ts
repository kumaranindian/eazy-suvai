import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";

import { sampleSnapshot } from "../public/sample-menu";
import { admin, resetEmulators } from "../testing/emulator";
import { handleAssistRequest, ipBucket, type AssistDeps, type AssistRequest } from "./assistant";
import type { MessagesApi } from "./claudeClient";
import type { ChatOutput } from "./prompts/chat";

jest.mock("firebase-functions/logger");

const { db } = admin();
const RID = "rest_chat";
const SLUG = "spice-garden";
const ORIGIN = "https://menu.eazysuvai.com";
const NOW = new Date("2026-11-29T08:00:00Z");
const SESSION = "sessionAAAAAAAAAAAA";

function reply(out: ChatOutput): BetaMessage {
  return {
    id: "m",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [{ type: "text", text: JSON.stringify(out) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 40, output_tokens: 120, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0 },
  } as unknown as BetaMessage;
}

const GOOD: ChatOutput = {
  reply: "Try these spicy starters.",
  recommendations: [
    { ref: "d1", reason: "A favourite" },
    { ref: "d404", reason: "Not real" },
  ],
  followUps: ["Something milder?"],
};

function fakeApi(...answers: (BetaMessage | Error)[]): MessagesApi & { params: Record<string, unknown>[] } {
  const api = {
    params: [] as Record<string, unknown>[],
    async create(p: unknown) {
      api.params.push(p as Record<string, unknown>);
      const a = answers[Math.min(api.params.length - 1, answers.length - 1)];
      if (a instanceof Error) throw a;
      return a;
    },
  };
  return api;
}

const deps = (api: MessagesApi, extra: Partial<AssistDeps> = {}): AssistDeps => ({
  api,
  enforceAppCheck: false,
  verifyAppCheck: async () => false,
  allowedOrigins: [ORIGIN],
  ipKey: "test-key",
  sleep: async () => undefined,
  clock: () => NOW,
  ...extra,
});

const request = (body: unknown, extra: Partial<AssistRequest> = {}): AssistRequest => ({
  method: "POST",
  path: `/${SLUG}/assist`,
  headers: { "origin": ORIGIN, "content-type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
  ip: "203.0.113.7",
  ...extra,
});

const ask = (text = "Something spicy?", sessionId = SESSION) => ({ sessionId, messages: [{ role: "user", text }] });

beforeEach(async () => {
  await resetEmulators();
  await Promise.all([
    db.doc(`slugs/${SLUG}`).set({ restaurantId: RID }),
    db.doc(`restaurants/${RID}`).set({ name: "Spice Garden", slug: SLUG, status: "active", planId: "pro", publishedVersion: 1, timezone: "Asia/Kolkata" }),
    db.doc(`restaurants/${RID}/versions/1`).set({ snapshot: sampleSnapshot() }),
    db.doc(`restaurants/${RID}/live/availability`).set({ items: { "tiffin-1": false } }),
  ]);
});

describe("menuAssistant", () => {
  it("answers with grounded dish cards from the live menu, and stores no text", async () => {
    const api = fakeApi(reply(GOOD));
    const res = await handleAssistRequest(db, request(ask()), deps(api));
    expect(res.status).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    const body = JSON.parse(res.body);
    expect(body.reply).toBe("Try these spicy starters.");
    expect(body.dishes).toHaveLength(1);
    expect(body.dishes[0]).toMatchObject({ reason: "A favourite" });
    expect(body.dishes[0].price).toContain("₹");
    expect(body.followUps).toEqual(["Something milder?"]);
    expect(body.remaining).toBe(19);

    // The prompt: the menu is cached, the live-unavailable dish is not in it, the fast model answers.
    const sent = api.params[0] as { model: string; system: { text: string; cache_control?: unknown }[]; messages: unknown[] };
    expect(sent.model).toBe("claude-haiku-5-5");
    expect(sent.system[2].cache_control).toEqual({ type: "ephemeral" });
    const first = sampleSnapshot().items.find((i) => i.id === "tiffin-1")!;
    expect(sent.system[1].text).not.toContain(first.name);
    expect(sent.messages).toEqual([{ role: "user", content: "Something spicy?" }]);

    // No customer words anywhere in Firestore; IPs only as a keyed hash.
    const usage = await db.collection("aiUsage").get();
    expect(usage.size).toBe(1);
    expect(usage.docs[0].data()).toMatchObject({ feature: "chat", cacheReadTokens: 3000, ok: true });
    const limits = await db.collection("aiRateLimits").get();
    const dump = JSON.stringify([...usage.docs, ...limits.docs].map((d) => [d.id, d.data()]));
    expect(dump).not.toMatch(/spicy|Something|203\.0\.113/i);
    expect(limits.docs.map((d) => d.id).sort()).toEqual([`ip_${ipBucket("203.0.113.7", "test-key")}_${Math.floor(NOW.getTime() / 3_600_000)}`, `s_${SESSION}`].sort());
    expect((await db.doc(`restaurants/${RID}/aiUsageDaily/2026-11-29`).get()).get("counts.chat")).toBe(1);
  });

  it("refuses other origins, methods, content types and bad input without calling Claude", async () => {
    const api = fakeApi(reply(GOOD));
    expect((await handleAssistRequest(db, request(ask(), { headers: { "origin": "https://evil.example", "content-type": "application/json" } }), deps(api))).status).toBe(403);
    expect((await handleAssistRequest(db, request(ask(), { headers: { "content-type": "application/json" } }), deps(api))).status).toBe(403);
    expect((await handleAssistRequest(db, request(ask(), { method: "GET" }), deps(api))).status).toBe(405);
    expect((await handleAssistRequest(db, request(ask(), { headers: { "origin": ORIGIN, "content-type": "text/plain" } }), deps(api))).status).toBe(415);
    expect((await handleAssistRequest(db, request("not json"), deps(api))).status).toBe(400);
    expect((await handleAssistRequest(db, request({ ...ask(), sessionId: "x" }), deps(api))).status).toBe(400);
    expect((await handleAssistRequest(db, request("x".repeat(17 * 1024)), deps(api))).status).toBe(413);
    expect((await handleAssistRequest(db, request(ask(), { path: "/no-such-menu/assist" }), deps(api))).status).toBe(404);
    expect(api.params).toHaveLength(0);
  });

  it("requires a valid, unused App Check token when enforced", async () => {
    const api = fakeApi(reply(GOOD));
    const used = new Set<string>();
    const verify = async (t: string) => t.startsWith("good") && !used.has(t) && (used.add(t), true);
    const enforced = deps(api, { enforceAppCheck: true, verifyAppCheck: verify });
    const withToken = (t?: string) => request(ask(), { headers: { "origin": ORIGIN, "content-type": "application/json", ...(t ? { "x-firebase-appcheck": t } : {}) } });
    expect((await handleAssistRequest(db, withToken(), enforced)).status).toBe(401);
    expect((await handleAssistRequest(db, withToken("bad"), enforced)).status).toBe(401);
    expect((await handleAssistRequest(db, withToken("good-1"), enforced)).status).toBe(200);
    // Replay of the same limited-use token.
    expect((await handleAssistRequest(db, withToken("good-1"), enforced)).status).toBe(401);
  });

  it("only on plans with the chat", async () => {
    await db.doc(`restaurants/${RID}`).update({ planId: "free" });
    const res = await handleAssistRequest(db, request(ask()), deps(fakeApi(reply(GOOD))));
    expect([res.status, JSON.parse(res.body).error]).toEqual([403, "ai-disabled"]);
  });

  it("stops a session after 20 messages and an IP after 30 an hour", async () => {
    const api = fakeApi(reply(GOOD));
    for (let i = 0; i < 20; i++) expect((await handleAssistRequest(db, request(ask()), deps(api))).status).toBe(200);
    const res = await handleAssistRequest(db, request(ask()), deps(api));
    expect([res.status, JSON.parse(res.body).error]).toEqual([429, "session-limit"]);

    for (let i = 0; i < 10; i++) expect((await handleAssistRequest(db, request(ask("x", `otherSession${i}AAAAAA`)), deps(api))).status).toBe(200);
    const ip = await handleAssistRequest(db, request(ask("x", "anotherSessionAAAAAA")), deps(api));
    expect([ip.status, JSON.parse(ip.body).error]).toEqual([429, "rate-limited"]);
    // Another address is not affected.
    expect((await handleAssistRequest(db, request(ask("x", "anotherSessionAAAAAA"), { ip: "198.51.100.1" }), deps(api))).status).toBe(200);
  });

  it("stops at the restaurant's daily quota", async () => {
    await db.doc(`restaurants/${RID}`).update({ aiOverrides: { dailyChat: 1 } });
    const api = fakeApi(reply(GOOD));
    expect((await handleAssistRequest(db, request(ask()), deps(api))).status).toBe(200);
    const res = await handleAssistRequest(db, request(ask("again", "secondSessionAAAAAAA")), deps(api));
    expect([res.status, JSON.parse(res.body).error]).toEqual([429, "ai-quota-reached"]);
  });

  it("a busy or failed model gives the quota back", async () => {
    const busy = new Anthropic.InternalServerError(529, { type: "error" }, "overloaded", new Headers());
    const res = await handleAssistRequest(db, request(ask()), deps(fakeApi(busy)));
    expect([res.status, JSON.parse(res.body).error]).toEqual([503, "ai-unavailable"]);
    const bad = await handleAssistRequest(db, request(ask("x", "secondSessionAAAAAAA")), deps(fakeApi(reply({ bad: 1 } as never))));
    expect([bad.status, JSON.parse(bad.body).error]).toEqual([502, "ai-failed"]);
    expect((await db.doc(`restaurants/${RID}/aiUsageDaily/2026-11-29`).get()).get("counts.chat")).toBe(0);
  });
});
