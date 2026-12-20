// M15: restaurant tags, dish illustrations and their progress. All written
// by Functions only; the owner and MFA admins read, other tenants never.
import { after, before, beforeEach, describe, it } from "node:test";

import { assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from "firebase/firestore";
import { getBytes, ref, uploadBytes } from "firebase/storage";

import { adminClaims, createEnv, mfaAdminClaims, ownerClaims } from "./helpers.js";

const RID = "rest_1";
const OTHER = "rest_2";

let env;
before(async () => {
  env = await createEnv();
});
after(async () => {
  await env?.cleanup();
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const [rid, uid] of [[RID, "u1"], [OTHER, "u2"]]) {
      await setDoc(doc(db, `restaurants/${rid}`), { name: "R", ownerUid: uid, status: "active" });
    }
    await setDoc(doc(db, `restaurants/${RID}/tags/t1`), { name: "Jain", nameKey: "jain", color: "#7B1FA2", sequence: 1000, deletedAt: null });
    await setDoc(doc(db, `restaurants/${RID}/aiImages/i1`), { status: "draft", path: `restaurants/${RID}/ai-images/i1/a.png` });
    await setDoc(doc(db, `restaurants/${RID}/aiImageJobs/j1`), { status: "running", counts: { total: 1, done: 0, failed: 0 } });
    await uploadBytes(ref(ctx.storage(), `restaurants/${RID}/ai-images/i1/a.png`), new Uint8Array(10), { contentType: "image/png" });
  });
});

const ownerCtx = (uid = "u1", rid = RID) => env.authenticatedContext(uid, ownerClaims(rid));
const readers = () => [ownerCtx(), env.authenticatedContext("a1", mfaAdminClaims)];
const outsiders = () => [ownerCtx("u2", OTHER), env.authenticatedContext("a1", adminClaims), env.unauthenticatedContext()];

for (const [label, path, change] of [
  ["tags", `restaurants/${RID}/tags/t1`, { name: "Kids", updatedAt: new Date() }],
  ["aiImages", `restaurants/${RID}/aiImages/i1`, { status: "approved" }],
  ["aiImageJobs", `restaurants/${RID}/aiImageJobs/j1`, { status: "done" }],
]) {
  describe(`${label} documents`, () => {
    it("the owner and MFA admins read; nobody writes", async () => {
      for (const ctx of readers()) {
        const db = ctx.firestore();
        await assertSucceeds(getDoc(doc(db, path)));
        await assertFails(updateDoc(doc(db, path), change));
        await assertFails(setDoc(doc(db, `${path}-new`), change));
        await assertFails(deleteDoc(doc(db, path)));
      }
    });

    it("other restaurants, TOTP-less admins and guests cannot read", async () => {
      for (const ctx of outsiders()) await assertFails(getDoc(doc(ctx.firestore(), path)));
    });
  });
}

describe("ai-images files", () => {
  const file = `restaurants/${RID}/ai-images/i1/a.png`;

  it("the owner and MFA admins view a draft; nobody uploads", async () => {
    for (const ctx of readers()) {
      await assertSucceeds(getBytes(ref(ctx.storage(), file)));
      await assertFails(uploadBytes(ref(ctx.storage(), `restaurants/${RID}/ai-images/i1/b.png`), new Uint8Array(10), { contentType: "image/png" }));
    }
  });

  it("other restaurants cannot view", async () => {
    for (const ctx of outsiders()) await assertFails(getBytes(ref(ctx.storage(), file)));
  });
});

describe("items with restaurant tags", () => {
  it("the owner can set an item's tagIds to restaurant tag ids", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "dietaryLabels/veg"), { name: "Veg", icon: "veg" });
      await setDoc(doc(ctx.firestore(), `restaurants/${RID}/items/i1`), { name: "Dal", tagIds: [], deletedAt: null, dietaryLabelId: "veg" });
    });
    const db = ownerCtx().firestore();
    const { serverTimestamp } = await import("firebase/firestore");
    await assertSucceeds(updateDoc(doc(db, `restaurants/${RID}/items/i1`), { tagIds: ["t1"], updatedAt: serverTimestamp() }));
  });
});
