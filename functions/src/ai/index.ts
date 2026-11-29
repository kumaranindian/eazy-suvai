/**
 * Cloud Functions for the AI features (M14). Only these functions bind the
 * `ANTHROPIC_API_KEY` secret.
 *
 * App Check: every AI function refuses calls without a valid token when
 * `ENFORCE_APP_CHECK=true` (prod) or `AI_ENFORCE_APP_CHECK=true` (turn it on
 * for the AI functions alone, for example in dev once debug tokens exist).
 */
import { getFirestore } from "firebase-admin/firestore";
import { onCall } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";

import { anthropicApiKey } from "./claudeClient";
import * as descriptions from "./descriptions";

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
