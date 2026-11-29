// Writes functions/.secret.local for the Functions emulator (M14).
//
// Functions that bind a Secret Manager secret (ANTHROPIC_API_KEY) make the
// emulator ask Secret Manager for it on every worker start. A demo project
// has no Secret Manager, so each start waits for a 403 and triggers run late.
// The emulator reads overrides from .secret.local instead. The value is a
// placeholder, never a real key: emulator tests replace the Claude client
// with a fake. The file is git-ignored; an existing file is left alone, so a
// developer may put a real dev key there to try the features locally.
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("../.secret.local", import.meta.url));
if (!existsSync(file)) {
  writeFileSync(file, "ANTHROPIC_API_KEY=emulator-placeholder-not-a-key\n", "utf8");
  console.log("wrote functions/.secret.local (placeholder)");
}
