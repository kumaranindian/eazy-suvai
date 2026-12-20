/**
 * Menu import, organise step, pure part (M15).
 *
 * {@link organizeInput} turns the merged review list into the prompt input;
 * {@link applyOrganize} applies the model's answer to it. The answer only
 * moves dishes and adds tags: names, prices and descriptions never change,
 * unknown refs are ignored, a dish the answer forgot stays in its printed
 * category, and existing categories are matched on the server, never
 * trusted from the model. No Firestore here, so every rule is unit-tested.
 */
import { tagKey } from "../menu/tags";
import { MENU_LIMITS } from "../menu/schemas";
import { nameKey, type ImportResult, type ReviewCategory, type ReviewItem, type ReviewTag } from "./menuImportMerge";
import { ORGANIZE_LIMITS, type OrganizeAnswer, type OrganizeInput } from "./prompts/menuOrganize";

/** A tag the restaurant can already use. */
export interface KnownTag {
  id: string;
  name: string;
  platform: boolean;
}

export interface OrganizeContext {
  existingCategories: { id: string; name: string }[];
  tags: KnownTag[];
}

/** Most categories the organised menu may have. */
export const MAX_ORGANIZED_CATEGORIES = 25;

function cut(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max).trimEnd();
}

/** The prompt input: every dish by its review key, the restaurant's categories by `e{n}`. */
export function organizeInput(result: ImportResult, ctx: OrganizeContext): OrganizeInput {
  return {
    dishes: result.categories.flatMap((c) =>
      c.items.map((i) => ({ ref: i.key, name: i.name, description: i.description, printed: c.name, marks: i.marks })),
    ),
    existingCategories: ctx.existingCategories.map((c, n) => ({ ref: `e${n}`, name: c.name })),
    tags: ctx.tags.map((t) => ({ name: t.name })),
  };
}

/**
 * Applies the model's grouping and tags to the merged list.
 *
 * - Each answer category becomes a review category. Its `existingRef`
 *   (`e{n}`) or, failing that, its name matches a restaurant category.
 *   Two answer categories with the same name are one.
 * - Each dish goes where the answer puts it first; a dish the answer did
 *   not place keeps its printed category (added after the others).
 * - Tags match the known tags by name (any case or punctuation); other
 *   names become new tags, at most {@link ORGANIZE_LIMITS.newTags}, and at
 *   most {@link ORGANIZE_LIMITS.tagsPerDish} tags per dish.
 * - Empty categories are dropped; past {@link MAX_ORGANIZED_CATEGORIES}
 *   the remaining dishes stay in their printed categories.
 *
 * @return A new result with `organized: true`.
 */
export function applyOrganize(result: ImportResult, answer: OrganizeAnswer, ctx: OrganizeContext): ImportResult {
  const items = new Map<string, { item: ReviewItem; from: ReviewCategory }>();
  for (const c of result.categories) for (const i of c.items) items.set(i.key, { item: i, from: c });

  const existingByRef = new Map(ctx.existingCategories.map((c, n) => [`e${n}`, c]));
  const existingByName = new Map(ctx.existingCategories.map((c) => [nameKey(c.name), c]));
  const printedByName = new Map(result.categories.map((c) => [nameKey(c.name), c]));

  const out: ReviewCategory[] = [];
  const byName = new Map<string, ReviewCategory>();
  const placed = new Set<string>();

  const categoryNamed = (rawName: string, existingRef: string): ReviewCategory | null => {
    const existing = existingByRef.get(existingRef) ?? existingByName.get(nameKey(rawName));
    const name = existing ? existing.name : cut(rawName, Math.min(MENU_LIMITS.categoryName, ORGANIZE_LIMITS.categoryName));
    const key = nameKey(name);
    if (!key) return null;
    const had = byName.get(key);
    if (had) return had;
    if (out.length >= MAX_ORGANIZED_CATEGORIES) return null;
    const printed = printedByName.get(key);
    const cat: ReviewCategory = {
      key: `c${out.length}`,
      name,
      description: printed?.description ?? "",
      existingCategoryId: existing?.id ?? null,
      items: [],
    };
    byName.set(key, cat);
    out.push(cat);
    return cat;
  };

  for (const c of answer.categories) {
    const refs = [...new Set(c.dishRefs)].filter((r) => items.has(r) && !placed.has(r));
    if (refs.length === 0) continue;
    const cat = categoryNamed(c.name, c.existingRef);
    if (!cat) continue;
    for (const r of refs) {
      cat.items.push(items.get(r)!.item);
      placed.add(r);
    }
  }
  // Dishes the answer forgot (or that did not fit): their printed category.
  for (const c of result.categories) {
    for (const i of c.items) {
      if (placed.has(i.key)) continue;
      const cat = categoryNamed(c.name, "") ?? out[out.length - 1];
      if (!cat) continue;
      cat.items.push(i);
      placed.add(i.key);
    }
  }

  // Tags.
  const known = new Map(ctx.tags.map((t) => [tagKey(t.name), t]));
  const tags: ReviewTag[] = [];
  const tagByKey = new Map<string, ReviewTag>();
  let newCount = 0;
  const tagFor = (raw: string): ReviewTag | null => {
    const k = tagKey(raw);
    if (!k) return null;
    const had = tagByKey.get(k);
    if (had) return had;
    const hit = known.get(k);
    if (!hit) {
      if (newCount >= ORGANIZE_LIMITS.newTags) return null;
      newCount++;
    }
    const tag: ReviewTag = {
      key: `t${tags.length}`,
      name: hit ? hit.name : cut(raw, ORGANIZE_LIMITS.tagName),
      existingTagId: hit?.id ?? null,
      platform: hit?.platform ?? false,
    };
    tags.push(tag);
    tagByKey.set(k, tag);
    return tag;
  };
  const tagKeysByItem = new Map<string, string[]>();
  for (const d of answer.dishTags) {
    if (!items.has(d.ref) || tagKeysByItem.has(d.ref)) continue;
    const keys: string[] = [];
    for (const name of d.tags) {
      if (keys.length >= ORGANIZE_LIMITS.tagsPerDish) break;
      const t = tagFor(name);
      if (t && !keys.includes(t.key)) keys.push(t.key);
    }
    tagKeysByItem.set(d.ref, keys);
  }

  const categories = out
    .filter((c) => c.items.length > 0)
    .map((c, n) => ({
      ...c,
      key: `c${n}`,
      items: c.items.map((i) => ({ ...i, tagKeys: tagKeysByItem.get(i.key) ?? [] })),
    }));
  const used = new Set(categories.flatMap((c) => c.items.flatMap((i) => i.tagKeys)));
  return { ...result, categories, tags: tags.filter((t) => used.has(t.key)), organized: true };
}
