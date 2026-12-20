/**
 * Menu import, pure part (M14, Feature 3): prices to integer minor units,
 * dietary guesses to platform labels, and the pages merged into one list
 * for review, with duplicates and existing dishes marked. No Firestore here,
 * so every rule is unit-tested.
 */
import { MENU_LIMITS } from "../menu/schemas";
import { currencyDigits } from "../public/format";
import type { DietaryGuess, ImportedPage } from "./prompts/menuImport";

/** Most dishes one import offers for review. */
export const MAX_IMPORT_ITEMS = 500;
/** Most categories one import offers. */
export const MAX_IMPORT_CATEGORIES = 60;

/**
 * A price as the model returned it ("249", "12.5") in integer minor units
 * of `currency` (BR-019: never a float). Null when it is empty, not plain
 * digits, has more decimals than the currency or is out of range.
 */
export function priceToMinor(price: string, currency: string): number | null {
  const m = /^(\d{1,9})(?:\.(\d{1,3}))?$/.exec(price.trim());
  if (!m) return null;
  const digits = currencyDigits(currency);
  const fraction = m[2] ?? "";
  if (fraction.length > digits) {
    // "249.00" for a 0-digit currency is still exact.
    if (!/^0+$/.test(fraction.slice(digits))) return null;
  }
  const frac = (fraction + "0".repeat(digits)).slice(0, digits);
  const minor = Number(m[1]) * 10 ** digits + (digits > 0 ? Number(frac) : 0);
  return Number.isSafeInteger(minor) && minor <= MENU_LIMITS.maxPriceMinor ? minor : null;
}

/** Lower case, letters and digits only (any script), for matching names. */
export function nameKey(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Platform dietary labels by the icon a guess maps to. */
export type LabelIdsByIcon = Partial<Record<Exclude<DietaryGuess, "unknown">, string>>;

export interface ReviewItem {
  key: string;
  name: string;
  description: string;
  /** Null when the price could not be read: the owner fills it in. */
  priceMinor: number | null;
  /** Null when unknown: the owner must choose before importing. */
  dietaryLabelId: string | null;
  confidence: "high" | "medium" | "low";
  /** Index of the page it came from. */
  page: number;
  /** A live dish with the same name already on the menu. */
  duplicateOfItemId: string | null;
  /** Labels printed next to the dish (M15), for the organise step. */
  marks: string[];
  /** Keys into `ImportResult.tags` (M15). */
  tagKeys: string[];
  /**
   * Rows made from the variants of one printed dish (Half/Full, Veg/Chicken)
   * share a group key; null for a dish without variants.
   */
  group: string | null;
  /** The variant label ("Veg", "Half"), or empty. */
  variant: string;
}

/** A tag the import proposes (M15): an existing platform or restaurant tag, or a new restaurant tag. */
export interface ReviewTag {
  key: string;
  name: string;
  /** Null for a new restaurant tag, created only when the owner confirms. */
  existingTagId: string | null;
  /** True for a platform tag (`itemTags`). */
  platform: boolean;
}

export interface ReviewCategory {
  key: string;
  name: string;
  description: string;
  /** A live category with the same name: the dishes go there. */
  existingCategoryId: string | null;
  items: ReviewItem[];
}

export interface ImportResult {
  categories: ReviewCategory[];
  /** Tags used by `items[].tagKeys` (M15; empty before the organise step). */
  tags: ReviewTag[];
  /** True when the organise step regrouped the dishes (M15). */
  organized: boolean;
  /** Currency symbols or codes printed on the pages. */
  detectedCurrency: string;
  warnings: string[];
}

export interface MergeContext {
  currency: string;
  labels: LabelIdsByIcon;
  existingCategories: { id: string; name: string }[];
  existingItems: { id: string; name: string }[];
  /** The name used for dishes before any heading. */
  untitledCategory: string;
}

function cut(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max).trimEnd();
}

/**
 * Merges the pages into one review list:
 *
 * - categories with the same name (any case, spacing or punctuation) are
 *   one category; dishes before any heading on a page continue the last
 *   category of the page before, or go to `untitledCategory`;
 * - each variant becomes its own dish, "Name (Half)" (Phase 2 has real
 *   variants), with its own dietary mark when it has one, so veg and
 *   non-veg versions of a dish become two dishes with their own prices;
 * - the same dish at the same price is kept once;
 * - dishes and categories already on the menu are matched by name: the
 *   dish is marked a duplicate, the category is reused;
 * - names, descriptions and counts are cut to the menu limits, with a
 *   warning.
 *
 * @param pages Validated model output per page (null for a page that failed).
 * @param ctx Currency, labels and the current menu.
 * @return What the owner reviews.
 */
export function mergePages(pages: (ImportedPage | null)[], ctx: MergeContext): ImportResult {
  const warnings = new Set<string>();
  const byKey = new Map<string, ReviewCategory>();
  const order: ReviewCategory[] = [];
  const seen = new Map<string, Set<string>>();
  const existingCats = new Map(ctx.existingCategories.map((c) => [nameKey(c.name), c.id]));
  const existingItems = new Map(ctx.existingItems.map((i) => [nameKey(i.name), i.id]));
  const currencies = new Set<string>();
  let itemCount = 0;
  let groupCount = 0;
  let last: ReviewCategory | null = null;

  const categoryFor = (rawName: string, description: string): ReviewCategory | null => {
    const name = cut(rawName, MENU_LIMITS.categoryName) || ctx.untitledCategory;
    const key = nameKey(name) || nameKey(ctx.untitledCategory);
    let cat = byKey.get(key);
    if (!cat) {
      if (order.length >= MAX_IMPORT_CATEGORIES) {
        warnings.add("too-many-categories");
        return null;
      }
      cat = {
        key: `c${order.length}`,
        name,
        description: cut(description, MENU_LIMITS.categoryDescription),
        existingCategoryId: existingCats.get(key) ?? null,
        items: [],
      };
      byKey.set(key, cat);
      order.push(cat);
      seen.set(cat.key, new Set());
    }
    return cat;
  };

  pages.forEach((page, p) => {
    if (!page) {
      warnings.add(`page-failed:${p + 1}`);
      return;
    }
    if (!page.isMenu) {
      warnings.add(`not-a-menu:${p + 1}`);
      return;
    }
    if (page.currency) currencies.add(page.currency);
    page.categories.forEach((c, ci) => {
      const continues = ci === 0 && c.name.trim() === "" && last !== null;
      const cat = continues ? last : categoryFor(c.name, c.description);
      if (!cat) return;
      last = cat;
      for (const item of c.items) {
        // A variant's own dietary mark wins (Veg / Chicken versions of one
        // dish); a size variant takes the dish's.
        const rows = item.variants.length > 0
          ? item.variants.map((v) => ({
              name: `${item.name} (${v.label})`,
              price: v.price,
              dietary: v.dietary === "unknown" ? item.dietary : v.dietary,
              variant: cut(v.label, 40),
            }))
          : [{ name: item.name, price: item.price, dietary: item.dietary, variant: "" }];
        const group = rows.length > 1 ? `g${groupCount++}` : null;
        for (const row of rows) {
          if (itemCount >= MAX_IMPORT_ITEMS) {
            warnings.add("too-many-items");
            return;
          }
          const name = cut(row.name, MENU_LIMITS.itemName);
          if (name.length < row.name.trim().length) warnings.add("name-shortened");
          const priceMinor = priceToMinor(row.price, ctx.currency);
          const dedupe = `${nameKey(name)}|${priceMinor ?? ""}`;
          const keys = seen.get(cat.key)!;
          if (!nameKey(name) || keys.has(dedupe)) continue;
          keys.add(dedupe);
          const description = cut(item.description, MENU_LIMITS.itemDescription);
          if (description.length < item.description.trim().length) warnings.add("description-shortened");
          cat.items.push({
            key: `${cat.key}i${cat.items.length}`,
            name,
            description,
            priceMinor,
            dietaryLabelId: row.dietary === "unknown" ? null : (ctx.labels[row.dietary] ?? null),
            confidence: priceMinor === null && row.price.trim() !== "" ? "low" : item.confidence,
            page: p,
            duplicateOfItemId: existingItems.get(nameKey(name)) ?? null,
            marks: item.marks.map((m) => cut(m, 40)).filter((m) => m !== "").slice(0, 5),
            tagKeys: [],
            group,
            variant: row.variant,
          });
          itemCount++;
        }
      }
    });
  });

  return {
    categories: order.filter((c) => c.items.length > 0),
    tags: [],
    organized: false,
    detectedCurrency: [...currencies].join(", ").slice(0, 40),
    warnings: [...warnings],
  };
}

/** Dietary label ids by icon, from `dietaryLabels` (retired ones skipped). */
export function labelIdsByIcon(labels: { id: string; data: Record<string, unknown> }[]): LabelIdsByIcon {
  const out: LabelIdsByIcon = {};
  const sorted = [...labels].sort((a, b) => (Number(a.data.sort) || 0) - (Number(b.data.sort) || 0));
  for (const l of sorted) {
    if (l.data.retired === true) continue;
    const icon = l.data.icon;
    if ((icon === "veg" || icon === "nonVeg" || icon === "egg" || icon === "vegan") && !out[icon]) out[icon] = l.id;
  }
  return out;
}
