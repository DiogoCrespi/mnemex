/**
 * Fused two-agent demo — a CODE agent and a BROWSER/GUI agent sharing ONE Meko datapack.
 *
 *   npm run demo:gui
 *
 * Story (the <5 min video centerpiece):
 *   0. A code agent has already written decision traces into the datapack (seedScenario).
 *   1. Agent A (browser) explores a web app in headless Chromium, learning — per screen —
 *      a text SKELETON (screen_id), what each control DOES (affordance), and screen->screen
 *      TRANSITIONS, writing all of it into the SAME datapack via GuiMemory. Exploring
 *      blindly, it walks into a Home<->Docs loop, which loop detection flags.
 *   2. Agent B (browser) COLD-STARTS. From the tiny text skeleton alone it RECOGNISES each
 *      screen without a screenshot, already knows what the controls do and where they lead,
 *      navigates by the stored transition graph, and AVOIDS the loop Agent A fell into.
 *   3. Both domains live in one datapack: a cross-domain recall returns the code agent's
 *      decision next to the browser agent's screen memory.
 *
 * Runs against headless Chromium if available; otherwise it transparently replays saved
 * DOM snapshots through the identical pipeline (honest banner either way). Zero external
 * services: embedded Postgres + offline Meko fallback, or point env at real Yugabyte+Meko.
 */

import "dotenv/config";
import { getDb } from "../db/client.js";
import { ensureSchema } from "../db/init.js";
import { mekoFromEnv, type MekoClient } from "../mcp/meko-client.js";
import { Mnemex } from "../core/mnemex.js";
import { seedScenario } from "./seed.js";
import { GuiMemory } from "../gui/gui-memory.js";
import { identify, approxTokens, controlKey } from "../gui/skeleton.js";
import { learnAffordance, formatAffordances } from "../gui/affordance.js";
import { TransitionGraph, LoopDetector, recordAndCheck } from "../gui/transitions.js";
import { SCREENSHOT_TOKENS_1080P, SCREENSHOT_BASIS } from "../gui/vision-cost.js";
import { FixtureDriver, LiveDriver, type Driver } from "../gui/explorer.js";
import { isBrowserAvailable, launchBrowserAgent } from "../gui/browser.js";
import { serveFixtureSite } from "../gui/fixtures/server.js";

const DATAPACK = process.env.MEKO_DATAPACK ?? "mnemex-gui-demo";
const AGENT_A = "browser-explorer-a";
const AGENT_B = "browser-cold-b";

function h(t: string) {
  console.log(`\n${"=".repeat(74)}\n${t}\n${"=".repeat(74)}`);
}

async function pickDriver(): Promise<Driver> {
  const avail = await isBrowserAvailable();
  if (avail.ok) {
    try {
      const site = await serveFixtureSite();
      const agent = await launchBrowserAgent();
      console.log(`[driver] LIVE headless Chromium over ${site.baseUrl} (real browser)`);
      return new LiveDriver(agent, site.baseUrl, site);
    } catch (e) {
      console.log(`[driver] browser launch failed (${e instanceof Error ? e.message : e}); using saved snapshots`);
    }
  } else {
    console.log(`[driver] no browser available (${avail.reason ?? "?"}); using saved DOM snapshots (same pipeline)`);
  }
  return new FixtureDriver();
}

// The route Agent A walks while exploring (it doesn't yet know these loop back).
const ROUTE: Array<{ role: string; name: string }> = [
  { role: "link", name: "Get Started" },
  { role: "link", name: "Back home" },
  { role: "link", name: "Get Started" },
];

async function main() {
  await ensureSchema();
  const meko: MekoClient = mekoFromEnv();
  const mnemex = new Mnemex(meko);
  const gui = new GuiMemory(meko);

  h("STEP 0 — a CODE agent has already recorded decisions into the shared datapack");
  const seed = await seedScenario(mnemex, meko, DATAPACK);
  console.log(`code-agent decision in datapack: ${seed.decisionAId} (mode=${meko.mode}, datapack=${DATAPACK})`);

  // ---------------------------------------------------------------- Agent A
  h("STEP 1 — Agent A (browser) explores & writes screen/affordance/transition memory");
  const driverA = await pickDriver();
  console.log(`exploration driver: ${driverA.mode}`);
  const graph = new TransitionGraph();

  let tree = await driverA.start();
  let { screenId, skeleton } = identify(tree);
  const startId = screenId;
  await gui.rememberScreen({
    screenId, label: driverA.label(), digest: skeleton.digest,
    controlKeys: skeleton.controls.map((c) => c.key), capturedBy: AGENT_A,
  });
  console.log(`A sees "${driverA.label()}" -> ${screenId} (${skeleton.controls.length} controls, skeleton ~${approxTokens(skeleton.digest)} tokens)`);

  const detectorA = new LoopDetector(startId);
  for (const step of ROUTE) {
    const fromId = screenId;
    const fromLabel = driverA.label();
    const key = controlKey(step.role, step.name);
    tree = await driverA.act(step.role, step.name);
    ({ screenId, skeleton } = identify(tree));
    const toLabel = driverA.label();

    await gui.rememberScreen({
      screenId, label: toLabel, digest: skeleton.digest,
      controlKeys: skeleton.controls.map((c) => c.key), capturedBy: AGENT_A,
    });
    await learnAffordance(gui, {
      screenId: fromId,
      control: { role: step.role, name: step.name.toLowerCase(), key },
      outcome: `navigates to "${toLabel}"`,
      resultingScreenId: screenId,
      observedBy: AGENT_A,
    });
    const { report } = await recordAndCheck(
      gui, graph, detectorA, { from: fromId, action: key, to: screenId }, AGENT_A,
    );
    console.log(`A: "${fromLabel}" --[${key}]--> "${toLabel}" (${screenId})`);
    if (report.loop) console.log(`   ⚠ ${report.warning}`);
  }
  await driverA.close();

  // ---------------------------------------------------------------- Agent B
  h("STEP 2 — Agent B COLD-STARTS: recognises screens from memory, no screenshots");
  const driverB = await pickDriver();
  const detectorB = new LoopDetector();

  let visionTokensAvoided = 0;
  let textTokensSpent = 0;
  let screensRecognised = 0;

  const bTree = await driverB.start();
  const bHome = identify(bTree);
  let cur = bHome.screenId;
  let curSkel = bHome.skeleton;

  const stop = { done: false };
  const visited: string[] = [];
  while (!stop.done) {
    const recall = await gui.recallScreen(cur);
    visited.push(cur);
    if (recall.known) {
      screensRecognised++;
      visionTokensAvoided += SCREENSHOT_TOKENS_1080P; // B did NOT screenshot this screen
      const afText = formatAffordances(curSkel, recall.affordances);
      textTokensSpent += approxTokens(curSkel.digest + "\n" + afText); // what B read instead
      console.log(`\nB recognises ${cur} ("${recall.screen?.label}") from memory — NO screenshot`);
      console.log(`  skeleton ~${approxTokens(curSkel.digest)} tok; known affordances:`);
      for (const a of recall.affordances) console.log(`    - ${a.controlKey}: ${a.outcome}${a.resultingScreenId ? ` -> ${a.resultingScreenId}` : ""}`);
    } else {
      console.log(`\nB does not recognise ${cur}; would need to screenshot + explore.`);
      break;
    }

    // Plan the next hop from the stored transition graph (not by clicking around).
    const out = recall.outgoing.find((t) => !detectorB.visited.includes(t.toScreenId));
    const loopCandidate = recall.outgoing.find((t) => detectorB.visited.includes(t.toScreenId));
    if (!out) {
      if (loopCandidate) {
        console.log(`  next known transition ${loopCandidate.action} -> ${loopCandidate.toScreenId} would REVISIT an earlier screen.`);
        console.log(`  ⚠ loop avoided: Agent B stops instead of oscillating Home<->Docs like Agent A did.`);
      } else {
        console.log("  no onward transitions known; done.");
      }
      stop.done = true;
      break;
    }
    // follow the known-good transition (to an unvisited screen)
    const nextTree = await driverB.act(
      out.action.split(":")[0],
      curSkel.controls.find((c) => c.key === out.action)?.name ?? out.action.split(":")[1] ?? "",
    );
    detectorB.step(out.toScreenId, out.action);
    console.log(`  B follows known transition ${out.action} -> ${out.toScreenId} (from memory, no exploration)`);
    const id = identify(nextTree);
    cur = id.screenId;
    curSkel = id.skeleton;
  }
  await driverB.close();

  // ---------------------------------------------------------------- shared datapack
  h("STEP 3 — ONE datapack, two domains: cross-domain recall");
  const q = "where do we store shared memory for the agents?";
  const codeHits = await mnemex.recall(q, { limit: 2 });
  console.log(`recall(${JSON.stringify(q)}) over the SAME datapack returns the CODE agent's decision:`);
  for (const hit of codeHits) console.log(`  [${hit.kind}] ${hit.title}`);
  const screenRecall = await gui.recallScreen(startId);
  console.log(`recallScreen(${startId}) returns the BROWSER agent's screen memory:`);
  console.log(`  [screen] ${screenRecall.screen?.label} with ${screenRecall.affordances.length} affordances, ${screenRecall.outgoing.length} transitions`);

  // ---------------------------------------------------------------- tally
  h("RESULT — vision tokens saved (measured text vs modelled screenshots)");
  console.log(`screenshot basis: ${SCREENSHOT_BASIS}`);
  console.log(`screens Agent B recognised without a screenshot: ${screensRecognised}`);
  console.log(`modelled vision tokens avoided: ${visionTokensAvoided}`);
  console.log(`measured skeleton+affordance tokens Agent B actually read: ${textTokensSpent}`);
  const saved = visionTokensAvoided - textTokensSpent;
  const pct = visionTokensAvoided ? ((saved / visionTokensAvoided) * 100).toFixed(1) : "0";
  console.log(`net vision tokens saved: ${saved} (${pct}% vs screenshots) — measured text, modelled vision, kept separate.`);
  console.log(`\nTwo agents, one Meko datapack: the code agent's reasoning AND the browser agent's`);
  console.log(`screen/affordance/transition memory are shared; the cold agent recalled instead of`);
  console.log(`re-deriving AND re-screenshotting, and avoided the loop. See scripts/impact-gui.ts.`);

  await getDb().close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
