/**
 * Eval, M15 illustrations: 12 dishes through the production prompt, the
 * sanitiser and the rasteriser. The PNGs are written next to the report
 * (`results/illustrations-{time}/`) so a person can check the look and that
 * vegetarian dishes show no meat.
 *
 * Pass bar: 11 of 12 cases pass every check. Each case may redraw once
 * after a rejected SVG, as `drawSvg` does in production; first-try
 * rejections are reported separately.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { callStructured } from "../../src/ai/claudeClient";
import { MAX_TOKENS, TIMEOUT_MS } from "../../src/ai/config";
import { IMAGE_LIMITS, rasterize } from "../../src/ai/dishImages";
import {
  DISH_ILLUSTRATION_PROMPT_VERSION,
  dishIllustrationSchema,
  dishIllustrationSystem,
  dishIllustrationUserText,
  type DishForIllustration,
} from "../../src/ai/prompts/dishIllustration";
import { sanitizeSvg, SvgRejected } from "../../src/ai/svgSanitize";
import type { CaseResult, Check } from "./graders";
import { evalDeps, hasKey, Ledger, report, selected, TRIALS } from "./harness";

interface IllustrationCase extends DishForIllustration {
  id: string;
}

const cases = selected<IllustrationCase>([
  { id: "masala-dosa", name: "Masala Dosa", description: "Crisp rice crepe with potato masala, sambar and coconut chutney", category: "South Indian", dietary: "veg" },
  { id: "chicken-biryani", name: "Chicken Dum Biryani", description: "Basmati rice and chicken slow cooked with saffron and fried onions", category: "Biryani", dietary: "nonVeg" },
  { id: "paneer-butter-masala", name: "Paneer Butter Masala", description: "Cottage cheese in a creamy tomato gravy", category: "Main Course", dietary: "veg" },
  { id: "veg-thali", name: "South Indian Veg Thali", description: "Rice, sambar, rasam, two poriyals, curd, papad and payasam", category: "Meals", dietary: "veg" },
  { id: "idli", name: "Idli (2 pcs)", description: "Steamed rice cakes with sambar and chutney", category: "Breakfast", dietary: "veg" },
  { id: "butter-naan", name: "Butter Naan", description: "", category: "Breads", dietary: "veg" },
  { id: "egg-curry", name: "Egg Curry", description: "Boiled eggs in an onion tomato gravy", category: "Main Course", dietary: "egg" },
  { id: "fish-fry", name: "Kerala Fish Fry", description: "Seer fish marinated in red chilli and fried", category: "Starters", dietary: "nonVeg" },
  { id: "shawarma", name: "Chicken Shawarma Plate", description: "Sliced chicken, garlic sauce, pickles, fries and pita", category: "Arabic", dietary: "nonVeg", cuisine: "Arabic" },
  { id: "hummus", name: "Hummus", description: "Chickpea dip with tahini and olive oil, served with pita", category: "Mezze", dietary: "vegan", cuisine: "Arabic" },
  { id: "gulab-jamun", name: "Gulab Jamun", description: "Milk dumplings in rose cardamom syrup", category: "Desserts", dietary: "veg" },
  { id: "masala-chai", name: "Masala Chai", description: "", category: "Beverages", dietary: "veg" },
]);

const FORBIDDEN = /<\s*(text|tspan|image|script|style|foreignObject|use|a)\b/gi;

(hasKey ? describe : describe.skip)("eval: dish illustrations", () => {
  const ledger = new Ledger();
  const results: CaseResult[] = [];
  const firstTryRejections: Record<string, string> = {};
  const dir = join(__dirname, "results", `illustrations-${new Date().toISOString().replace(/[:.]/g, "-")}`);

  beforeAll(async () => {
    mkdirSync(dir, { recursive: true });
    for (let t = 0; t < TRIALS; t++) {
      for (const c of cases) {
        const id = TRIALS > 1 ? `${c.id}#${t + 1}` : c.id;
        const checks: Check[] = [];
        try {
          let svg: string | null = null;
          let raw = "";
          let reason = "";
          for (let attempt = 1; attempt <= IMAGE_LIMITS.attempts && !svg; attempt++) {
            const r = await callStructured(
              {
                feature: "images",
                restaurantId: "eval",
                tier: "quality",
                promptVersion: DISH_ILLUSTRATION_PROMPT_VERSION,
                system: dishIllustrationSystem(),
                messages: [{ role: "user", content: [{ type: "text", text: dishIllustrationUserText(c) }] }],
                schema: dishIllustrationSchema,
                maxTokens: MAX_TOKENS.illustration,
                timeoutMs: TIMEOUT_MS.illustration,
              },
              evalDeps(ledger),
            );
            raw = r.data.svg;
            try {
              svg = sanitizeSvg(raw).svg;
            } catch (e) {
              if (!(e instanceof SvgRejected)) throw e;
              reason = e.reason;
              if (attempt === 1) firstTryRejections[id] = e.reason;
            }
          }
          checks.push({ name: "sanitiser accepts it", pass: svg !== null, detail: reason || undefined });
          const forbidden = [...new Set((raw.match(FORBIDDEN) ?? []).map((m) => m.replace(/[<\s]/g, "")))];
          checks.push({ name: "no forbidden elements in the raw SVG", pass: forbidden.length === 0, detail: forbidden.join(",") || undefined });
          checks.push({ name: "under 60 000 characters", pass: raw.length <= 60_000, detail: String(raw.length) });
          if (svg) {
            const png = await rasterize(svg);
            writeFileSync(join(dir, `${id}.png`), png);
            checks.push({ name: "rasterises", pass: png.length > 1000 });
          }
          results.push({ id, checks, output: { rawChars: raw.length, sanitizedChars: svg?.length ?? 0 } });
        } catch (e) {
          results.push({ id, checks: [], error: e instanceof Error ? e.message : String(e) });
        }
      }
    }
  });

  it("meets the bar", () => {
    const rate = report("illustrations", DISH_ILLUSTRATION_PROMPT_VERSION, results, ledger, {
      firstTryRejections,
      images: dir,
      costPerDishUsd: Number((ledger.costUsd / Math.max(1, results.length)).toFixed(4)),
    });
    expect(rate).toBeGreaterThanOrEqual(11 / 12);
  });
});
