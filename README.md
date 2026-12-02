# BLRoad

Propose a fix for Bengaluru's roads, get an AI review board's verdict, and see the design drawn on an interactive map.

1. Pick a congestion hotspot (Silk Board, Hebbal, KR Puram, Marathahalli…) or click anywhere on the map to drop a focus pin.
2. Describe the change you want, e.g. *"Build a separated bus lane on ORR from Silk Board to KR Puram with signal priority."*
3. Claude judges it on traffic flow, value for money, feasibility, environment, social impact, safety and public transport, gives a 0–100 score and a verdict, lists why it's good and why it isn't, estimates cost (₹ crore), timeline and peak travel-time change, and suggests improvements.
4. The proposal is **built on the map**: a survey radar sweeps the site while the board deliberates, then each flyover, bus lane, cycle track, skywalk or junction redesign is constructed one after another along real streets, and traffic starts flowing along finished corridors. The construction log lets you replay the build or jump to any element. Click **Add** on any suggestion to fold it into your proposal and re-evaluate.
5. **Compare** two proposals (new, or loaded from your history): both are drawn on the map, A in yellow and B in blue, with a head-to-head table (score, cost, build time, commute impact, rupees per 1% of commute saved, all 7 factors) and a one-line summary of which wins.

## Run it

Requires Node 20+.

```bash
npm install
cp .env.example .env      # then put your key in ANTHROPIC_API_KEY
npm run dev               # web on http://localhost:5173, API on :8787
```

Without an API key the app runs in **demo mode**: a built-in rule engine scores the proposal and draws rough shapes, so you can try the UI end to end.

Production: `npm run build && npm start`, then open http://localhost:8787.

## How it works

- `src/` — React + Vite + Leaflet (react-leaflet) frontend. Basemaps are keyless: Esri dark canvas (default), Esri satellite and OpenStreetMap.
- `src/components/MapView.tsx` — the map, hotspots, survey radar and the road-construction animation.
- `src/components/ResultPanel.tsx` — score ring, factor radar chart, pros/cons and improvements.
- `server/index.ts` — Express API (`POST /api/evaluate`, `GET /api/health`).
- `server/claude.ts` — calls Claude (`claude-opus-5-5` by default, override with `BLROAD_MODEL`) with structured outputs so the response always matches the schema in `src/shared/schema.ts`.
- `server/roads.ts` — snaps road-based lines onto real streets with [OSRM](https://project-osrm.org) (routing over OpenStreetMap). Uses the public demo server by default; set `BLROAD_OSRM_URL` to your own instance for production use. If routing fails, the original line is kept.
- `server/demo.ts` — offline rule-based evaluator used when no key is set. It still routes its corridors over real roads, between the hotspots your prompt names.
- `src/shared/areas.ts` — Bengaluru hotspots with coordinates and local context fed to the model.

## The review board and how it is evaluated

By default one Claude call judges the proposal. With `BLROAD_BOARD=1` a **review board** does it
instead (`server/board.ts`):

- **Four specialists run in parallel**: a traffic and transit engineer, a cost and delivery
  specialist, an environmental and social assessor, and a road safety auditor. Each scores only its
  own factors, without seeing the others' scores.
- **A chair** reads the four reports and writes the verdict, cost, timeline, improvements and map.
- **The factor scores are enforced in code** to be the panel's, so the chair cannot quietly
  overrule a specialist.

Every call shares one cached system prompt (prompt caching), returns schema-validated structured
output, and has server-side refusal fallbacks on.

Whether the board beats a single reviewer is measured rather than assumed. [`scripts/eval.ts`](scripts/eval.ts)
runs 10 benchmark proposals, built so that planning practice agrees on the answer even though there
is no true score:

- **Defensible verdict bands**: nobody recommends filling Bellandur Lake.
- **7 ordered pairs at the same site**: a separated bus lane on ORR should outscore two more car
  lanes on ORR.
- **Test-retest stability**: the same proposal, run again, should get nearly the same score.

```bash
npx tsx scripts/eval.ts                          # demo rule engine: free
npx tsx scripts/eval.ts --mode single --yes      # one reviewer, 3 runs each (costs money)
npx tsx scripts/eval.ts --mode board --yes       # the review board (about 5x the calls)
```

AI modes refuse to run without `--yes`, and report the measured token cost at list price and the
cache hit rate. Results go to `docs/eval-<mode>.md`. The demo rule engine places 7 of 10 verdicts
inside the defensible band and orders all 7 pairs correctly; its misses (rating "fill Bellandur
Lake" 73) are the limit of keyword rules, which is what the AI modes are for.

## Contributing

Contributions are welcome, especially local knowledge about Bengaluru's junctions. See [CONTRIBUTING.md](CONTRIBUTING.md) to get started and [CLAUDE.md](CLAUDE.md) for how everything works.

## Licence

[MIT](LICENSE)
