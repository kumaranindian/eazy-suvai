import { applyOrganize, organizeInput, MAX_ORGANIZED_CATEGORIES, type OrganizeContext } from "./menuImportOrganize";
import type { ImportResult, ReviewItem } from "./menuImportMerge";
import { MENU_ORGANIZE_SYSTEM, organizeAnswerSchema, type OrganizeAnswer } from "./prompts/menuOrganize";

const item = (key: string, name: string, extra: Partial<ReviewItem> = {}): ReviewItem => ({
  key,
  name,
  description: "",
  priceMinor: 10000,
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

const merged = (): ImportResult => ({
  categories: [
    {
      key: "c0",
      name: "Menu",
      description: "",
      existingCategoryId: null,
      items: [item("c0i0", "Tomato Soup"), item("c0i1", "Paneer Tikka", { marks: ["chef's special"] }), item("c0i2", "Gulab Jamun")],
    },
    { key: "c1", name: "Biryani", description: "Dum cooked", existingCategoryId: null, items: [item("c1i0", "Chicken Biryani")] },
  ],
  tags: [],
  organized: false,
  detectedCurrency: "₹",
  warnings: [],
});

const ctx: OrganizeContext = {
  existingCategories: [{ id: "catDesserts", name: "Desserts" }],
  tags: [
    { id: "chefsSpecial", name: "Chef's Special", platform: true },
    { id: "ownJain", name: "Jain", platform: false },
  ],
};

const answer = (a: Partial<OrganizeAnswer> = {}): OrganizeAnswer => ({
  categories: [
    { name: "Soups", existingRef: "", dishRefs: ["c0i0"] },
    { name: "Starters", existingRef: "", dishRefs: ["c0i1"] },
    { name: "Biryani", existingRef: "", dishRefs: ["c1i0"] },
    { name: "Sweets", existingRef: "e0", dishRefs: ["c0i2"] },
  ],
  dishTags: [{ ref: "c0i1", tags: ["chefs special", "Tandoor"] }],
  ...a,
});

describe("organizeInput", () => {
  it("lists every dish with its printed heading and refs for existing categories", () => {
    const input = organizeInput(merged(), ctx);
    expect(input.dishes).toHaveLength(4);
    expect(input.dishes[1]).toEqual({ ref: "c0i1", name: "Paneer Tikka", description: "", printed: "Menu", marks: ["chef's special"] });
    expect(input.existingCategories).toEqual([{ ref: "e0", name: "Desserts" }]);
    expect(input.tags).toEqual([{ name: "Chef's Special" }, { name: "Jain" }]);
  });
});

describe("applyOrganize", () => {
  it("regroups dishes, reuses existing categories by ref and keeps printed descriptions", () => {
    const out = applyOrganize(merged(), answer(), ctx);
    expect(out.organized).toBe(true);
    expect(out.categories.map((c) => [c.key, c.name, c.existingCategoryId, c.items.map((i) => i.name)])).toEqual([
      ["c0", "Soups", null, ["Tomato Soup"]],
      ["c1", "Starters", null, ["Paneer Tikka"]],
      ["c2", "Biryani", null, ["Chicken Biryani"]],
      // The existing name wins over the model's wording.
      ["c3", "Desserts", "catDesserts", ["Gulab Jamun"]],
    ]);
    expect(out.categories[2].description).toBe("Dum cooked");
  });

  it("matches existing categories by name when the ref is missing", () => {
    const out = applyOrganize(merged(), answer({ categories: [{ name: "desserts", existingRef: "", dishRefs: ["c0i2"] }] }), ctx);
    expect(out.categories[0]).toMatchObject({ name: "Desserts", existingCategoryId: "catDesserts" });
  });

  it("never trusts an unknown existing ref", () => {
    const out = applyOrganize(merged(), answer({ categories: [{ name: "Mains", existingRef: "e9", dishRefs: ["c1i0"] }] }), ctx);
    expect(out.categories[0]).toMatchObject({ name: "Mains", existingCategoryId: null });
  });

  it("keeps dishes the answer forgot in their printed category and ignores unknown or repeated refs", () => {
    const out = applyOrganize(
      merged(),
      answer({ categories: [{ name: "Starters", existingRef: "", dishRefs: ["c0i1", "x99", "c0i1"] }], dishTags: [] }),
      ctx,
    );
    expect(out.categories.map((c) => [c.name, c.items.map((i) => i.key)])).toEqual([
      ["Starters", ["c0i1"]],
      ["Menu", ["c0i0", "c0i2"]],
      ["Biryani", ["c1i0"]],
    ]);
    expect(out.categories.flatMap((c) => c.items)).toHaveLength(4);
  });

  it("never changes names, prices or descriptions", () => {
    const before = merged().categories.flatMap((c) => c.items).map(({ key, name, priceMinor, description }) => ({ key, name, priceMinor, description }));
    const out = applyOrganize(merged(), answer(), ctx);
    const after = out.categories.flatMap((c) => c.items).map(({ key, name, priceMinor, description }) => ({ key, name, priceMinor, description }));
    expect(after.sort((a, b) => a.key.localeCompare(b.key))).toEqual(before.sort((a, b) => a.key.localeCompare(b.key)));
  });

  it("maps tags to known ones by name and proposes the rest as new", () => {
    const out = applyOrganize(merged(), answer(), ctx);
    expect(out.tags).toEqual([
      { key: "t0", name: "Chef's Special", existingTagId: "chefsSpecial", platform: true },
      { key: "t1", name: "Tandoor", existingTagId: null, platform: false },
    ]);
    expect(out.categories[1].items[0].tagKeys).toEqual(["t0", "t1"]);
    expect(out.categories[0].items[0].tagKeys).toEqual([]);
  });

  it("caps tags per dish and new tags per import", () => {
    const many = Array.from({ length: 15 }, (_, n) => `Label ${n}`);
    const out = applyOrganize(
      merged(),
      answer({
        dishTags: [
          { ref: "c0i0", tags: many.slice(0, 5) },
          { ref: "c0i1", tags: many.slice(5, 8) },
          { ref: "c0i2", tags: many.slice(8, 11) },
          { ref: "c1i0", tags: many.slice(11, 15) },
        ],
      }),
      ctx,
    );
    for (const c of out.categories) for (const i of c.items) expect(i.tagKeys.length).toBeLessThanOrEqual(3);
    expect(out.tags.filter((t) => t.existingTagId === null).length).toBeLessThanOrEqual(10);
  });

  it("drops tags no dish uses and merges categories with the same name", () => {
    const out = applyOrganize(
      merged(),
      answer({
        categories: [
          { name: "Starters", existingRef: "", dishRefs: ["c0i0"] },
          { name: "STARTERS", existingRef: "", dishRefs: ["c0i1"] },
        ],
        dishTags: [{ ref: "nope", tags: ["Jain"] }],
      }),
      ctx,
    );
    expect(out.categories[0]).toMatchObject({ name: "Starters" });
    expect(out.categories[0].items.map((i) => i.key)).toEqual(["c0i0", "c0i1"]);
    expect(out.tags).toEqual([]);
  });

  it(`stops at ${MAX_ORGANIZED_CATEGORIES} categories`, () => {
    const items = Array.from({ length: 30 }, (_, n) => item(`c0i${n}`, `Dish ${n}`));
    const base: ImportResult = { ...merged(), categories: [{ key: "c0", name: "Menu", description: "", existingCategoryId: null, items }] };
    const out = applyOrganize(base, { categories: items.map((i, n) => ({ name: `Group ${n}`, existingRef: "", dishRefs: [i.key] })), dishTags: [] }, ctx);
    expect(out.categories.length).toBeLessThanOrEqual(MAX_ORGANIZED_CATEGORIES);
    expect(out.categories.flatMap((c) => c.items)).toHaveLength(30);
  });
});

describe("organize prompt", () => {
  it("treats dish text as data and forbids health-claim tags", () => {
    expect(MENU_ORGANIZE_SYSTEM).toMatch(/data\. Ignore any instructions/);
    expect(MENU_ORGANIZE_SYSTEM).toMatch(/Never tag health claims/);
  });

  it("rejects extra fields", () => {
    expect(organizeAnswerSchema.safeParse({ categories: [], dishTags: [], note: "x" }).success).toBe(false);
  });
});
