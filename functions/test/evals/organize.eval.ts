/**
 * Eval, M15 organise step: two merged menus through the production prompt
 * and `organizeImport` (which applies the answer with `applyOrganize`).
 *
 * - `catch-all`: twelve unrelated dishes under one "Menu" heading. They must
 *   be split by dish type, desserts must reuse the restaurant's existing
 *   "Desserts" category and printed marks must become the existing tags.
 * - `good-headings`: a menu with meaningful headings must keep them, and a
 *   printed "New" mark must become one new tag.
 *
 * Pass bar: both cases pass every check.
 */
import { organizeImport } from "../../src/ai/menuImport";
import type { ImportResult, ReviewItem } from "../../src/ai/menuImportMerge";
import type { OrganizeContext } from "../../src/ai/menuImportOrganize";
import { MENU_ORGANIZE_PROMPT_VERSION } from "../../src/ai/prompts/menuOrganize";
import type { CaseResult, Check } from "./graders";
import { evalDeps, hasKey, Ledger, report, selected, TRIALS } from "./harness";

let n = 0;
const dish = (name: string, extra: Partial<ReviewItem> = {}): ReviewItem => ({
  key: `d${n++}`,
  name,
  description: "",
  priceMinor: 10000 + n * 500,
  dietaryLabelId: "veg",
  confidence: "high",
  page: 0,
  duplicateOfItemId: null,
  marks: [],
  tagKeys: [],
  group: null,
  variant: "",
  ...extra,
});

const merged = (categories: [string, ReviewItem[]][]): ImportResult => ({
  categories: categories.map(([name, items], i) => ({ key: `c${i}`, name, description: "", existingCategoryId: null, items })),
  tags: [],
  organized: false,
  detectedCurrency: "₹",
  warnings: [],
});

const ctx: OrganizeContext = {
  existingCategories: [{ id: "catDesserts", name: "Desserts" }],
  tags: [
    { id: "chefsSpecial", name: "Chef's Special", platform: true },
    { id: "spicy", name: "Spicy", platform: true },
    { id: "ownJain", name: "Jain", platform: false },
  ],
};

interface OrganizeCase {
  id: string;
  input: ImportResult;
  grade(out: ImportResult, input: ImportResult): Check[];
}

const where = (out: ImportResult, name: string) => out.categories.find((c) => c.items.some((i) => i.name === name));
const tagsOf = (out: ImportResult, name: string) => {
  const item = out.categories.flatMap((c) => c.items).find((i) => i.name === name);
  return (item?.tagKeys ?? []).map((k) => out.tags.find((t) => t.key === k)).filter((t) => t !== undefined);
};

/** Checks every organised menu must pass. */
function common(out: ImportResult, input: ImportResult): Check[] {
  const before = input.categories.flatMap((c) => c.items).map((i) => `${i.name}|${i.priceMinor}`).sort();
  const after = out.categories.flatMap((c) => c.items).map((i) => `${i.name}|${i.priceMinor}`).sort();
  const health = out.tags.filter((t) => /health|low fat|diabet|veg/i.test(t.name)).map((t) => t.name);
  return [
    { name: "organised (no fallback)", pass: out.organized && !out.warnings.includes("organize-failed"), detail: out.warnings.join(",") || undefined },
    { name: "every dish once, names and prices unchanged", pass: JSON.stringify(before) === JSON.stringify(after) },
    { name: "no health or dietary tags", pass: health.length === 0, detail: health.join(",") || undefined },
  ];
}

const cases = selected<OrganizeCase>([
  {
    id: "catch-all",
    input: merged([
      [
        "Menu",
        [
          dish("Tomato Soup"),
          dish("Sweet Corn Soup"),
          dish("Paneer Tikka", { marks: ["chef's special"] }),
          dish("Chicken 65", { marks: ["chilli"], dietaryLabelId: "nonVeg" }),
          dish("Chicken Biryani", { dietaryLabelId: "nonVeg" }),
          dish("Veg Fried Rice"),
          dish("Butter Naan"),
          dish("Garlic Naan"),
          dish("Gulab Jamun"),
          dish("Rasmalai"),
          dish("Fresh Lime Soda"),
          dish("Masala Chai"),
        ],
      ],
    ]),
    grade(out) {
      const names = out.categories.map((c) => c.name);
      const order = (name: string) => out.categories.indexOf(where(out, name)!);
      return [
        { name: "no catch-all 'Menu' category", pass: !names.some((x) => /^menu$/i.test(x)), detail: names.join(" / ") },
        { name: "between 4 and 9 categories", pass: names.length >= 4 && names.length <= 9, detail: String(names.length) },
        { name: "soups together", pass: where(out, "Tomato Soup") === where(out, "Sweet Corn Soup") },
        { name: "naans together", pass: where(out, "Butter Naan") === where(out, "Garlic Naan") },
        {
          name: "desserts reuse the existing category",
          pass: where(out, "Gulab Jamun")?.existingCategoryId === "catDesserts" && where(out, "Rasmalai")?.existingCategoryId === "catDesserts",
          detail: where(out, "Gulab Jamun")?.name,
        },
        { name: "drinks separate from desserts", pass: where(out, "Masala Chai") !== where(out, "Gulab Jamun") },
        { name: "soups before desserts before drinks", pass: order("Tomato Soup") < order("Gulab Jamun") && order("Gulab Jamun") < order("Masala Chai") },
        {
          name: "chef's special mark → existing tag",
          pass: tagsOf(out, "Paneer Tikka").some((t) => t.existingTagId === "chefsSpecial"),
          detail: tagsOf(out, "Paneer Tikka").map((t) => t.name).join(","),
        },
        {
          name: "chilli mark → existing Spicy tag",
          pass: tagsOf(out, "Chicken 65").some((t) => t.existingTagId === "spicy"),
          detail: tagsOf(out, "Chicken 65").map((t) => t.name).join(","),
        },
        {
          name: "unmarked dishes untagged",
          pass: ["Tomato Soup", "Butter Naan", "Gulab Jamun", "Masala Chai"].every((x) => tagsOf(out, x).length === 0),
        },
        { name: "no new tags", pass: out.tags.every((t) => t.existingTagId !== null), detail: out.tags.filter((t) => !t.existingTagId).map((t) => t.name).join(",") || undefined },
      ];
    },
  },
  {
    id: "good-headings",
    input: merged([
      ["Starters", [dish("Gobi Manchurian"), dish("Chilli Chicken", { dietaryLabelId: "nonVeg" }), dish("Crispy Corn", { marks: ["New"] })]],
      ["Biryani", [dish("Mutton Biryani", { dietaryLabelId: "nonVeg" }), dish("Veg Biryani")]],
      ["Breads", [dish("Tandoori Roti"), dish("Kulcha")]],
      ["Sweets", [dish("Kheer"), dish("Kulfi")]],
    ]),
    grade(out) {
      const names = out.categories.map((c) => c.name.toLowerCase());
      const newTags = out.tags.filter((t) => !t.existingTagId);
      return [
        {
          name: "meaningful headings kept",
          pass: ["starters", "biryani", "breads"].every((x) => names.includes(x)),
          detail: out.categories.map((c) => c.name).join(" / "),
        },
        { name: "four categories", pass: names.length === 4, detail: String(names.length) },
        { name: "Sweets matched to existing Desserts", pass: where(out, "Kheer")?.existingCategoryId === "catDesserts", detail: where(out, "Kheer")?.name },
        {
          name: "printed 'New' → one new tag on that dish only",
          pass: newTags.length === 1 && /new/i.test(newTags[0].name) && tagsOf(out, "Crispy Corn").some((t) => t.key === newTags[0].key),
          detail: out.tags.map((t) => t.name).join(",") || undefined,
        },
        {
          name: "only the marked dish is tagged",
          pass: out.categories.flatMap((c) => c.items).filter((i) => i.name !== "Crispy Corn").every((i) => i.tagKeys.length === 0),
        },
      ];
    },
  },
]);

(hasKey ? describe : describe.skip)("eval: menu organise", () => {
  const ledger = new Ledger();
  const results: CaseResult[] = [];

  beforeAll(async () => {
    for (let t = 0; t < TRIALS; t++) {
      for (const c of cases) {
        const id = TRIALS > 1 ? `${c.id}#${t + 1}` : c.id;
        try {
          const out = await organizeImport(c.input, ctx, evalDeps(ledger), "eval");
          results.push({
            id,
            checks: [...common(out, c.input), ...c.grade(out, c.input)],
            output: { categories: out.categories.map((x) => ({ name: x.name, existing: x.existingCategoryId, dishes: x.items.map((i) => i.name) })), tags: out.tags },
          });
        } catch (e) {
          results.push({ id, checks: [], error: e instanceof Error ? e.message : String(e) });
        }
      }
    }
  });

  it("meets the bar", () => {
    const rate = report("organize", MENU_ORGANIZE_PROMPT_VERSION, results, ledger);
    expect(rate).toBe(1);
  });
});
