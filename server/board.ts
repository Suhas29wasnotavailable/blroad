import { z } from "zod";
import { Evaluation, FACTOR_NAMES, type EvaluateRequest, type FactorName } from "../src/shared/schema.ts";
import { SYSTEM_PROMPT, proposalMessage } from "./claude.ts";
import { structured, type CallUsage } from "./llm.ts";

// The review board: four specialists score the factors they are expert in, in parallel, and a
// chair writes the verdict and designs the map from their reports.
//
// Why split the work: one call asked to judge seven factors, price the scheme, write the verdict
// and draw 3-10 geo-located features at once spends most of its attention on the drawing. A
// specialist with one or two factors and a narrow brief gives each factor a focused read, and a
// panelist cannot see the others' scores, so a strong opinion on one factor does not pull the rest
// along with it. The chair then reconciles the reports rather than inventing them.
//
// The factor scores in the final Evaluation are the panel's, enforced in code: the chair writes
// the summary, verdict, cost and map, but cannot quietly overrule a specialist's score. Whether the
// board is actually better than one reviewer is an empirical question; scripts/eval.ts measures it.

export interface Panelist {
  id: string;
  role: string;
  factors: readonly FactorName[];
  brief: string;
}

export const PANEL: readonly Panelist[] = [
  {
    id: "traffic",
    role: "traffic and transit engineer",
    factors: ["traffic_flow", "public_transport"],
    brief:
      "Judge how the proposal changes movement through the corridor at peak hour: induced demand, bottleneck shifting to the next junction, bus and metro ridership, last-mile access. Name the specific junctions and lines affected.",
  },
  {
    id: "delivery",
    role: "public-works cost and delivery specialist",
    factors: ["cost", "feasibility"],
    brief:
      "Judge value for money and whether it can be built: land acquisition, utility shifting, lake and drain constraints, traffic management during construction, agency ownership (BBMP, BDA, BMRCL, BMTC). For cost, a higher score means better value for money.",
  },
  {
    id: "community",
    role: "environmental and social-impact assessor",
    factors: ["environment", "social_impact"],
    brief:
      "Judge tree loss, lakes and flooding, air quality and noise, displacement, street vendors, access for people who walk, cycle or ride buses, and who gains versus who pays.",
  },
  {
    id: "safety",
    role: "road safety auditor",
    factors: ["safety"],
    brief:
      "Judge conflict points, pedestrian crossings, speeds the design invites, two-wheeler exposure, sight lines and night-time safety.",
  },
];

const PanelReport = z.object({
  factors: z.array(
    z.object({
      name: z.enum(FACTOR_NAMES),
      score: z.number().describe("0 (very bad) to 10 (excellent)"),
      reasoning: z.string().describe("Two or three sentences tied to the actual location"),
    }),
  ),
  strengths: z.array(z.string()).describe("Up to three, specific"),
  concerns: z.array(z.string()).describe("Up to three, specific"),
});
export type PanelReport = z.infer<typeof PanelReport>;

function panelistSystem(p: Panelist): { shared: string; role: string } {
  return { shared: SYSTEM_PROMPT, role: `ROLE ON THIS BOARD
You are the board's ${p.role}. Score only these factors: ${p.factors.join(", ")}. Return exactly one entry for each, and no others. ${p.brief} Other specialists cover the remaining factors and a chair writes the verdict and the map, so do not design anything or give an overall score.` };
}

const CHAIR_ROLE = `ROLE ON THIS BOARD
You chair the review board. Specialists have already scored every factor; their reports follow the proposal. Write the verdict from them: overall_score and verdict must be consistent with the panel's scores and the thresholds above, and the summary should say which factors decided it. Copy each factor's score and reasoning from the panel unchanged. Then estimate cost and timeline, write pros, cons and improvements drawing on the panel's strengths and concerns, and design the map features.`;

export function chairMessage(req: EvaluateRequest, reports: PanelReport[]): string {
  const panel = PANEL.map((p, i) => {
    const r = reports[i];
    const lines = r.factors.map((f) => `  ${f.name}: ${f.score}/10. ${f.reasoning}`);
    return [
      `${p.role.toUpperCase()}`,
      ...lines,
      `  Strengths: ${r.strengths.join("; ") || "none"}`,
      `  Concerns: ${r.concerns.join("; ") || "none"}`,
    ].join("\n");
  }).join("\n\n");
  return `${proposalMessage(req)}\n\nPANEL REPORTS\n\n${panel}`;
}

/** Keep each panelist's own factors, in schema order, whatever else it returned. */
export function collectFactors(reports: PanelReport[]): Evaluation["factors"] {
  const byName = new Map<FactorName, Evaluation["factors"][number]>();
  PANEL.forEach((p, i) => {
    for (const f of reports[i].factors) {
      if (p.factors.includes(f.name) && !byName.has(f.name)) {
        byName.set(f.name, { ...f, score: Math.max(0, Math.min(10, f.score)) });
      }
    }
  });
  const missing = FACTOR_NAMES.filter((n) => !byName.has(n));
  if (missing.length) throw new Error(`The review board did not score ${missing.join(", ")}.`);
  return FACTOR_NAMES.map((n) => byName.get(n)!);
}

export interface BoardResult {
  evaluation: Evaluation;
  reports: PanelReport[];
  usage: CallUsage[];
}

export async function evaluateWithBoard(req: EvaluateRequest): Promise<BoardResult> {
  const user = proposalMessage(req);
  const panel = await Promise.all(
    PANEL.map((p) => structured(PanelReport, panelistSystem(p), user, { effort: "low", maxTokens: 4000 })),
  );
  const reports = panel.map((r) => r.value);
  const chair = await structured(
    Evaluation,
    { shared: SYSTEM_PROMPT, role: CHAIR_ROLE },
    chairMessage(req, reports),
  );
  const evaluation: Evaluation = { ...chair.value, factors: collectFactors(reports) };
  return { evaluation, reports, usage: [...panel.map((r) => r.usage), chair.usage] };
}
