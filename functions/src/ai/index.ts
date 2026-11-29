/**
 * Cloud Functions for the AI features (M14). Only these functions bind the
 * `ANTHROPIC_API_KEY` secret.
 *
 * App Check: every AI function refuses calls without a valid token when
 * `ENFORCE_APP_CHECK=true` (prod) or `AI_ENFORCE_APP_CHECK=true` (turn it on
 * for the AI functions alone, for example in dev once debug tokens exist).
 */
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import * as logger from "firebase-functions/logger";
import { onDocumentUpdated } from "firebase-functions/v2/firestore";
import { onCall } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";

import { anthropicApiKey } from "./claudeClient";
import * as descriptions from "./descriptions";
import * as menuImport from "./menuImport";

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

/** Whether the AI functions enforce App Check. */
export function aiEnforceAppCheck(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ENFORCE_APP_CHECK === "true" || env.AI_ENFORCE_APP_CHECK === "true";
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
