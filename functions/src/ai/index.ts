/**
 * Cloud Functions for the AI features (M14). Only these functions bind the
 * `ANTHROPIC_API_KEY` secret.
 *
 * App Check: every AI function refuses calls without a valid token when
 * `ENFORCE_APP_CHECK=true` (prod) or `AI_ENFORCE_APP_CHECK=true` (turn it on
 * for the AI functions alone, for example in dev once debug tokens exist).
 */
import { getAppCheck } from "firebase-admin/app-check";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import * as logger from "firebase-functions/logger";
import { defineSecret } from "firebase-functions/params";
import { onDocumentUpdated, onDocumentWritten } from "firebase-functions/v2/firestore";
import { onCall, onRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";

import { menuBaseUrl } from "../public/serve";
import { handleAssistRequest } from "./assistant";
import { anthropicApiKey } from "./claudeClient";
import { aiEnforceAppCheck } from "./config";
import * as aiAdmin from "./admin";
import * as descriptions from "./descriptions";
import * as dishImages from "./dishImages";
import * as menuImport from "./menuImport";

/**
 * Key for hashing customer IP addresses in the chat rate limits (any long
 * random string; `firebase functions:secrets:set AI_RATE_LIMIT_KEY`). A
 * secret, so the stored hashes can't be reversed by trying every address.
 */
export const aiRateLimitKey = defineSecret("AI_RATE_LIMIT_KEY");

/** The emulator scripts set this placeholder (scripts/write-emulator-secrets.mjs). */
const PLACEHOLDER_KEY = /^emulator-placeholder/;

/** Import files in the default bucket (real or emulator). */
export function storageImportStore(): menuImport.ImportStore {
  const bucket = () => getStorage().bucket();
  return {
    stat: async (path) => {
      const [exists] = await bucket().file(path).exists();
      if (!exists) return null;
      const [meta] = await bucket().file(path).getMetadata();
      return { size: Number(meta.size ?? 0) };
    },
    read: async (path) => (await bucket().file(path).download())[0],
    deletePrefix: async (prefix) => {
      await bucket().deleteFiles({ prefix, force: true });
    },
  };
}


/** Illustration files in the default bucket (M15). */
export function storageIllustrationStore(): dishImages.IllustrationStore {
  const bucket = () => getStorage().bucket();
  return {
    read: async (path) => (await bucket().file(path).download())[0],
    write: async (path, data, { contentType, metadata }) => {
      await bucket().file(path).save(data, { resumable: false, contentType, metadata: { contentType, cacheControl: "private, max-age=0", metadata } });
    },
  };
}

const callable = (timeoutSeconds: number) => ({
  secrets: [anthropicApiKey],
  enforceAppCheck: aiEnforceAppCheck(),
  timeoutSeconds,
  memory: "512MiB" as const,
});

/** Callable: a draft description of one dish in en/ta/ar (Feature 1). */
export const generateDishDescriptions = onCall(callable(120), async (request) =>
  descriptions.generateDishDescriptions(getFirestore(), request.auth, request.data));

/** Callable: drafts for many dishes; over 20 go to the Message Batches API (Feature 1). */
export const generateDescriptionsForMenu = onCall(callable(300), async (request) =>
  descriptions.generateDescriptionsForMenu(getFirestore(), request.auth, request.data));

/** Callable: approve (optionally edited) or discard a draft description (Feature 1). No Claude call. */
export const reviewDishDescription = onCall(
  { enforceAppCheck: aiEnforceAppCheck() },
  async (request) => descriptions.reviewDishDescription(getFirestore(), request.auth, request.data),
);

/** Schedule: checks open Message Batches every 5 minutes and writes the drafts when they end. */
export const pollAiBatches = onSchedule(
  { schedule: "every 5 minutes", secrets: [anthropicApiKey], timeoutSeconds: 540, memory: "512MiB", retryCount: 0 },
  async () => {
    await descriptions.pollAllBatches(getFirestore());
  },
);

/** Callable: a new menu import to upload photos or a PDF to (Feature 3). */
export const startMenuImport = onCall({ enforceAppCheck: aiEnforceAppCheck() }, async (request) =>
  menuImport.startMenuImport(getFirestore(), request.auth, request.data));

/** Callable: the files are uploaded; queue the import (Feature 3). */
export const processMenuImport = onCall({ enforceAppCheck: aiEnforceAppCheck() }, async (request) =>
  menuImport.processMenuImport(getFirestore(), request.auth, request.data, { store: storageImportStore() }));

/** Callable: writes the reviewed dishes within the plan limits (Feature 3). */
export const commitMenuImport = onCall({ enforceAppCheck: aiEnforceAppCheck(), timeoutSeconds: 120 }, async (request) =>
  menuImport.commitMenuImport(getFirestore(), request.auth, request.data));

/** Callable: drops an import and its files (Feature 3). */
export const discardMenuImport = onCall({ enforceAppCheck: aiEnforceAppCheck() }, async (request) =>
  menuImport.discardMenuImport(getFirestore(), request.auth, request.data, { store: storageImportStore() }));

/**
 * Trigger: reads a queued import with Claude (Feature 3). With the
 * emulator placeholder key it does nothing, so emulator tests drive
 * `runMenuImport` themselves with a fake client.
 */
export const onMenuImportQueued = onDocumentUpdated(
  { document: "restaurants/{rid}/menuImports/{importId}", secrets: [anthropicApiKey], timeoutSeconds: 540, memory: "1GiB" },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after;
    if (!after || before?.status === "queued" || after.get("status") !== "queued") return;
    if (PLACEHOLDER_KEY.test(anthropicApiKey.value())) {
      logger.warn("ai.menuImport.skipped: no API key in this environment", { importId: event.params.importId });
      return;
    }
    await menuImport.runMenuImport(getFirestore(), after.ref, { store: storageImportStore() });
  },
);

/** Callable: queues a Claude-drawn illustration for each dish (M15). */
export const generateDishImages = onCall({ enforceAppCheck: aiEnforceAppCheck() }, async (request) =>
  dishImages.generateDishImages(getFirestore(), request.auth, request.data));

/** Callable: approve (becomes the dish image) or discard an illustration (M15). No Claude call. */
export const reviewDishImage = onCall({ enforceAppCheck: aiEnforceAppCheck() }, async (request) =>
  dishImages.reviewDishImage(getFirestore(), request.auth, request.data, { store: storageIllustrationStore() }));

/**
 * Trigger: draws one queued dish illustration (M15). One run per dish, so a
 * long menu never hits the timeout. Skipped with the emulator placeholder key.
 */
export const onAiImageQueued = onDocumentWritten(
  { document: "restaurants/{rid}/aiImages/{itemId}", secrets: [anthropicApiKey], timeoutSeconds: 300, memory: "1GiB", maxInstances: 10 },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after;
    if (!after?.exists || before?.status === "queued" || after.get("status") !== "queued") return;
    if (PLACEHOLDER_KEY.test(anthropicApiKey.value())) {
      logger.warn("ai.images.skipped: no API key in this environment", { itemId: event.params.itemId });
      return;
    }
    await dishImages.drawDishImage(getFirestore(), after.ref, { store: storageIllustrationStore() });
  },
);

/** Origins the chat accepts: the menu site (and the emulator Hosting). */
function chatOrigins(): string[] {
  const base = menuBaseUrl();
  return process.env.FUNCTIONS_EMULATOR === "true" ? [base, base.replace("127.0.0.1", "localhost")] : [base];
}

/**
 * HTTPS: "Help me choose" on the public menu (Feature 2), `POST
 * /{slug}/assist` through the menu site's Hosting rewrite. Public (customers
 * are not signed in), so it checks App Check itself, consuming each
 * limited-use token, and rate-limits by session and IP.
 */
export const menuAssistant = onRequest(
  { secrets: [anthropicApiKey, aiRateLimitKey], timeoutSeconds: 30, memory: "512MiB", maxInstances: 20, concurrency: 40, invoker: "public" },
  async (req, res) => {
    const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
    const headers: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
    const out = await handleAssistRequest(
      getFirestore(),
      { method: req.method, path: req.path, headers, body: req.rawBody, ip: forwarded || req.ip || "" },
      {
        enforceAppCheck: aiEnforceAppCheck(),
        verifyAppCheck: async (token) => !(await getAppCheck().verifyToken(token, { consume: true })).alreadyConsumed,
        allowedOrigins: chatOrigins(),
        ipKey: aiRateLimitKey.value(),
      },
    ).catch((error: unknown) => {
      logger.error("ai.chat.error", { error: error instanceof Error ? error.message : String(error) });
      return { status: 500, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: "{\"error\":\"internal\"}" };
    });
    res.status(out.status).set(out.headers).send(out.body);
  },
);

/** Callable (admin): per-restaurant AI overrides, with a reason, audited. */
export const setAiOverrides = onCall({ enforceAppCheck: aiEnforceAppCheck() }, async (request) =>
  aiAdmin.setAiOverrides(getFirestore(), request.auth, request.data));

/** Callable (admin): one restaurant's AI settings and 30 days of usage. */
export const adminGetRestaurantAi = onCall({ enforceAppCheck: aiEnforceAppCheck() }, async (request) =>
  aiAdmin.adminGetRestaurantAi(getFirestore(), request.auth, request.data));

/** Callable (admin): platform AI usage and estimated cost. */
export const adminAiUsage = onCall({ enforceAppCheck: aiEnforceAppCheck(), memory: "512MiB", timeoutSeconds: 120 }, async (request) =>
  aiAdmin.adminAiUsage(getFirestore(), request.auth, request.data));
