/**
 * Vision-tokens-saved measurement for the GUI / screen-memory layer.
 *
 *   npm run impact:gui
 *
 * Deterministic + browser-free: it replays the saved DOM snapshots (captured once from live
 * headless Chromium) through the EXACT skeleton/affordance/transition pipeline, so judges
 * get the same numbers on any machine. It keeps the two sides strictly separate:
 *
 *   MEASURED (exact, from the real skeleton strings this repo produces):
 *     - per-screen skeleton tokens (what a cold agent reads to recognise a screen)
 *     - per-screen affordance-recall tokens (what each control does + where it leads)
 *
 *   MODELLED (screenshot baseline, assumption stated):
 *     - a vision agent pays ~2,765 tokens per 1080p screenshot — Anthropic's documented
 *       (W*H)/750 estimate — for every screen it looks at (see src/gui/vision-cost.ts).
 *
 * Savings = modelled screenshot tokens avoided − measured skeleton/affordance tokens read.
 * Token counts use the same ~4-chars/token heuristic as scripts/impact.ts.
 */

import { ensureSchema } from "../src/db/init.js";
import { getDb } from "../src/db/client.js";
import { mekoFromEnv, type MekoClient } from "../src/mcp/meko-client.js";
import { GuiMemory } from "../src/gui/gui-memory.js";
import { identify, approxTokens, controlKey, type Skeleton } from "../src/gui/skeleton.js";
import { learnAffordance, formatAffordances } from "../src/gui/affordance.js";
import { TransitionGraph, LoopDetector, recordAndCheck } from "../src/gui/transitions.js";
import { SCREENSHOT_TOKENS_1080P, SCREENSHOT_BASIS } from "../src/gui/vision-cost.js";
import { FixtureDriver } from "../src/gui/explorer.js";

const DATAPACK = process.env.MEKO_DATAPACK ?? "mnemex-gui-impact";
const AGENT_A = "browser-explorer-a";

const ROUTE = [
  { role: "link", name: "Get Started" },
  { role: "link", name: "Back home" },
  { role: "link", name: "Get Started" },
];

async function populate(gui: GuiMemory) {
  const driver = new FixtureDriver();
  const graph = new TransitionGraph();
  let tree = await driver.start();
  let { screenId, skeleton } = identify(tree);
  const detector = new LoopDetector(screenId);
  await gui.rememberScreen({
    screenId, label: driver.label(), digest: skeleton.digest,
    controlKeys: skeleton.controls.map((c) => c.key), capturedBy: AGENT_A,
  });
  for (const step of ROUTE) {
    const fromId = screenId;
    const key = controlKey(step.role, step.name);
    tree = await driver.act(step.role, step.name);
    const toLabel = driver.label();
    ({ screenId, skeleton } = identify(tree));
    await gui.rememberScreen({
      screenId, label: toLabel, digest: skeleton.digest,
      controlKeys: skeleton.controls.map((c) => c.key), capturedBy: AGENT_A,
    });
    await learnAffordance(gui, {
      screenId: fromId, control: { role: step.role, name: step.name.toLowerCase(), key },
      outcome: `navigates to "${toLabel}"`, resultingScreenId: screenId, observedBy: AGENT_A,
    });
    await recordAndCheck(gui, graph, detector, { from: fromId, action: key, to: screenId }, AGENT_A);
  }
}

async function main() {
  await ensureSchema();
  const meko: MekoClient = mekoFromEnv();
  const gui = new GuiMemory(meko);
  await populate(gui);

  // A cold agent walks the stored transition graph from the start screen, recognising each
  // screen from its skeleton instead of screenshotting it. Measure exactly what it reads.
  const driver = new FixtureDriver();
  const detector = new LoopDetector();
  let tree = await driver.start();
  let { screenId, skeleton }: { screenId: string; skeleton: Skeleton } = identify(tree);

  const perScreen: Array<{ screenId: string; label: string | undefined; skeleton_tokens: number; affordance_tokens: number }> = [];
  let visionAvoided = 0;
  let textRead = 0;
  const distinct = new Set<string>();

  for (let i = 0; i < 6; i++) {
    const recall = await gui.recallScreen(screenId);
    if (!recall.known) break;
    const afText = formatAffordances(skeleton, recall.affordances);
    const sTok = approxTokens(skeleton.digest);
    const aTok = approxTokens(afText);
    perScreen.push({ screenId, label: recall.screen?.label, skeleton_tokens: sTok, affordance_tokens: aTok });
    distinct.add(screenId);
    visionAvoided += SCREENSHOT_TOKENS_1080P;
    textRead += sTok + aTok;

    const next = recall.outgoing.find((t) => !detector.visited.includes(t.toScreenId));
    if (!next) break; // onward transitions all revisit -> stop (loop avoided)
    const ctrl = skeleton.controls.find((c) => c.key === next.action);
    tree = await driver.act(next.action.split(":")[0], ctrl?.name ?? "");
    detector.step(next.toScreenId, next.action);
    ({ screenId, skeleton } = identify(tree));
  }

  const saved = visionAvoided - textRead;
  const out = {
    measured_exact: {
      screens_visited_by_cold_agent: perScreen.length,
      distinct_screens: distinct.size,
      per_screen: perScreen,
      total_skeleton_plus_affordance_tokens: textRead,
      note: "Measured from the real skeleton + affordance strings (~4 chars/token). This is what a cold agent reads to recognise a screen and know its controls — no screenshot.",
    },
    modelled_screenshot_baseline: {
      screenshot_tokens_each: SCREENSHOT_TOKENS_1080P,
      basis: SCREENSHOT_BASIS,
      screenshot_tokens_avoided: visionAvoided,
      assumption: "a vision agent screenshots every screen it looks at; the cold agent screenshots none.",
    },
    savings: {
      vision_tokens_saved: saved,
      reduction_pct: visionAvoided ? Number(((saved / visionAvoided) * 100).toFixed(1)) : 0,
      formula: "saved = screenshot_tokens_avoided - measured_skeleton_affordance_tokens.",
    },
    combined_with_decision_recall: {
      note: "This is the VISION-token saving only. It stacks on the decision-recall saving from scripts/impact.ts (a cold agent reads ~79-221 tokens instead of re-deriving ~3-5k). One datapack, both savings.",
    },
  };
  console.log(JSON.stringify(out, null, 2));
  await getDb().close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
