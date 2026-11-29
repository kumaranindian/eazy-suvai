// M14: AI features. Everything AI writes goes through Functions; owners of
// an active restaurant and TOTP admins read their restaurant's AI documents;
// nobody writes them, and owners cannot set AI fields on the root or items.
import { after, before, beforeEach, describe, it } from "node:test";

import { assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";

import { adminClaims, createEnv, mfaAdminClaims, ownerClaims } from "./helpers.js";

const RID = "rest_1";
const OTHER = "rest_2";
const PATHS = [
  `restaurants/${RID}/aiDescriptions/i1`,
  `restaurants/${RID}/translations/i1`,
  `restaurants/${RID}/aiBatches/b1`,
  `restaurants/${RID}/aiUsageDaily/2026-11-28`,
];
const CLOSED = ["aiUsage/e1", "aiRateLimits/k1"];

let env;
before(async () => {
  env = await createEnv();
});
after(async () => {
  await env?.cleanup();
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const [rid, uid, status] of [[RID, "u1", "active"], [OTHER, "u2", "active"], ["susp", "u3", "suspended"]]) {
      await setDoc(doc(db, `restaurants/${rid}`), { name: "R", ownerUid: uid, status, planId: "pro" });
    }
    await setDoc(doc(db, "restaurants/susp/aiDescriptions/i1"), { en: "x", status: "draft" });
    await setDoc(doc(db, `restaurants/${RID}/items/i1`), { name: "Dosa", description: "", deletedAt: null, updatedAt: new Date() });
    for (const p of PATHS) await setDoc(doc(db, p), { status: "draft" });
    for (const p of CLOSED) await setDoc(doc(db, p), { restaurantId: RID });
  });
});

const owner = (uid = "u1", rid = RID, extra = {}) =>
  env.authenticatedContext(uid, { ...ownerClaims(rid), ...extra }).firestore();
const mfaAdmin = () => env.authenticatedContext("admin1", mfaAdminClaims).firestore();

describe("AI documents", () => {
  it("the owner and MFA admins read them, one by one and as a list", async () => {
    for (const db of [owner(), mfaAdmin()]) {
      for (const p of PATHS) await assertSucceeds(getDoc(doc(db, p)));
      await assertSucceeds(getDocs(collection(db, `restaurants/${RID}/aiDescriptions`)));
      await assertSucceeds(getDocs(collection(db, `restaurants/${RID}/translations`)));
    }
  });

  it("other owners, unverified or suspended owners, admins without MFA and strangers cannot", async () => {
    for (const db of [
      owner("u2", OTHER),
      owner("u1", RID, { email_verified: false }),
      env.authenticatedContext("admin1", adminClaims).firestore(),
      env.authenticatedContext("stranger").firestore(),
      env.unauthenticatedContext().firestore(),
    ]) {
      for (const p of PATHS) await assertFails(getDoc(doc(db, p)));
    }
    await assertFails(getDoc(doc(owner("u3", "susp"), "restaurants/susp/aiDescriptions/i1")));
  });

  it("no client creates, changes or deletes them", async () => {
    for (const db of [owner(), mfaAdmin()]) {
      for (const p of PATHS) {
        await assertFails(setDoc(doc(db, p), { status: "approved" }));
        await assertFails(updateDoc(doc(db, p), { status: "approved" }));
        await assertFails(deleteDoc(doc(db, p)));
      }
      await assertFails(setDoc(doc(db, `restaurants/${RID}/translations/i2`), { description: { ta: "x" } }));
    }
  });

  it("the global usage log and rate limits are closed to everyone", async () => {
    for (const db of [owner(), mfaAdmin()]) {
      for (const p of CLOSED) {
        await assertFails(getDoc(doc(db, p)));
        await assertFails(setDoc(doc(db, p), { count: 0 }));
      }
    }
  });

  it("owners cannot turn AI on or raise quotas on the restaurant root", async () => {
    const db = owner();
    await assertFails(updateDoc(doc(db, `restaurants/${RID}`), { aiOverrides: { descriptions: true } }));
    await assertFails(updateDoc(doc(db, `restaurants/${RID}`), { "planFeatures.aiDailyDescriptions": 100000 }));
  });

  it("owners still edit the English description directly, and nothing else AI-related on items", async () => {
    const db = owner();
    await assertSucceeds(updateDoc(doc(db, `restaurants/${RID}/items/i1`), { description: "Crisp.", updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db, `restaurants/${RID}/items/i1`), { i18n: { ta: "x" }, updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db, `restaurants/${RID}/items/i1`), { aiStatus: "approved", updatedAt: serverTimestamp() }));
  });
});
