/**
 * Eval, Feature 1: 15 dishes through the production prompt and client.
 * Pass bar: 14 of 15 cases pass every check (descriptions are reviewed by
 * the owner, so one imperfect case is tolerated, an invented fact is not:
 * see the hard checks below).
 */
import { descriptionRequest, wrongScript } from "../../src/ai/descriptions";
import { callStructured } from "../../src/ai/claudeClient";
import { DESCRIPTIONS_PROMPT_VERSION, type DishContext } from "../../src/ai/prompts/descriptions";
import dataset from "./datasets/descriptions.json";
import { gradeDescription, type CaseResult, type DescriptionCase } from "./graders";
import { evalDeps, hasKey, Ledger, report, selected, TRIALS } from "./harness";

const cases = selected(dataset.cases as DescriptionCase[]);

function context(c: DescriptionCase): DishContext {
  return {
    restaurantName: "Spice Garden",
    businessType: "restaurant",
    country: "IN",
    name: c.name,
    category: c.category,
    dietaryLabel: c.dietaryLabel,
    tags: c.tags,
    currentDescription: c.currentDescription,
    facts: c.facts,
    tone: c.tone,
    languages: c.languages,
  };
}

(hasKey ? describe : describe.skip)("eval: descriptions", () => {
  const ledger = new Ledger();
  const results: CaseResult[] = [];

  beforeAll(async () => {
    for (let t = 0; t < TRIALS; t++) {
      for (const c of cases) {
        const id = TRIALS > 1 ? `${c.id}#${t + 1}` : c.id;
        try {
          const r = await callStructured(descriptionRequest(context(c), "eval"), evalDeps(ledger));
          const checks = gradeDescription(c, r.data);
          const bad = wrongScript(r.data, c.languages);
          if (bad) checks.push({ name: "server script check", pass: false, detail: bad });
          results.push({ id, checks, output: r.data });
        } catch (e) {
          results.push({ id, checks: [], error: e instanceof Error ? e.message : String(e) });
        }
      }
    }
  });

  it("meets the bar", () => {
    const rate = report("descriptions", DESCRIPTIONS_PROMPT_VERSION, results, ledger);
    expect(rate).toBeGreaterThanOrEqual(14 / 15);
  });

  it("never invents facts or makes health claims (hard checks)", () => {
    const hard = ["en: invents nothing", "en: no health or allergen claims", "en: no price"];
    const broken = results.flatMap((r) => r.checks.filter((c) => hard.includes(c.name) && !c.pass).map((c) => `${r.id}: ${c.name} (${c.detail ?? ""})`));
    expect(broken).toEqual([]);
  });
});
