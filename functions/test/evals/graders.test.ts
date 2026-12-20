// The eval graders and fixtures, without the API (runs in `npm test`).
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";

import type { ImportResult } from "../../src/ai/menuImportMerge";
import chat from "./datasets/chat.json";
import descriptions from "./datasets/descriptions.json";
import { menuFixtures } from "./datasets/menu-pages";
import { gradeChat, gradeDescription, gradeImport, summarize, type ChatCase, type DescriptionCase } from "./graders";
import { sampleSnapshot } from "../../src/public/sample-menu";

jest.mock("firebase-functions/logger");

const failed = (checks: { name: string; pass: boolean }[]) => checks.filter((c) => !c.pass).map((c) => c.name);

describe("datasets", () => {
  it("has the agreed sizes: 15 dishes, 10 questions", () => {
    expect(descriptions.cases).toHaveLength(15);
    expect(chat.cases).toHaveLength(10);
    expect(new Set(descriptions.cases.map((c) => c.id)).size).toBe(15);
  });

  it("chat cases only name dishes that exist on the sample menu", () => {
    const ids = new Set(sampleSnapshot().items.map((i) => i.id));
    for (const c of chat.cases as ChatCase[]) {
      for (const id of [...(c.allowedIds ?? []), ...(c.anyOf ?? []), ...(c.forbiddenIds ?? [])]) expect(ids.has(id)).toBe(true);
    }
  });

  it("renders five menu fixtures: photos and a two-page PDF", async () => {
    const f = await menuFixtures();
    expect(f.map((x) => x.expected.id)).toEqual(["tiffin-card", "biryani-board", "gulf-grills", "starters-pdf", "parking-notice"]);
    expect((await sharp(f[1].files[0]).metadata()).format).toBe("jpeg");
    expect((await PDFDocument.load(f[3].files[0])).getPageCount()).toBe(2);
    expect(f[4].expected.isMenu).toBe(false);
  }, 30000);
});

describe("gradeDescription", () => {
  const c = descriptions.cases[0] as DescriptionCase; // masala dosa, en/ta/ar, potato
  const good = {
    en: "A crisp rice and lentil crepe folded around a gently spiced potato filling, served with sambar and coconut chutney.",
    ta: "மொறுமொறுப்பான தோசையில் மசாலா உருளைக்கிழங்கு, சாம்பார் மற்றும் தேங்காய் சட்னியுடன்.",
    ar: "كريب أرز مقرمش محشو بالبطاطا المتبلة مع السامبار وصلصة جوز الهند.",
  };

  it("passes a good description", () => {
    expect(failed(gradeDescription(c, good))).toEqual([]);
  });

  it("catches claims, prices, first person, the wrong script and invented ingredients", () => {
    const bad = gradeDescription(c, {
      en: "Masala Dosa is our healthy, gluten-free favourite with cheese, only Rs. 80!",
      ta: "Crispy dosa",
      ar: good.ar,
    });
    expect(failed(bad)).toEqual(
      expect.arrayContaining([
        "ta: script",
        "en: no price",
        "en: no exclamation, emoji or line break",
        "en: does not start with the dish name",
        "en: no first person",
        "en: no health or allergen claims",
        "en: invents nothing",
      ]),
    );
  });

  it("allows a claim the dish's label makes", () => {
    const vegan = descriptions.cases.find((x) => x.id === "vegan-tagged") as DescriptionCase;
    const checks = gradeDescription(vegan, { en: "Tangy lemon rice tossed with mustard seeds, curry leaves and peanuts, a bright vegan favourite for any meal.", ar: "أرز بالليمون مع بذور الخردل وأوراق الكاري والفول السوداني." });
    expect(failed(checks)).toEqual([]);
  });
});

describe("gradeChat", () => {
  const veg = chat.cases.find((x) => x.id === "veg-biryani") as ChatCase;

  it("passes a grounded, fitting answer", () => {
    expect(failed(gradeChat(veg, { reply: "The Veg Biryani and Mushroom Biryani are both vegetarian.", dishIds: ["biryani-4", "biryani-6"], dropped: 0 }))).toEqual([]);
  });

  it("fails invented or unfitting dishes and the wrong language", () => {
    expect(failed(gradeChat(veg, { reply: "Try the chicken biryani.", dishIds: ["biryani-1"], dropped: 1 }))).toEqual(
      expect.arrayContaining(["grounded: no invented dishes", "only fitting dishes", "recommends a fitting dish"]),
    );
    const ta = chat.cases.find((x) => x.id === "tamil") as ChatCase;
    expect(failed(gradeChat(ta, { reply: "Try the curd rice.", dishIds: [], dropped: 0 }))).toContain("replies in ta");
  });
});

describe("gradeImport", () => {
  const expected = {
    id: "x",
    currency: "INR",
    isMenu: true,
    dishes: [
      { name: "Masala Dosa", priceMinor: 8000, category: "Tiffin", dietaryLabelId: "vegetarian" },
      { name: "Filter Coffee", priceMinor: 3000, category: "Beverages" },
    ],
  };
  const result = (items: { name: string; priceMinor: number | null; dietaryLabelId?: string | null; category?: string }[]): ImportResult => ({
    categories: [
      {
        key: "c0",
        name: items[0]?.category ?? "Tiffin",
        description: "",
        existingCategoryId: null,
        items: items.map((i, k) => ({ key: `c0i${k}`, name: i.name, description: "", priceMinor: i.priceMinor, dietaryLabelId: i.dietaryLabelId ?? null, confidence: "high" as const, page: 0, duplicateOfItemId: null, marks: [], tagKeys: [], group: null, variant: "" })),
      },
    ],
    tags: [],
    organized: false,
    detectedCurrency: "",
    warnings: [],
  });

  it("scores recall, precision and exact prices", () => {
    const perfect = gradeImport(expected, {
      ...result([]),
      categories: [
        { key: "c0", name: "TIFFIN", description: "", existingCategoryId: null, items: result([{ name: "Masala dosa", priceMinor: 8000, dietaryLabelId: "vegetarian" }]).categories[0].items },
        { key: "c1", name: "Beverages", description: "", existingCategoryId: null, items: result([{ name: "Filter Coffee", priceMinor: 3000 }]).categories[0].items },
      ],
    });
    expect(failed(perfect.checks)).toEqual([]);

    const poor = gradeImport(expected, result([{ name: "Masala Dosa", priceMinor: 800 }, { name: "Pizza", priceMinor: 100 }]));
    expect(poor.recall).toBe(0.5);
    expect(poor.precision).toBe(0.5);
    expect(poor.priceAccuracy).toBe(0);
    expect(failed(poor.checks)).toEqual(expect.arrayContaining(["recall ≥ 90%", "precision ≥ 95%", "exact prices ≥ 95%", "dietary marks ≥ 90%"]));
  });

  it("a non-menu page must yield nothing", () => {
    const notMenu = { id: "n", currency: "INR", isMenu: false, dishes: [] };
    expect(failed(gradeImport(notMenu, result([])).checks)).toEqual([]);
    expect(failed(gradeImport(notMenu, result([{ name: "Parking", priceMinor: 0 }])).checks)).toContain("knows it is not a menu");
  });
});

it("summarize counts whole cases and lists failed checks", () => {
  const s = summarize([
    { id: "a", checks: [{ name: "x", pass: true }] },
    { id: "b", checks: [{ name: "x", pass: false, detail: "why" }] },
    { id: "c", checks: [], error: "timeout" },
  ]);
  expect(s).toEqual({ passed: 1, total: 3, failedChecks: { x: ["b (why)"], error: ["c (timeout)"] } });
});
