import { describe, expect, it } from "vitest";
import { FACTOR_NAMES, type Evaluation } from "../src/shared/schema.ts";
import { PANEL, collectFactors, evaluateWithBoard, type PanelReport } from "./board.ts";
import { setClientForTests } from "./llm.ts";

const chairDraft: Evaluation = {
  title: "Bus lane",
  verdict: "recommended",
  overall_score: 74,
  summary: "Moves people.",
  factors: FACTOR_NAMES.map((name) => ({ name, score: 1, reasoning: "chair's own score" })),
  pros: ["fast"],
  cons: ["kerb space"],
  improvements: ["Also: add signal priority"],
  estimated_cost_crore: { low: 40, high: 60 },
  timeline_months: { low: 6, high: 10 },
  peak_travel_time_change_pct: -12,
  features: [],
};

function reportFor(factors: readonly string[], score: number): PanelReport {
  return {
    factors: factors.map((name) => ({ name: name as never, score, reasoning: `panel on ${name}` })),
    strengths: ["s"],
    concerns: ["c"],
  };
}

function fakeClient(calls: { system: { text: string }[]; content: string }[]) {
  return {
    beta: {
      messages: {
        parse: async (params: { system: { text: string }[]; messages: { content: string }[] }) => {
          calls.push({ system: params.system, content: params.messages[0].content });
          const role = params.system[1]?.text ?? "";
          const panelist = PANEL.find((p) => role.includes(p.role));
          const parsed = panelist ? reportFor(panelist.factors, 7) : chairDraft;
          return {
            stop_reason: "end_turn",
            parsed_output: parsed,
            usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          };
        },
      },
    },
  };
}

describe("review board", () => {
  it("runs four panelists and a chair, and keeps the panel's factor scores", async () => {
    const calls: { system: { text: string }[]; content: string }[] = [];
    setClientForTests(fakeClient(calls));
    const result = await evaluateWithBoard({ prompt: "Bus lane on ORR", areaId: null, focus: null });

    expect(calls).toHaveLength(PANEL.length + 1);
    // Every call shares the same cached system block, so the prefix cache is reused.
    expect(new Set(calls.map((c) => c.system[0].text)).size).toBe(1);
    // The chair sees every panelist's report.
    const chair = calls.at(-1)!;
    for (const p of PANEL) expect(chair.content).toContain(p.role.toUpperCase());
    // Factor scores come from the panel, not the chair's draft.
    expect(result.evaluation.factors.map((f) => f.score)).toEqual(FACTOR_NAMES.map(() => 7));
    expect(result.evaluation.factors.map((f) => f.name)).toEqual([...FACTOR_NAMES]);
    expect(result.evaluation.title).toBe("Bus lane");
    expect(result.usage).toHaveLength(5);
  });

  it("ignores factors outside a panelist's remit and clamps scores", () => {
    const reports = PANEL.map((p) => reportFor(p.factors, 12));
    reports[0].factors.push({ name: "safety", score: 0, reasoning: "out of remit" });
    const factors = collectFactors(reports);
    expect(factors.find((f) => f.name === "safety")!.reasoning).toBe("panel on safety");
    expect(factors.every((f) => f.score === 10)).toBe(true);
  });

  it("fails loudly when a factor is missing", () => {
    const reports = PANEL.map((p) => reportFor(p.factors, 5));
    reports[3].factors = [];
    expect(() => collectFactors(reports)).toThrow(/safety/);
  });
});
