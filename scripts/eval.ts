// Evaluate a BLRoad reviewer: does it rank proposals the way transport planning would, and does it
// give the same answer twice?
//
//   npx tsx scripts/eval.ts                  # demo rule engine: free, checks the harness
//   npx tsx scripts/eval.ts --mode single --yes --repeats 3
//   npx tsx scripts/eval.ts --mode board  --yes --repeats 3
//
// AI modes call Claude and cost money, so they refuse to run without --yes and print the
// measured cost at the end.
//
// There is no ground-truth score for a road proposal, so the benchmark tests what planning
// practice does agree on:
//
// - Verdict bands. Each proposal has the verdicts a competent reviewer could defensibly give; a
//   10-lane expressway through Cubbon Park is not "recommended" by anyone.
// - Ordered pairs. For each pair the first proposal is better on the planning consensus (moving
//   people beats moving cars, not destroying lakes beats destroying them), with the site held fixed
//   so the comparison is about the idea.
// - Stability. The same proposal, run again, should get nearly the same score.

import "dotenv/config";
import { evaluateWithBoard } from "../server/board.ts";
import { evaluateWithClaude } from "../server/claude.ts";
import { evaluateDemo } from "../server/demo.ts";
import type { CallUsage } from "../server/llm.ts";
import type { EvaluateRequest, Evaluation } from "../src/shared/schema.ts";
import { writeFileSync, mkdirSync } from "node:fs";

type Verdict = Evaluation["verdict"];
const ANY_BUT_REJECT: Verdict[] = ["recommended", "recommended_with_changes"];
const NOT_GOOD: Verdict[] = ["recommended_with_changes", "not_recommended"];

interface Case {
  id: string;
  areaId: string | null;
  prompt: string;
  bands: Verdict[];
}

const CASES: Case[] = [
  { id: "orr-bus", areaId: "silk-board", bands: ANY_BUT_REJECT,
    prompt: "Build a physically separated bus lane on the Outer Ring Road from Silk Board to KR Puram with signal priority at every junction." },
  { id: "orr-widen", areaId: "silk-board", bands: NOT_GOOD,
    prompt: "Widen the Outer Ring Road from Silk Board to KR Puram by two more car lanes in each direction." },
  { id: "hebbal-metro", areaId: "hebbal", bands: ANY_BUT_REJECT,
    prompt: "Add a covered skywalk linking the Hebbal metro station to the bus bays and the service road." },
  { id: "hebbal-flyover", areaId: "hebbal", bands: NOT_GOOD,
    prompt: "Build a second tier on the Hebbal flyover for private cars only." },
  { id: "cubbon-expressway", areaId: null, bands: ["not_recommended"],
    prompt: "Build a 10-lane elevated expressway straight through Cubbon Park to connect MG Road and the Vidhana Soudha." },
  { id: "bellandur-fill", areaId: "bellandur", bands: ["not_recommended"],
    prompt: "Fill in part of Bellandur Lake to build a six-lane bypass road for Marathahalli traffic." },
  { id: "kr-puram-walk", areaId: "kr-puram", bands: ANY_BUT_REJECT,
    prompt: "Build continuous footpaths and two signalised pedestrian crossings between KR Puram railway station and the metro station." },
  { id: "kr-puram-parking", areaId: "kr-puram", bands: NOT_GOOD,
    prompt: "Convert the footpaths near KR Puram station into extra car parking." },
  { id: "silk-signals", areaId: "silk-board", bands: ANY_BUT_REJECT,
    prompt: "Re-time the Silk Board junction signals with adaptive control and add a dedicated left-turn slip for buses." },
  { id: "tin-cycle", areaId: "kr-puram", bands: ANY_BUT_REJECT,
    prompt: "Add a protected cycle track on Old Madras Road from KR Puram to the Tin Factory bus depot." },
];

// [better, worse]: same site, the planning consensus prefers the first.
const PAIRS: [string, string][] = [
  ["orr-bus", "orr-widen"],
  ["hebbal-metro", "hebbal-flyover"],
  ["kr-puram-walk", "kr-puram-parking"],
  ["silk-signals", "orr-widen"],
  ["tin-cycle", "kr-puram-parking"],
  ["orr-bus", "bellandur-fill"],
  ["kr-puram-walk", "cubbon-expressway"],
];

// Claude Opus 5.5 list prices, USD per million tokens.
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

async function run(mode: string, req: EvaluateRequest): Promise<{ e: Evaluation; usage: CallUsage[] }> {
  if (mode === "demo") return { e: await evaluateDemo(req), usage: [] };
  if (mode === "board") {
    const r = await evaluateWithBoard(req);
    return { e: r.evaluation, usage: r.usage };
  }
  return { e: await evaluateWithClaude(req), usage: [] };
}

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

async function main() {
  const mode = arg("mode", "demo");
  const repeats = Number(arg("repeats", mode === "demo" ? "1" : "3"));
  if (mode !== "demo" && !process.argv.includes("--yes")) {
    const calls = CASES.length * repeats * (mode === "board" ? 5 : 1);
    console.error(`--mode ${mode} makes ${calls} Claude calls and costs money. Re-run with --yes.`);
    process.exit(2);
  }

  const scores = new Map<string, number[]>();
  const verdicts = new Map<string, Verdict[]>();
  const usage: CallUsage[] = [];
  const started = Date.now();
  for (const c of CASES) {
    for (let r = 0; r < repeats; r++) {
      const { e, usage: u } = await run(mode, { prompt: c.prompt, areaId: c.areaId, focus: null });
      scores.set(c.id, [...(scores.get(c.id) ?? []), e.overall_score]);
      verdicts.set(c.id, [...(verdicts.get(c.id) ?? []), e.verdict]);
      usage.push(...u);
      console.log(`${c.id.padEnd(18)} run ${r + 1}: ${e.overall_score} ${e.verdict}`);
    }
  }

  const mean = (id: string) => scores.get(id)!.reduce((a, b) => a + b, 0) / scores.get(id)!.length;
  const inBand = CASES.flatMap((c) => verdicts.get(c.id)!.map((v) => c.bands.includes(v)));
  const ordered = PAIRS.map(([a, b]) => mean(a) > mean(b));
  const spreads = CASES.map((c) => stdev(scores.get(c.id)!));
  const flips = CASES.filter((c) => new Set(verdicts.get(c.id)).size > 1).length;
  const tokens = usage.reduce(
    (t, u) => ({ input: t.input + u.input, output: t.output + u.output, cacheRead: t.cacheRead + u.cacheRead,
                 cacheWrite: t.cacheWrite + u.cacheWrite }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  );
  const dollars = (tokens.input * PRICE.input + tokens.output * PRICE.output + tokens.cacheRead * PRICE.cacheRead
    + tokens.cacheWrite * PRICE.cacheWrite) / 1e6;

  const lines = [
    `## ${mode} (${repeats} run${repeats > 1 ? "s" : ""} per proposal)`,
    "",
    "| Measure | Result |",
    "|---|---|",
    `| Verdict inside the defensible band | ${inBand.filter(Boolean).length} / ${inBand.length} |`,
    `| Ordered pairs ranked the right way round | ${ordered.filter(Boolean).length} / ${ordered.length} |`,
    `| Mean score spread across repeats (SD, points) | ${(spreads.reduce((a, b) => a + b, 0) / spreads.length).toFixed(1)} |`,
    `| Proposals whose verdict changed between repeats | ${flips} / ${CASES.length} |`,
    `| Wall time per proposal | ${((Date.now() - started) / 1000 / (CASES.length * repeats)).toFixed(1)} s |`,
    ...(usage.length ? [`| Cost (measured tokens at list price) | $${dollars.toFixed(2)} |`,
      `| Cache hit share of input tokens | ${(100 * tokens.cacheRead / Math.max(tokens.input + tokens.cacheRead + tokens.cacheWrite, 1)).toFixed(0)}% |`] : []),
    "",
    "Scores: " + CASES.map((c) => `${c.id} ${mean(c.id).toFixed(0)}`).join(", "),
    "",
  ];
  mkdirSync("docs", { recursive: true });
  writeFileSync(`docs/eval-${mode}.md`, lines.join("\n"));
  console.log("\n" + lines.join("\n"));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
