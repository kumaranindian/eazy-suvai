/**
 * Eval, Feature 3: the five generated menu pages (and any real photos in
 * `menu-photos/`) through the production page preparation, prompt, client
 * and merge. Pass bar: every fixture passes every check; prices must be
 * exact (a wrong price is worse than a missing one, which the owner sees).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { callStructured } from "../../src/ai/claudeClient";
import { MAX_TOKENS, TIMEOUT_MS } from "../../src/ai/config";
import { preparePages } from "../../src/ai/menuImport";
import { mergePages } from "../../src/ai/menuImportMerge";
import { importedPageSchema, MENU_IMPORT_PROMPT_VERSION, menuImportSystem, menuImportUserText, type ImportedPage } from "../../src/ai/prompts/menuImport";
import { menuFixtures, type MenuFixture } from "./datasets/menu-pages";
import { gradeImport, type CaseResult, type ExpectedMenu } from "./graders";
import { evalDeps, hasKey, Ledger, report, selected, TRIALS } from "./harness";

const LABELS = { veg: "vegetarian", nonVeg: "non-vegetarian", egg: "contains-egg", vegan: "vegan" } as const;

/** Real photos dropped into `menu-photos/` with their `.expected.json`. */
function realPhotos(): MenuFixture[] {
  const dir = join(__dirname, "menu-photos");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".expected.json"))
    .map((f) => {
      const base = f.replace(/\.expected\.json$/, "");
      const files = readdirSync(dir)
        .filter((g) => g.startsWith(`${base}.`) && !g.endsWith(".json"))
        .sort()
        .map((g) => readFileSync(join(dir, g)));
      return { expected: { ...(JSON.parse(readFileSync(join(dir, f), "utf8")) as ExpectedMenu), id: base }, files };
    });
}

(hasKey ? describe : describe.skip)("eval: menu import", () => {
  const ledger = new Ledger();
  const results: CaseResult[] = [];
  const scores: Record<string, unknown> = {};

  beforeAll(async () => {
    const fixtures = [...(await menuFixtures()), ...realPhotos()];
    for (let t = 0; t < TRIALS; t++) {
      for (const f of fixtures.filter((x) => selected([x.expected]).length > 0)) {
        const id = TRIALS > 1 ? `${f.expected.id}#${t + 1}` : f.expected.id;
        try {
          const prepared = await preparePages(f.files);
          const pages: (ImportedPage | null)[] = [];
          for (const [index, page] of prepared.pages.entries()) {
            const r = await callStructured(
              {
                feature: "menuImport",
                restaurantId: "eval",
                tier: "quality",
                promptVersion: MENU_IMPORT_PROMPT_VERSION,
                system: menuImportSystem(),
                messages: [{ role: "user", content: [page.block, { type: "text", text: menuImportUserText({ index, total: prepared.pages.length }) }] }],
                schema: importedPageSchema,
                maxTokens: MAX_TOKENS.menuPage,
                timeoutMs: TIMEOUT_MS.vision,
              },
              evalDeps(ledger),
            ).catch(() => null);
            pages.push(r ? r.data : null);
          }
          const merged = mergePages(pages, { currency: f.expected.currency, labels: LABELS, existingCategories: [], existingItems: [], untitledCategory: "Menu" });
          const score = gradeImport(f.expected, merged);
          scores[id] = { recall: score.recall, precision: score.precision, priceAccuracy: score.priceAccuracy, dietaryAccuracy: score.dietaryAccuracy };
          results.push({ id, checks: score.checks, output: merged });
        } catch (e) {
          results.push({ id, checks: [], error: e instanceof Error ? e.message : String(e) });
        }
      }
    }
  });

  it("meets the bar", () => {
    const rate = report("menu-import", MENU_IMPORT_PROMPT_VERSION, results, ledger, { scores });
    expect(rate).toBe(1);
  });
});
