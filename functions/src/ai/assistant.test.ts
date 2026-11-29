import { renderMenuPage } from "../public/render-menu";
import { ASSIST_SCRIPT, ASSIST_SCRIPT_HASH, ASSIST_SCRIPT_PATH } from "../public/assist-script";
import { BODY_SCRIPT } from "../public/client-script";
import { routeOf } from "../public/routes";
import { sampleSnapshot } from "../public/sample-menu";
import { assistAppCheckConfig, assistFor, contentSecurityPolicy } from "../public/serve";
import { MENU_TEXT_AR, MENU_TEXT_EN, MENU_TEXT_TA } from "../public/text";
import { assistSchema, assistSlug, groundRecommendations, ipBucket } from "./assistant";
import { buildParams } from "./claudeClient";
import { chatOutputSchema, chatSystem, CHAT_RULES, menuForPrompt } from "./prompts/chat";

jest.mock("firebase-functions/logger");

const s = sampleSnapshot();
const available = (i: { available: boolean }) => i.available;

describe("menu for the prompt", () => {
  it("lists only available dishes, by category, with short refs", () => {
    const refs = menuForPrompt(s, available, "en");
    const ids = [...refs.byRef.values()].map((i) => i.id);
    expect(ids).not.toContain("biryani-2");
    expect(ids.length).toBe(s.items.filter((i) => i.available).length);
    expect(refs.text).toContain("MENU (only these dishes exist and are available now):");
    expect(refs.text).toMatch(/^d1 \| /m);
    expect(refs.text).toContain("₹");
    expect([...refs.byRef.keys()][0]).toBe("d1");
  });

  it("follows live availability and adds the page language's description", () => {
    const t = sampleSnapshot();
    t.items[0].i18n = { ta: { description: "தமிழ் விளக்கம்" } };
    const off = menuForPrompt(t, (i) => i.id !== t.items[0].id, "ta");
    expect([...off.byRef.values()].map((i) => i.id)).not.toContain(t.items[0].id);
    const on = menuForPrompt(t, () => true, "ta");
    expect(on.text).toContain("தமிழ் விளக்கம்");
    expect(on.text).toContain("Page language: Tamil.");
  });

  it("caches the menu block, and the rules stay restaurant-free", () => {
    const system = chatSystem("MENU");
    expect(system[0].cache_control).toBeUndefined();
    expect(system[1].cache_control).toBeUndefined();
    expect(system[2].cache_control).toEqual({ type: "ephemeral" });
    expect(CHAT_RULES).not.toContain(s.profile.name);
    expect(CHAT_RULES).toContain("confirm with the staff");
  });

  it("uses the fast model and converts the schema", () => {
    const params = buildParams(
      { feature: "chat", restaurantId: "r", tier: "fast", promptVersion: "v", system: chatSystem("MENU"), messages: [{ role: "user", content: "x" }], schema: chatOutputSchema, maxTokens: 1200, timeoutMs: 1 },
      {},
    );
    expect(params.model).toBe("claude-haiku-5-5");
    expect(params.fallbacks).toBeUndefined();
    expect((params.output_config as unknown as { format: { schema: { required: string[] } } }).format.schema.required).toEqual(["reply", "recommendations", "followUps"]);
  });
});

describe("grounding", () => {
  const refs = menuForPrompt(s, available, "en");

  it("keeps known refs once, at most three, with name and price from the menu", () => {
    const r = groundRecommendations(
      [
        { ref: "d1", reason: "Mild and creamy" },
        { ref: "d99", reason: "Made up" },
        { ref: "d1", reason: "Again" },
        { ref: "d2", reason: "" },
        { ref: "d3", reason: "" },
        { ref: "d4", reason: "" },
      ],
      refs.byRef,
      { currency: s.currency, locale: s.locale },
    );
    expect(r.dropped).toBe(1);
    expect(r.dishes).toHaveLength(3);
    const d1 = refs.byRef.get("d1")!;
    expect(r.dishes[0]).toEqual({ id: d1.id, name: d1.name, price: expect.stringContaining("₹"), label: d1.dietaryLabel?.name ?? null, reason: "Mild and creamy" });
  });

  it("an unavailable dish can never be recommended (it has no ref)", () => {
    const r = groundRecommendations([{ ref: "biryani-2", reason: "" }], refs.byRef, { currency: "INR", locale: "en-IN" });
    expect(r.dishes).toEqual([]);
  });
});

describe("input", () => {
  const ok = { sessionId: "abcdefghijklmnop", messages: [{ role: "user", text: "Something spicy?" }] };

  it("accepts a conversation ending with the customer", () => {
    expect(assistSchema.parse(ok)).toMatchObject({ lang: "en" });
    expect(assistSchema.safeParse({ ...ok, messages: [...ok.messages, { role: "assistant", text: "x" }] }).success).toBe(false);
  });

  it("rejects long messages, long histories, bad ids, extra fields and roles", () => {
    expect(assistSchema.safeParse({ ...ok, messages: [{ role: "user", text: "x".repeat(501) }] }).success).toBe(false);
    expect(assistSchema.safeParse({ ...ok, messages: Array.from({ length: 41 }, () => ({ role: "user", text: "x" })) }).success).toBe(false);
    expect(assistSchema.safeParse({ ...ok, sessionId: "short" }).success).toBe(false);
    expect(assistSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(assistSchema.safeParse({ ...ok, messages: [{ role: "system", text: "x" }] }).success).toBe(false);
    expect(assistSchema.safeParse({ ...ok, lang: "fr" }).success).toBe(false);
  });

  it("reads the slug from the path", () => {
    expect(assistSlug("/spice-garden/assist")).toBe("spice-garden");
    expect(assistSlug("/Spice/assist")).toBeNull();
    expect(assistSlug("/a/b/assist")).toBeNull();
  });

  it("hashes IPs with the key, never storing them", () => {
    const a = ipBucket("203.0.113.7", "k1");
    expect(a).toBe(ipBucket(" 203.0.113.7 ", "k1"));
    expect(a).not.toBe(ipBucket("203.0.113.7", "k2"));
    expect(a).not.toContain("203");
  });
});

describe("the page", () => {
  const pro = { planId: "pro" };
  const appCheckEnv = {
    MENU_RECAPTCHA_SITE_KEY: "6LcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    MENU_FIREBASE_APP_ID: "1:1234567890:web:abcdef0123456789",
    MENU_FIREBASE_API_KEY: "AIzaSyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    GCLOUD_PROJECT: "eazysuvai-prod",
  };

  it("offers the chat only on plans with it, and only when App Check can work", () => {
    expect(assistFor({ planId: "free" }, "x", {})).toBeUndefined();
    expect(assistFor({ planId: "free", aiOverrides: { chat: true } }, "x", {})).toMatchObject({ endpoint: "/x/assist" });
    expect(assistFor(pro, "x", {})).toEqual({ endpoint: "/x/assist", scriptPath: ASSIST_SCRIPT_PATH, appCheck: undefined });
    expect(assistFor(pro, "x", { ENFORCE_APP_CHECK: "true" })).toBeUndefined();
    expect(assistFor(pro, "x", { ENFORCE_APP_CHECK: "true", ...appCheckEnv })?.appCheck).toEqual({
      siteKey: appCheckEnv.MENU_RECAPTCHA_SITE_KEY,
      appId: appCheckEnv.MENU_FIREBASE_APP_ID,
      apiKey: appCheckEnv.MENU_FIREBASE_API_KEY,
      project: "eazysuvai-prod",
    });
    expect(assistAppCheckConfig({ ...appCheckEnv, MENU_FIREBASE_APP_ID: "nope" })).toBeUndefined();
  });

  it("renders a hidden button, the words as JSON data and the body attributes", () => {
    const html = renderMenuPage(s, { slug: "spice-garden", assist: assistFor(pro, "spice-garden", appCheckEnv) });
    expect(html).toContain("<button type=\"button\" class=\"assist-btn\" hidden>");
    expect(html).toContain(`data-assist="/spice-garden/assist" data-assist-js="${ASSIST_SCRIPT_PATH}"`);
    expect(html).toContain("data-ac=\"6LcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA|eazysuvai-prod|1:1234567890:web:abcdef0123456789|AIzaSy");
    expect(html).toContain("<script type=\"application/json\" id=\"es-assist-text\">");
    expect(html).toContain("has-assist");
    expect(renderMenuPage(s, { slug: "spice-garden" })).not.toContain("class=\"assist-btn\"");
    expect(renderMenuPage(s, { slug: "spice-garden", draft: true, assist: assistFor(pro, "spice-garden", {}) })).not.toContain("data-assist");
  });

  it("speaks the page language", () => {
    const t = sampleSnapshot();
    t.languages = ["en", "ar"];
    const html = renderMenuPage(t, { slug: "x", lang: "ar", assist: assistFor(pro, "x", {}) });
    expect(html).toContain(MENU_TEXT_AR.assist.button);
    for (const bundle of [MENU_TEXT_EN, MENU_TEXT_TA, MENU_TEXT_AR]) {
      expect(Object.keys(bundle.assist.errors).sort()).toEqual(Object.keys(MENU_TEXT_EN.assist.errors).sort());
      expect(bundle.assist.chips).toHaveLength(4);
    }
  });

  it("CSP: the chat script path, and reCAPTCHA and App Check only with App Check", () => {
    const plain = contentSecurityPolicy(false);
    expect(plain).not.toContain("/_es/");
    const chat = contentSecurityPolicy(false, { origin: "https://menu.eazysuvai.com", appCheck: false });
    expect(chat).toContain("https://menu.eazysuvai.com/_es/");
    expect(chat).not.toContain("recaptcha");
    const ac = contentSecurityPolicy(false, { origin: "https://menu.eazysuvai.com", appCheck: true });
    expect(ac).toContain("script-src 'sha256-");
    expect(ac).toContain("https://www.google.com/recaptcha/");
    expect(ac).toContain("connect-src 'self' https://firebaseappcheck.googleapis.com");
    expect(ac).toContain("frame-src https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/");
    expect(ac).not.toContain("'unsafe-eval'");
  });

  it("the chat script is small, cached by content, and never writes HTML", () => {
    expect(Buffer.byteLength(ASSIST_SCRIPT, "utf8")).toBeLessThan(12 * 1024);
    expect(Buffer.byteLength(BODY_SCRIPT, "utf8")).toBeLessThan(10 * 1024);
    expect(ASSIST_SCRIPT).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
    expect(routeOf(ASSIST_SCRIPT_PATH)).toEqual({ kind: "assist-script", hash: ASSIST_SCRIPT_HASH });
    expect(routeOf("/_es/assist-zzz.js")).toEqual({ kind: "not-found" });
    // It parses.
    expect(() => new Function(ASSIST_SCRIPT)).not.toThrow();
  });
});
