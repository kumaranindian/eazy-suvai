// M14, Feature 3: menu import. The import document is written only by
// Functions; the owner uploads files only while it is `uploading`.
import { after, before, beforeEach, describe, it } from "node:test";

import { assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc } from "firebase/firestore";
import { deleteObject, getBytes, ref, uploadBytes } from "firebase/storage";

import { adminClaims, createEnv, mfaAdminClaims, ownerClaims } from "./helpers.js";

const RID = "rest_1";
const OTHER = "rest_2";
const MB = 1024 * 1024;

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
    await setDoc(doc(db, `restaurants/${RID}/menuImports/open`), { status: "uploading" });
    await setDoc(doc(db, `restaurants/${RID}/menuImports/sent`), { status: "queued" });
    await uploadBytes(ref(ctx.storage(), `restaurants/${RID}/menu-imports/sent/page1.jpg`), new Uint8Array(10), { contentType: "image/jpeg" });
  });
});

const ownerDb = (uid = "u1", rid = RID) => env.authenticatedContext(uid, ownerClaims(rid)).firestore();
const ownerStorage = (uid = "u1", rid = RID) => env.authenticatedContext(uid, ownerClaims(rid)).storage();
const file = (importId, name = "page1.jpg") => `restaurants/${RID}/menu-imports/${importId}/${name}`;
const put = (s, p, bytes = 1024, contentType = "image/jpeg") => uploadBytes(ref(s, p), new Uint8Array(bytes), { contentType });

describe("menuImports documents", () => {
  it("the owner and MFA admins read; nobody writes", async () => {
    for (const db of [ownerDb(), env.authenticatedContext("a1", mfaAdminClaims).firestore()]) {
      await assertSucceeds(getDoc(doc(db, `restaurants/${RID}/menuImports/open`)));
      await assertFails(setDoc(doc(db, `restaurants/${RID}/menuImports/new`), { status: "uploading" }));
      await assertFails(updateDoc(doc(db, `restaurants/${RID}/menuImports/open`), { status: "queued" }));
    }
    for (const db of [ownerDb("u2", OTHER), env.authenticatedContext("a1", adminClaims).firestore(), env.unauthenticatedContext().firestore()]) {
      await assertFails(getDoc(doc(db, `restaurants/${RID}/menuImports/open`)));
    }
  });
});

describe("menu-imports files", () => {
  it("the owner uploads photos and PDFs to an uploading import", async () => {
    const s = ownerStorage();
    await assertSucceeds(put(s, file("open", "page1.jpg")));
    await assertSucceeds(put(s, file("open", "menu.pdf"), 2 * MB, "application/pdf"));
    await assertSucceeds(put(s, file("open", "p2.webp"), 1024, "image/webp"));
  });

  it("not after it was sent, not without an import, not too big, not other types or names", async () => {
    const s = ownerStorage();
    await assertFails(put(s, file("sent", "page2.jpg")));
    await assertFails(put(s, file("nope", "page1.jpg")));
    await assertFails(put(s, file("open", "big.jpg"), 10 * MB + 1));
    await assertFails(put(s, file("open", "x.gif"), 100, "image/gif"));
    await assertFails(put(s, file("open", "x.jpg"), 100, "text/html"));
    await assertFails(put(s, file("open", "a b.jpg")));
  });

  it("other owners and strangers cannot upload or read; the owner reads but never deletes", async () => {
    await assertFails(put(ownerStorage("u2", OTHER), file("open")));
    await assertFails(put(env.unauthenticatedContext().storage(), file("open")));
    await assertFails(getBytes(ref(ownerStorage("u2", OTHER), file("sent"))));
    await assertSucceeds(getBytes(ref(ownerStorage(), file("sent"))));
    await assertSucceeds(getBytes(ref(env.authenticatedContext("a1", mfaAdminClaims).storage(), file("sent"))));
    await assertFails(deleteObject(ref(ownerStorage(), file("sent"))));
    await assertFails(put(ownerStorage(), file("sent")));
  });
});
