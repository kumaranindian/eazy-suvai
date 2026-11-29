/**
 * Shared eval plumbing: the real Claude client (from `ANTHROPIC_API_KEY` in
 * the shell, never the Firebase secret), a usage collector that prices
 * every call, and the report written to `test/evals/results/` (git-ignored).
 *
 * Settings (environment):
 * - `ANTHROPIC_API_KEY`: required; without it every eval is skipped.
 * - `EVAL_TRIALS`: runs per case (default 1). Model output varies, so use
 *   3 or more before trusting a small difference between two prompts.
 * - `AI_MODEL_QUALITY`, `AI_MODEL_FAST`: try other models (as in prod).
 * - `EVAL_ONLY`: comma-separated case ids.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import Anthropic from "@anthropic-ai/sdk";

import type { ClaudeDeps, MessagesApi } from "../../src/ai/claudeClient";
import { estimateCostMicroUsd, type UsageEvent } from "../../src/ai/usage";
import { summarize, type CaseResult } from "./graders";

export const hasKey = Boolean(process.env.ANTHROPIC_API_KEY);
export const TRIALS = Math.max(1, Math.min(10, Number(process.env.EVAL_TRIALS ?? "1") || 1));
const ONLY = new Set((process.env.EVAL_ONLY ?? "").split(",").map((s) => s.trim()).filter(Boolean));

/** Cases selected by `EVAL_ONLY`. */
export function selected<T extends { id: string }>(cases: T[]): T[] {
  return ONLY.size === 0 ? cases : cases.filter((c) => ONLY.has(c.id));
}

/** One run's collected usage. */
export class Ledger {
  readonly events: UsageEvent[] = [];

  record = async (e: UsageEvent): Promise<void> => {
    this.events.push(e);
  };

  get costUsd(): number {
    return this.events.reduce((n, e) => n + estimateCostMicroUsd(e.model, e, e.batch), 0) / 1e6;
  }

  get tokens(): { input: number; output: number; cacheRead: number; cacheWrite: number } {
    return this.events.reduce(
      (t, e) => ({ input: t.input + e.inputTokens, output: t.output + e.outputTokens, cacheRead: t.cacheRead + e.cacheReadTokens, cacheWrite: t.cacheWrite + e.cacheWriteTokens }),
      { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    );
  }
}

let api: MessagesApi | undefined;

/** Claude deps for an eval: the real API, retries as in prod, usage into `ledger`. */
export function evalDeps(ledger: Ledger): ClaudeDeps {
  api ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 }).beta.messages as unknown as MessagesApi;
  return { api, recordUsage: ledger.record };
}

/**
 * Writes `results/{suite}-{time}.json` and prints a summary.
 *
 * @return The pass rate (cases with every check passing).
 */
export function report(suite: string, promptVersion: string, results: CaseResult[], ledger: Ledger, extra: Record<string, unknown> = {}): number {
  const s = summarize(results);
  const out = {
    suite,
    promptVersion,
    at: new Date().toISOString(),
    trials: TRIALS,
    models: [...new Set(ledger.events.map((e) => e.model))],
    passed: s.passed,
    total: s.total,
    costUsd: Number(ledger.costUsd.toFixed(4)),
    tokens: ledger.tokens,
    failedChecks: s.failedChecks,
    ...extra,
    results,
  };
  const dir = join(__dirname, "results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${suite}-${out.at.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(out, null, 2));
  const lines = [
    `${suite} (${promptVersion}): ${s.passed}/${s.total} cases pass, $${out.costUsd} (${out.models.join(", ")})`,
    ...Object.entries(s.failedChecks).map(([check, ids]) => `  ✗ ${check}: ${ids.join("; ")}`),
    `  report: ${file}`,
  ];
  // The eval's output is this summary (a CLI report, not function logging).
  // eslint-disable-next-line no-console
  console.log(lines.join("\n"));
  return s.total === 0 ? 1 : s.passed / s.total;
}
