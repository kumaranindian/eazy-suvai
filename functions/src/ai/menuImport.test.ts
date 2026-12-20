import { PDFDocument } from "pdf-lib";
import sharp from "sharp";

import { appErrorCodeOf } from "../lib/errors";
import { buildParams } from "./claudeClient";
import { prepareImage, preparePages, sniffImportFile, splitPdf } from "./menuImport";
import { labelIdsByIcon, mergePages, nameKey, priceToMinor, MAX_IMPORT_ITEMS, type MergeContext } from "./menuImportMerge";
import { importedPageSchema, menuImportSystem, type ImportedItem, type ImportedPage } from "./prompts/menuImport";

jest.mock("firebase-functions/logger");

const item = (name: string, price = "100", extra: Partial<ImportedItem> = {}): ImportedItem => ({
  name,
  description: "",
  price,
  variants: [],
  marks: [],
  dietary: "veg",
  confidence: "high",
  ...extra,
});

const page = (categories: ImportedPage["categories"], extra: Partial<ImportedPage> = {}): ImportedPage => ({
  isMenu: true,
  currency: "₹",
  categories,
  ...extra,
});

const ctx = (extra: Partial<MergeContext> = {}): MergeContext => ({
  currency: "INR",
  labels: { veg: "vegetarian", nonVeg: "non-vegetarian", egg: "contains-egg", vegan: "vegan" },
  existingCategories: [],
  existingItems: [],
  untitledCategory: "Menu",
  ...extra,
});

describe("priceToMinor", () => {
  it("converts plain decimal strings to integer minor units", () => {
    expect(priceToMinor("249", "INR")).toBe(24900);
    expect(priceToMinor("12.5", "INR")).toBe(1250);
    expect(priceToMinor("12.50", "AED")).toBe(1250);
    expect(priceToMinor("1.250", "KWD")).toBe(1250);
    expect(priceToMinor("500", "JPY")).toBe(500);
    expect(priceToMinor("500.00", "JPY")).toBe(500);
  });

  it("refuses anything that is not exact", () => {
    for (const bad of ["", "₹249", "1,250", "12.345", "abc", "-5", "1e3", "12.5.0"]) expect(priceToMinor(bad, "INR")).toBeNull();
    expect(priceToMinor("500.5", "JPY")).toBeNull();
    expect(priceToMinor("99999999999", "INR")).toBeNull();
  });
});

describe("mergePages", () => {
  it("merges categories by name across pages and continues an untitled start", () => {
    const r = mergePages(
      [
        page([{ name: "Starters", description: "", items: [item("Paneer Tikka", "249")] }]),
        page([
          { name: "", description: "", items: [item("Gobi 65", "199")] },
          { name: "STARTERS ", description: "", items: [item("Veg Roll", "149")] },
          { name: "Biryani", description: "", items: [item("Chicken Biryani", "299", { dietary: "nonVeg" })] },
        ]),
      ],
      ctx(),
    );
    expect(r.categories.map((c) => [c.name, c.items.map((i) => i.name)])).toEqual([
      ["Starters", ["Paneer Tikka", "Gobi 65", "Veg Roll"]],
      ["Biryani", ["Chicken Biryani"]],
    ]);
    expect(r.categories[1].items[0]).toMatchObject({ priceMinor: 29900, dietaryLabelId: "non-vegetarian", page: 1 });
    expect(r.detectedCurrency).toBe("₹");
  });

  it("dishes before any heading on the first page go to the untitled category", () => {
    const r = mergePages([page([{ name: "", description: "", items: [item("Tea", "20")] }])], ctx());
    expect(r.categories[0].name).toBe("Menu");
  });

  it("makes each variant its own dish and keeps the same dish at the same price once", () => {
    const r = mergePages(
      [
        page([
          {
            name: "Biryani",
            description: "",
            items: [
              item("Chicken Biryani", "", {
                dietary: "nonVeg",
                variants: [
                  { label: "Half", price: "180", dietary: "unknown" },
                  { label: "Full", price: "320", dietary: "unknown" },
                ],
              }),
              item("chicken  biryani (half)", "180"),
              item("Mutton Biryani", "380"),
              item("Mutton Biryani", "420"),
            ],
          },
        ]),
      ],
      ctx(),
    );
    expect(r.categories[0].items.map((i) => [i.name, i.priceMinor])).toEqual([
      ["Chicken Biryani (Half)", 18000],
      ["Chicken Biryani (Full)", 32000],
      ["Mutton Biryani", 38000],
      ["Mutton Biryani", 42000],
    ]);
    // Size variants keep the dish's mark and share a group.
    const [half, full, single] = r.categories[0].items;
    expect([half.dietaryLabelId, full.dietaryLabelId]).toEqual(["non-vegetarian", "non-vegetarian"]);
    expect(half.group).not.toBeNull();
    expect(full.group).toBe(half.group);
    expect([half.variant, full.variant, single.variant]).toEqual(["Half", "Full", ""]);
    expect(single.group).toBeNull();
  });

  it("splits veg and non-veg versions of one dish into two dishes with their own price and mark", () => {
    const r = mergePages(
      [
        page([
          {
            name: "Rice",
            description: "",
            items: [
              item("Fried Rice", "", {
                dietary: "unknown",
                variants: [
                  { label: "Veg", price: "120", dietary: "veg" },
                  { label: "Egg", price: "135", dietary: "egg" },
                  { label: "Chicken", price: "150", dietary: "nonVeg" },
                ],
              }),
              item("Noodles", "", {
                dietary: "unknown",
                variants: [
                  { label: "Veg", price: "110", dietary: "veg" },
                  { label: "Chicken", price: "140", dietary: "nonVeg" },
                ],
              }),
            ],
          },
        ]),
      ],
      ctx(),
    );
    const items = r.categories[0].items;
    expect(items.map((i) => [i.name, i.priceMinor, i.dietaryLabelId])).toEqual([
      ["Fried Rice (Veg)", 12000, "vegetarian"],
      ["Fried Rice (Egg)", 13500, "contains-egg"],
      ["Fried Rice (Chicken)", 15000, "non-vegetarian"],
      ["Noodles (Veg)", 11000, "vegetarian"],
      ["Noodles (Chicken)", 14000, "non-vegetarian"],
    ]);
    expect(new Set(items.slice(0, 3).map((i) => i.group)).size).toBe(1);
    expect(items[3].group).not.toBe(items[0].group);
  });

  it("marks dishes and categories already on the menu", () => {
    const r = mergePages(
      [page([{ name: "Starters", description: "", items: [item("Paneer tikka"), item("New dish")] }])],
      ctx({ existingCategories: [{ id: "c1", name: "starters" }], existingItems: [{ id: "i1", name: "Paneer Tikka" }] }),
    );
    expect(r.categories[0].existingCategoryId).toBe("c1");
    expect(r.categories[0].items.map((i) => i.duplicateOfItemId)).toEqual(["i1", null]);
  });

  it("unknown dietary and unreadable prices are left for the owner; unreadable prices are low confidence", () => {
    const r = mergePages([page([{ name: "A", description: "", items: [item("X", "1,2,3", { dietary: "unknown" }), item("Y", "")] }])], ctx());
    expect(r.categories[0].items.map((i) => [i.priceMinor, i.dietaryLabelId, i.confidence])).toEqual([
      [null, null, "low"],
      [null, "vegetarian", "high"],
    ]);
  });

  it("cuts to the menu limits and reports pages it could not use", () => {
    const long = "x".repeat(200);
    const r = mergePages(
      [
        page([{ name: long, description: long.repeat(2), items: [item(long, "1", { description: long.repeat(4) })] }]),
        null,
        page([], { isMenu: false }),
      ],
      ctx(),
    );
    expect(r.categories[0].name).toHaveLength(60);
    expect(r.categories[0].description).toHaveLength(250);
    expect(r.categories[0].items[0].name).toHaveLength(80);
    expect(r.categories[0].items[0].description).toHaveLength(500);
    expect(r.warnings).toEqual(expect.arrayContaining(["name-shortened", "description-shortened", "page-failed:2", "not-a-menu:3"]));
  });

  it("stops at the item limit", () => {
    const many = Array.from({ length: 200 }, (_, i) => item(`Dish ${i}`, String(i + 1)));
    const pages = [0, 1, 2].map((p) => page([{ name: `Cat ${p}`, description: "", items: many.map((m) => ({ ...m, name: `${m.name}-${p}` })) }]));
    const r = mergePages(pages, ctx());
    expect(r.categories.reduce((n, c) => n + c.items.length, 0)).toBe(MAX_IMPORT_ITEMS);
    expect(r.warnings).toContain("too-many-items");
  });

  it("matches names in any script", () => {
    expect(nameKey("  Masala  Dosa! ")).toBe("masaladosa");
    expect(nameKey("மசாலா தோசை")).toBe(nameKey("மசாலா  தோசை"));
  });

  it("maps label icons, skipping retired ones", () => {
    expect(
      labelIdsByIcon([
        { id: "old-veg", data: { icon: "veg", retired: true, sort: 1 } },
        { id: "vegetarian", data: { icon: "veg", sort: 10 } },
        { id: "non-vegetarian", data: { icon: "nonVeg", sort: 20 } },
      ]),
    ).toEqual({ veg: "vegetarian", nonVeg: "non-vegetarian" });
  });
});

describe("files", () => {
  it("knows files by their bytes", async () => {
    const jpeg = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).jpeg().toBuffer();
    expect(sniffImportFile(jpeg)).toBe("jpeg");
    expect(sniffImportFile(Buffer.from("%PDF-1.7\n"))).toBe("pdf");
    expect(sniffImportFile(Buffer.from("hello"))).toBeNull();
  });

  it("scales photos to 2048 px JPEG and keeps small ones as they are", async () => {
    const big = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: "#eee" } }).png().toBuffer();
    const meta = await sharp(await prepareImage(big)).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", 2048, 1536]);
    const small = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#eee" } }).webp().toBuffer();
    expect((await sharp(await prepareImage(small)).metadata()).width).toBe(800);
  });

  it("splits a PDF into pages and refuses one over the limit", async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 3; i++) doc.addPage([300, 400]);
    const pdf = Buffer.from(await doc.save());
    const pages = await splitPdf(pdf, 5);
    expect(pages).toHaveLength(3);
    expect((await PDFDocument.load(pages[0])).getPageCount()).toBe(1);
    let code: string | undefined;
    try {
      await splitPdf(pdf, 2);
    } catch (e) {
      code = appErrorCodeOf(e);
    }
    expect(code).toBe("invalid-input");
  });

  it("builds page blocks in order and skips unreadable files", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    doc.addPage();
    const jpeg = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#fff" } }).jpeg().toBuffer();
    const r = await preparePages([jpeg, Buffer.from("not a menu"), Buffer.from(await doc.save())]);
    expect(r.pages.map((p) => [p.file, p.block.type])).toEqual([[0, "image"], [2, "document"], [2, "document"]]);
    expect(r.warnings).toEqual(["file-unreadable:2"]);
  });
});

describe("prompt", () => {
  it("the page schema converts to a JSON schema", () => {
    const params = buildParams(
      { feature: "menuImport", restaurantId: "r", tier: "quality", promptVersion: "v", system: menuImportSystem(), messages: [{ role: "user", content: "x" }], schema: importedPageSchema, maxTokens: 16000, timeoutMs: 1 },
      {},
    );
    const schema = (params.output_config as { format: { schema: Record<string, unknown> } }).format.schema;
    expect(schema).toMatchObject({ type: "object", required: ["isMenu", "currency", "categories"] });
  });
});
