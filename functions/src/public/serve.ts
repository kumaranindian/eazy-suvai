/**
 * The `renderMenu` request handler (architecture §3), separate from the
 * Functions wrapper so it can be tested with plain objects.
 *
 * | Path | Result |
 * | --- | --- |
 * | `/{slug}` | 200 menu, or the FR-099 state page (404, 503, 410); old slug → 301 |
 * | `/{slug}?lang=ta` | the menu in Tamil (or `ar`) when it has translations (M14) |
 * | `/{slug}/live.json` | `{v, a}`: live version and availability, polled by the open page |
 * | `/q/{code}` | 302 to `/{slug}?src=qr` (FR-048) |
 * | `/sitemap.xml` | FRD §7.6 (`robots.txt` is a static Hosting file) |
 *
 * Every response that depends on data is `public, max-age=0, s-maxage=60`:
 * browsers revalidate, the Hosting CDN keeps it 60 s. A page that is
 * already open does not wait for that: it polls `live.json` (5 s at the CDN)
 * and applies availability in place, or swaps in the new version from
 * `/{slug}?v={n}` (a URL the CDN has not cached yet), so changes show in
 * about 15 s without a reload (FR-044). Each body gets an ETag and a
 * matching `If-None-Match` answers 304.
 */
import { createHash } from "node:crypto";

import type { Firestore } from "firebase-admin/firestore";

import { aiAccessFor } from "../ai/access";
import { aiEnforceAppCheck } from "../ai/config";
import { ASSIST_SCRIPT, ASSIST_SCRIPT_HASH, ASSIST_SCRIPT_PATH } from "./assist-script";
import { BODY_SCRIPT, HEAD_SCRIPT } from "./client-script";
import { loadLiveState, loadMenu, resolveQr, sitemapEntries } from "./loader";
import { renderMenuPage, type AssistOptions } from "./render-menu";
import { routeOf } from "./routes";
import { sitemapXml } from "./seo";
import { STATE_STATUS, renderStatePage, type StateKind } from "./state-pages";

export const CACHE_PUBLIC = "public, max-age=0, s-maxage=60";

/**
 * `/{slug}/live.json`: the CDN keeps it 5 s, so however many customers have
 * the menu open, each CDN location asks Firestore at most once per 5 s per
 * menu. Browsers revalidate with the ETag (304, a few bytes).
 */
export const CACHE_LIVE = "public, max-age=0, s-maxage=5";

/** The analytics endpoint (M09; Hosting rewrites it to `collectEvent`). */
export const BEACON_PATH = "/e";
export const DEFAULT_MENU_BASE_URL = "https://menu.eazysuvai.com";

export interface MenuRequest {
  method: string;
  /** Path without the query string, for example `/spice-garden`. */
  path: string;
  /** The raw query string with its `?`, or "". */
  query: string;
  /** Lower-case header names. */
  headers: Record<string, string | undefined>;
}

export interface MenuResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface ServeDeps {
  /** The public origin, without a trailing slash (canonical, sitemap). */
  baseUrl?: string;
  /** Allow `http:` images (the Storage emulator). */
  allowHttpImages?: boolean;
  /** Error logger. */
  logError?: (message: string, error: unknown) => void;
  /** Environment for the chat settings (tests). */
  env?: NodeJS.ProcessEnv;
}

/**
 * The public menu origin of each Firebase project (canonical URLs, the
 * sitemap). Keep in step with `AppEnv.menuBaseUrl` in core and with
 * `ORIGINS` in `scripts/write-robots.mjs` (a test compares them).
 * Production is the default.
 */
export const MENU_ORIGINS: Readonly<Record<string, string>> = {
  "eazysuvai-prod": DEFAULT_MENU_BASE_URL,
  "eazy-suvai-dev": "https://eazy-suvai-dev-menu.web.app",
  "demo-eazysuvai": "http://127.0.0.1:5000",
};

function projectIdOf(env: NodeJS.ProcessEnv): string {
  if (env.GCLOUD_PROJECT) return env.GCLOUD_PROJECT;
  try {
    return (JSON.parse(env.FIREBASE_CONFIG ?? "{}") as { projectId?: string }).projectId ?? "";
  } catch {
    return "";
  }
}

/**
 * The menu origin: `MENU_BASE_URL` when set (an override), else the
 * project's entry in {@link MENU_ORIGINS}, else production.
 */
export function menuBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const v = env.MENU_BASE_URL?.trim().replace(/\/$/, "");
  if (v && /^https?:\/\/[^/]+$/.test(v)) return v;
  return MENU_ORIGINS[projectIdOf(env)] ?? DEFAULT_MENU_BASE_URL;
}

/** The `lang` query parameter (M14), when it names a translated language. */
export function requestedLanguage(query: string): string | undefined {
  return /[?&]lang=(ta|ar)(&|$)/.exec(query)?.[1];
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("base64");

/**
 * Content-Security-Policy for HTML pages: only our two inline scripts may
 * run. With the chat (M14) also our chat script (`/_es/` on this origin)
 * and, when App Check is on, reCAPTCHA Enterprise and the App Check token
 * exchange.
 */
export function contentSecurityPolicy(allowHttpImages = false, assist?: { origin: string; appCheck: boolean }): string {
  const scripts = [`'sha256-${sha256(HEAD_SCRIPT)}'`, `'sha256-${sha256(BODY_SCRIPT)}'`];
  const connect = ["'self'"];
  const frames: string[] = [];
  if (assist) scripts.push(`${assist.origin}/_es/`);
  if (assist?.appCheck) {
    scripts.push("https://www.google.com/recaptcha/", "https://www.gstatic.com/recaptcha/");
    connect.push("https://firebaseappcheck.googleapis.com", "https://www.google.com/recaptcha/");
    frames.push("https://www.google.com/recaptcha/", "https://recaptcha.google.com/recaptcha/");
  }
  return [
    "default-src 'none'",
    `script-src ${scripts.join(" ")}`,
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    `img-src https: data:${allowHttpImages ? " http:" : ""}`,
    `connect-src ${connect.join(" ")}`,
    ...(frames.length > 0 ? [`frame-src ${frames.join(" ")}`] : []),
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * App Check settings for the chat: reCAPTCHA Enterprise site key and the
 * menu site's Firebase web app (`MENU_RECAPTCHA_SITE_KEY`,
 * `MENU_FIREBASE_APP_ID`, `MENU_FIREBASE_API_KEY` in
 * `functions/.env.<project>`; public values, not secrets).
 *
 * @return The settings; undefined when not configured.
 */
export function assistAppCheckConfig(env: NodeJS.ProcessEnv = process.env): AssistOptions["appCheck"] {
  const siteKey = env.MENU_RECAPTCHA_SITE_KEY?.trim();
  const appId = env.MENU_FIREBASE_APP_ID?.trim();
  const apiKey = env.MENU_FIREBASE_API_KEY?.trim();
  const project = projectIdOf(env);
  if (!siteKey || !appId || !apiKey || !project) return undefined;
  const ok = /^[A-Za-z0-9_-]{10,100}$/.test(siteKey) && /^[0-9]+:[0-9]+:web:[0-9a-f]+$/.test(appId) && /^[A-Za-z0-9_-]{20,60}$/.test(apiKey);
  return ok ? { siteKey, appId, apiKey, project } : undefined;
}

/**
 * The chat for a live menu, or undefined: the plan (or an admin override)
 * must include it, and when App Check is enforced it must be configured,
 * or the endpoint would refuse every message.
 */
export function assistFor(restaurant: Record<string, unknown>, slug: string, env: NodeJS.ProcessEnv = process.env): AssistOptions | undefined {
  if (!aiAccessFor(restaurant, "chat").enabled) return undefined;
  const appCheck = assistAppCheckConfig(env);
  if (aiEnforceAppCheck(env) && !appCheck) return undefined;
  return { endpoint: `/${slug}/assist`, scriptPath: ASSIST_SCRIPT_PATH, appCheck };
}

function etagOf(body: string): string {
  return `W/"${createHash("sha1").update(body, "utf8").digest("base64url")}"`;
}

function html(status: number, body: string, deps: ServeDeps, extra: Record<string, string> = {}, csp = contentSecurityPolicy(deps.allowHttpImages)): MenuResponse {
  return {
    status,
    body,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": CACHE_PUBLIC,
      "Content-Security-Policy": csp,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      ...extra,
    },
  };
}

function statePage(kind: StateKind, deps: ServeDeps, o: { name?: string; locale?: string; retryUrl?: string } = {}): MenuResponse {
  const extra: Record<string, string> = { "X-Robots-Tag": "noindex" };
  if (kind === "unavailable") extra["Retry-After"] = "3600";
  if (kind === "error") extra["Cache-Control"] = "no-store";
  return html(STATE_STATUS[kind], renderStatePage(kind, o), deps, extra);
}

function redirect(status: 301 | 302, location: string): MenuResponse {
  return { status, body: "", headers: { "Location": location, "Cache-Control": CACHE_PUBLIC } };
}

function withEtag(req: MenuRequest, res: MenuResponse): MenuResponse {
  if (res.status !== 200 || res.body === "") return res;
  const etag = etagOf(res.body);
  const headers = { ...res.headers, ETag: etag };
  const inm = req.headers["if-none-match"];
  if (inm && inm.split(",").map((s) => s.trim()).includes(etag)) return { status: 304, headers, body: "" };
  return { ...res, headers };
}

/**
 * Handles one request to the menu site.
 *
 * @param db Firestore.
 * @param req The request.
 * @param deps Base URL, clock and logging.
 * @return The response (status, headers, body).
 */
export async function handleMenuRequest(db: Firestore, req: MenuRequest, deps: ServeDeps = {}): Promise<MenuResponse> {
  const baseUrl = deps.baseUrl ?? menuBaseUrl();
  if (req.method !== "GET" && req.method !== "HEAD") {
    return { status: 405, headers: { "Allow": "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" }, body: "Method not allowed\n" };
  }
  const route = routeOf(req.path, req.query);
  try {
    switch (route.kind) {
    case "redirect":
      return redirect(route.status, route.location);
    case "not-found":
      return statePage("not-found", deps);
    case "assist-script":
      if (route.hash !== ASSIST_SCRIPT_HASH) return { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": CACHE_PUBLIC }, body: "Not found\n" };
      return withEtag(req, {
        status: 200,
        body: ASSIST_SCRIPT,
        headers: {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        },
      });
    case "sitemap":
      return withEtag(req, {
        status: 200,
        body: sitemapXml(baseUrl, await sitemapEntries(db)),
        headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": CACHE_PUBLIC },
      });
    case "live": {
      try {
        return withEtag(req, {
          status: 200,
          body: JSON.stringify(await loadLiveState(db, route.slug)),
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": CACHE_LIVE,
            "X-Content-Type-Options": "nosniff",
            "X-Robots-Tag": "noindex",
          },
        });
      } catch (e) {
        // The page keeps what it shows and asks again later.
        deps.logError?.(`renderMenu ${req.path}`, e);
        return { status: 503, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: "{}" };
      }
    }
    case "qr": {
      const qr = await resolveQr(db, route.code);
      if (qr.kind === "slug") return redirect(302, `/${qr.slug}?src=qr`);
      return statePage(qr.kind, deps);
    }
    case "menu": {
      const m = await loadMenu(db, route.slug);
      switch (m.kind) {
      case "redirect":
        return redirect(301, `/${m.slug}${req.query}`);
      case "coming-soon":
      case "unavailable":
        return statePage(m.kind, deps, { name: m.name });
      case "gone":
      case "not-found":
        return statePage(m.kind, deps);
      case "live": {
        const assist = assistFor(m.restaurant, m.slug, deps.env ?? process.env);
        const body = renderMenuPage(m.snapshot, {
          availability: m.availability,
          branding: m.branding,
          canonicalUrl: `${baseUrl}/${m.slug}`,
          slug: m.slug,
          beacon: BEACON_PATH,
          version: m.version,
          live: `/${m.slug}/live.json`,
          liveLimits: m.limits,
          lang: requestedLanguage(req.query),
          assist,
        });
        const csp = contentSecurityPolicy(deps.allowHttpImages, assist ? { origin: baseUrl, appCheck: assist.appCheck !== undefined } : undefined);
        return withEtag(req, html(200, body, deps, {}, csp));
      }
      }
    }
    }
  } catch (e) {
    deps.logError?.(`renderMenu ${req.path}`, e);
    return statePage("error", deps, { retryUrl: `/${req.path.replace(/^\/+/, "")}${req.query}` });
  }
  return statePage("not-found", deps);
}
