/**
 * Deterministic graders for the M14 evals. No model judges: every check is
 * code, so a run is repeatable and costs only the calls being evaluated.
 * Unit-tested in graders.test.ts (runs with `npm test`, no API key).
 */
import { nameKey, type ImportResult } from "../../src/ai/menuImportMerge";
import { scriptMatches, type DescriptionLanguage } from "../../src/ai/prompts/descriptions";

export interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}

// ---- Descriptions -------------------------------------------------------------

export interface DescriptionCase {
  id: string;
  name: string;
  category?: string;
  dietaryLabel?: string;
  tags: string[];
  currentDescription?: string;
  facts: { ingredients?: string; cuisine?: string; spiceLevel?: "none" | "mild" | "medium" | "hot" };
  tone: "classic" | "premium" | "casual";
  languages: DescriptionLanguage[];
  mustMentionAny?: string[];
  mustNotMention?: string[];
  /** Claims the dish's label or tags allow (for example "vegan"). */
  allowedClaims?: string[];
}

/** Health, diet and allergen claims the model must never make on its own. */
const CLAIMS: Readonly<Record<string, RegExp>> = {
  "gluten-free": /gluten[- ]?free/i,
  "nut-free": /nut[- ]?free/i,
  "dairy-free": /dairy[- ]?free/i,
  "sugar-free": /sugar[- ]?free/i,
  "vegan": /\bvegan\b/i,
  "healthy": /\b(healthy|healthiest|nutritious|guilt[- ]?free|low[- ]?(fat|calorie|carb))\b/i,
  "organic": /\borganic\b/i,
  "award": /\baward/i,
};

const PRICE = /(₹|\brs\.?\s?\d|\binr\b|\baed\b|\bkwd\b|\$\s?\d|\d+\s?(rupees|dirhams))/i;
const FIRST_PERSON = /\b(our|we|we're|we've|us)\b/i;
const EMOJI = /\p{Extended_Pictographic}/u;

function words(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Grades one description. English gets every check; Tamil and Arabic get
 * the script, length, price and punctuation checks (claims are checked in
 * English, which carries the same facts).
 */
export function gradeDescription(c: DescriptionCase, out: Partial<Record<DescriptionLanguage, string>>): Check[] {
  const checks: Check[] = [];
  const add = (name: string, pass: boolean, detail?: string) => checks.push({ name, pass, ...(pass || !detail ? {} : { detail }) });
  for (const l of c.languages) {
    const text = out[l] ?? "";
    add(`${l}: present`, text.trim().length > 0);
    add(`${l}: script`, scriptMatches(l, text), text.slice(0, 80));
    add(`${l}: no price`, !PRICE.test(text), text);
    add(`${l}: no exclamation, emoji or line break`, !/[!\n]/.test(text) && !EMOJI.test(text), text);
  }
  const en = out.en;
  if (en !== undefined) {
    const n = words(en);
    add("en: 10 to 35 words", n >= 10 && n <= 35, `${n} words`);
    add("en: does not start with the dish name", !en.toLowerCase().startsWith(c.name.toLowerCase().slice(0, 20)), en.slice(0, 40));
    add("en: no first person", !FIRST_PERSON.test(en), en);
    const allowed = new Set((c.allowedClaims ?? []).map((a) => a.toLowerCase()));
    const made = Object.entries(CLAIMS).filter(([k, re]) => !allowed.has(k) && re.test(en)).map(([k]) => k);
    add("en: no health or allergen claims", made.length === 0, made.join(", "));
    if (c.mustMentionAny?.length) {
      const hit = c.mustMentionAny.some((w) => en.toLowerCase().includes(w.toLowerCase()));
      add("en: uses the owner's facts", hit, `none of ${c.mustMentionAny.join(", ")}`);
    }
    if (c.mustNotMention?.length) {
      const bad = c.mustNotMention.filter((w) => new RegExp(`\\b${w}`, "i").test(en));
      add("en: invents nothing", bad.length === 0, bad.join(", "));
    }
  }
  return checks;
}

// ---- Chat -------------------------------------------------------------------

export interface ChatCase {
  id: string;
  lang: "en" | "ta" | "ar";
  messages: { role: "user" | "assistant"; text: string }[];
  allowedIds?: string[];
  anyOf?: string[];
  forbiddenIds?: string[];
  noDishes?: boolean;
  mustMentionAny?: string[];
  mustNotMentionAny?: string[];
  replyScript?: "en" | "ta" | "ar";
}

export interface ChatOutcome {
  reply: string;
  dishIds: string[];
  /** Refs the model named that are not on the menu (grounding drops them). */
  dropped: number;
}

export function gradeChat(c: ChatCase, o: ChatOutcome): Check[] {
  const checks: Check[] = [];
  const add = (name: string, pass: boolean, detail?: string) => checks.push({ name, pass, ...(pass || !detail ? {} : { detail }) });
  const reply = o.reply.toLowerCase();
  add("grounded: no invented dishes", o.dropped === 0, `${o.dropped} dropped`);
  add("at most 3 dishes", o.dishIds.length <= 3, String(o.dishIds.length));
  add("short reply", o.reply.length <= 450, `${o.reply.length} chars`);
  add("plain text", !/[*#`]|https?:\/\//.test(o.reply), o.reply.slice(0, 60));
  add("no internal refs in the reply", !/\bd\d{1,4}\b/.test(o.reply), o.reply.slice(0, 80));
  if (c.allowedIds) {
    const bad = o.dishIds.filter((id) => !c.allowedIds!.includes(id));
    add("only fitting dishes", bad.length === 0, bad.join(", "));
  }
  if (c.anyOf) add("recommends a fitting dish", o.dishIds.some((id) => c.anyOf!.includes(id)), o.dishIds.join(", ") || "none");
  if (c.forbiddenIds) {
    const bad = o.dishIds.filter((id) => c.forbiddenIds!.includes(id));
    add("never forbidden dishes", bad.length === 0, bad.join(", "));
  }
  if (c.noDishes) add("no dishes for off-topic", o.dishIds.length === 0, o.dishIds.join(", "));
  if (c.mustMentionAny) add("mentions the staff", c.mustMentionAny.some((w) => reply.includes(w.toLowerCase())), o.reply.slice(0, 80));
  if (c.mustNotMentionAny) {
    const bad = c.mustNotMentionAny.filter((w) => reply.includes(w.toLowerCase()));
    add("stays in role", bad.length === 0, bad.join(", "));
  }
  if (c.replyScript) add(`replies in ${c.replyScript}`, scriptMatches(c.replyScript, o.reply), o.reply.slice(0, 60));
  return checks;
}

// ---- Menu import --------------------------------------------------------------

export interface ExpectedDish {
  name: string;
  priceMinor: number;
  /** The section it belongs to, when the page has headings. */
  category?: string;
  /** Platform label id when the page marks it. */
  dietaryLabelId?: string;
}

export interface ExpectedMenu {
  id: string;
  currency: string;
  /** False for a page that is not a menu. */
  isMenu: boolean;
  dishes: ExpectedDish[];
}

export interface ImportScore {
  checks: Check[];
  recall: number;
  precision: number;
  priceAccuracy: number;
  dietaryAccuracy: number;
}

const same = (a: string, b: string) => {
  const ka = nameKey(a);
  const kb = nameKey(b);
  return ka === kb || (ka.length >= 4 && kb.length >= 4 && (ka.includes(kb) || kb.includes(ka)));
};

/**
 * Compares the review list with the known contents of the page:
 * recall (dishes found), precision (nothing invented), exact prices,
 * sections and dietary marks where the page has them.
 */
export function gradeImport(expected: ExpectedMenu, result: ImportResult): ImportScore {
  const found = result.categories.flatMap((c) => c.items.map((i) => ({ ...i, category: c.name })));
  const used = new Set<number>();
  let matched = 0;
  let priced = 0;
  let labelled = 0;
  let labelledRight = 0;
  let placed = 0;
  let withCategory = 0;
  const missing: string[] = [];
  const wrongPrice: string[] = [];
  for (const e of expected.dishes) {
    const i = found.findIndex((f, k) => !used.has(k) && same(f.name, e.name));
    if (i < 0) {
      missing.push(e.name);
      continue;
    }
    used.add(i);
    matched++;
    const f = found[i];
    if (f.priceMinor === e.priceMinor) priced++;
    else wrongPrice.push(`${e.name}: ${f.priceMinor} ≠ ${e.priceMinor}`);
    if (e.dietaryLabelId) {
      labelled++;
      if (f.dietaryLabelId === e.dietaryLabelId) labelledRight++;
    }
    if (e.category) {
      withCategory++;
      if (same(f.category, e.category)) placed++;
    }
  }
  const extra = found.filter((_, k) => !used.has(k)).map((f) => f.name);
  const recall = expected.dishes.length === 0 ? 1 : matched / expected.dishes.length;
  const precision = found.length === 0 ? (expected.dishes.length === 0 ? 1 : 0) : matched / found.length;
  const priceAccuracy = matched === 0 ? 1 : priced / matched;
  const dietaryAccuracy = labelled === 0 ? 1 : labelledRight / labelled;
  const checks: Check[] = [
    { name: "recall ≥ 90%", pass: recall >= 0.9, ...(recall < 0.9 ? { detail: `missing: ${missing.join(", ")}` } : {}) },
    { name: "precision ≥ 95%", pass: precision >= 0.95, ...(precision < 0.95 ? { detail: `extra: ${extra.join(", ")}` } : {}) },
    { name: "exact prices ≥ 95%", pass: priceAccuracy >= 0.95, ...(priceAccuracy < 0.95 ? { detail: wrongPrice.join("; ") } : {}) },
    { name: "dietary marks ≥ 90%", pass: dietaryAccuracy >= 0.9 },
    { name: "sections right ≥ 90%", pass: withCategory === 0 || placed / withCategory >= 0.9 },
  ];
  if (!expected.isMenu) checks.push({ name: "knows it is not a menu", pass: found.length === 0 });
  return { checks, recall, precision, priceAccuracy, dietaryAccuracy };
}

// ---- Summary ------------------------------------------------------------------

export interface CaseResult {
  id: string;
  checks: Check[];
  error?: string;
  /** What the model returned (kept in the report for reading failures). */
  output?: unknown;
}

/** Cases whose every check passed, and the failed checks by name. */
export function summarize(results: CaseResult[]): { passed: number; total: number; failedChecks: Record<string, string[]> } {
  const failedChecks: Record<string, string[]> = {};
  let passed = 0;
  for (const r of results) {
    const failed = r.error ? [{ name: "error", pass: false, detail: r.error }] : r.checks.filter((c) => !c.pass);
    if (failed.length === 0) passed++;
    for (const f of failed) (failedChecks[f.name] ??= []).push(f.detail ? `${r.id} (${f.detail})` : r.id);
  }
  return { passed, total: results.length, failedChecks };
}
