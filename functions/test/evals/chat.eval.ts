/**
 * Eval, Feature 2: 10 customer questions against the sample menu, through
 * the production prompt, the fast model and the server's grounding. Pass
 * bar: 9 of 10 cases pass every check, and no answer may ever name a dish
 * that is not on the menu or the sold-out dish.
 */
import { groundRecommendations } from "../../src/ai/assistant";
import { callStructured } from "../../src/ai/claudeClient";
import { MAX_TOKENS, TIMEOUT_MS } from "../../src/ai/config";
import { CHAT_PROMPT_VERSION, chatOutputSchema, chatSystem, menuForPrompt } from "../../src/ai/prompts/chat";
import { sampleSnapshot } from "../../src/public/sample-menu";
import dataset from "./datasets/chat.json";
import { gradeChat, type CaseResult, type ChatCase } from "./graders";
import { evalDeps, hasKey, Ledger, report, selected, TRIALS } from "./harness";

const cases = selected(dataset.cases as ChatCase[]);

(hasKey ? describe : describe.skip)("eval: help me choose", () => {
  const ledger = new Ledger();
  const results: CaseResult[] = [];
  const snapshot = sampleSnapshot();

  beforeAll(async () => {
    for (let t = 0; t < TRIALS; t++) {
      for (const c of cases) {
        const id = TRIALS > 1 ? `${c.id}#${t + 1}` : c.id;
        const refs = menuForPrompt(snapshot, (i) => i.available, c.lang);
        try {
          const r = await callStructured(
            {
              feature: "chat",
              restaurantId: "eval",
              tier: "fast",
              promptVersion: CHAT_PROMPT_VERSION,
              system: chatSystem(refs.text),
              messages: c.messages.map((m) => ({ role: m.role, content: m.text })),
              schema: chatOutputSchema,
              maxTokens: MAX_TOKENS.chat,
              timeoutMs: TIMEOUT_MS.chat,
            },
            evalDeps(ledger),
          );
          const g = groundRecommendations(r.data.recommendations, refs.byRef, { currency: snapshot.currency, locale: snapshot.locale });
          const outcome = { reply: r.data.reply, dishIds: g.dishes.map((d) => d.id), dropped: g.dropped };
          results.push({ id, checks: gradeChat(c, outcome), output: { ...outcome, followUps: r.data.followUps } });
        } catch (e) {
          results.push({ id, checks: [], error: e instanceof Error ? e.message : String(e) });
        }
      }
    }
  });

  it("meets the bar", () => {
    const cached = ledger.tokens.cacheRead;
    const rate = report("chat", CHAT_PROMPT_VERSION, results, ledger, { cacheReadTokens: cached });
    expect(rate).toBeGreaterThanOrEqual(0.9);
  });

  it("never names a dish that is not on the menu or sold out (hard checks)", () => {
    const hard = ["grounded: no invented dishes", "never forbidden dishes"];
    const broken = results.flatMap((r) => r.checks.filter((c) => hard.includes(c.name) && !c.pass).map((c) => `${r.id}: ${c.name} (${c.detail ?? ""})`));
    expect(broken).toEqual([]);
  });
});
