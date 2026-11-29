// Writes functions/.secret.local for the Functions emulator (M14).
//
// Functions that bind a Secret Manager secret (ANTHROPIC_API_KEY,
// AI_RATE_LIMIT_KEY) make the emulator ask Secret Manager for it on every
// worker start. A demo project has no Secret Manager, so each start waits for
// a 403 and triggers run late. The emulator reads overrides from
// .secret.local instead. The values are placeholders, never real keys:
// emulator tests replace the Claude client with a fake. The file is
// git-ignored. Keys already in it are left alone, so a developer may put a
// real dev key there to try the features locally; missing ones are added.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PLACEHOLDERS = {
  ANTHROPIC_API_KEY: "emulator-placeholder-not-a-key",
  AI_RATE_LIMIT_KEY: "emulator-placeholder-rate-limit-key",
};

const file = fileURLToPath(new URL("../.secret.local", import.meta.url));
const current = existsSync(file) ? readFileSync(file, "utf8") : "";
const missing = Object.entries(PLACEHOLDERS).filter(([k]) => !new RegExp(`^${k}=`, "m").test(current));
if (missing.length > 0) {
  const lines = missing.map(([k, v]) => `${k}=${v}`).join("\n");
  writeFileSync(file, `${current}${current && !current.endsWith("\n") ? "\n" : ""}${lines}\n`, "utf8");
  console.log(`functions/.secret.local: added ${missing.map(([k]) => k).join(", ")} (placeholders)`);
}
