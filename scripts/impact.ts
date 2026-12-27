/**
 * Impact measurement for Mnemex — "tokens saved by recall vs. re-derivation".
 *
 * This runs the real two-agent scenario (same code as `npm run demo`) against the
 * embedded DB + offline Meko, then reports two things, kept strictly separate so the
 * honest part and the modelled part are never conflated:
 *
 *   MEASURED (exact, from the real strings the demo produces):
 *     - distilled_decision_tokens — the size of the ONE decision item a cold worker
 *       retrieves to learn "where do we store shared memory + why" (what `recall` hands
 *       back instead of raw source).
 *     - recall_payload_tokens — the size of the full top-k `recall` result the worker
 *       actually consumes.
 *
 *   MODELLED (re-derivation baseline, with stated assumptions):
 *     A cold worker WITHOUT shared memory doesn't read the distilled decision — it must
 *     re-read and re-reason over the RAW source the orchestrator already processed to
 *     reach that decision (files, prior transcripts, tool output). The demo's source
 *     corpus is synthetic and tiny, so we do NOT pretend to measure that; we model it
 *     from published anchors (see below) and compute savings against the measured
 *     distilled size.
 *
 * Anchors for the re-derivation baseline:
 *   - This repo's own seeded benchmark item: agents on per-agent local files re-read
 *     ~3-5k tokens of context per cold start because nothing is shared.
 *   - Yugabyte's published Meko benchmark (meko_design datapack): ~2,400 tokens sent via
 *     context_search where ~216,000 were in scope; Yugabyte reports "up to 90% fewer
 *     input tokens" for agentic workloads.
 *
 * Token counts use the standard ~4-chars-per-token heuristic (OpenAI/Anthropic rule of
 * thumb) for the measured side. No tokenizer dependency is added.
 *
 * Run:  npx tsx scripts/impact.ts     (or: npm run impact)
 */

import { ensureSchema } from "../src/db/init.js";
import { getDb } from "../src/db/client.js";
import { mekoFromEnv, type MekoClient } from "../src/mcp/meko-client.js";
import { Mnemex } from "../src/core/mnemex.js";
import { seedScenario } from "../src/agents/seed.js";

const DATAPACK = process.env.MEKO_DATAPACK ?? "mnemex-impact";

/** ~4 chars/token heuristic, applied identically to both sides. */
function tokens(s: string): number {
  return Math.ceil(s.length / 4);
}

async function main() {
  await ensureSchema();
  const meko: MekoClient = mekoFromEnv();
  const mnemex = new Mnemex(meko);
  const seed = await seedScenario(mnemex, meko, DATAPACK);

  // --- MEASURED (exact) ------------------------------------------------------
  const query = "where do we store shared memory for the agents?";
  const hits = await mnemex.recall(query, { limit: 3 });

  // What the worker retrieves instead of re-deriving: the single distilled decision item.
  const priorWhy = await mnemex.why(seed.decisionAId);
  const d = priorWhy!.decision;
  const distilled = `${d.title}\nQ: ${d.question}\nChosen: ${d.chosen}\nWhy: ${d.rationale}`;
  const distilledTokens = tokens(distilled);

  // The full top-k recall payload actually consumed (title + text of each hit).
  const recallPayload = hits.map((h) => `${h.title}\n${h.text}`).join("\n\n");
  const recallTokens = tokens(recallPayload);

  // --- MODELLED re-derivation baseline (assumptions stated) ------------------
  const REDERIVE_LOW = 3000;  // repo benchmark item: 3k tokens re-read per cold start
  const REDERIVE_MID = 4000;  // midpoint
  const REDERIVE_HIGH = 5000; // repo benchmark item: 5k
  const COLDSTARTS_PER_DAY = 50; // modest team: a few agents, a handful of sessions each

  const savedPerColdstartMid = REDERIVE_MID - recallTokens;
  const pctMid = ((savedPerColdstartMid / REDERIVE_MID) * 100).toFixed(1);
  const dailySaved = savedPerColdstartMid * COLDSTARTS_PER_DAY;

  const out = {
    measured_exact: {
      query,
      recall_hits: hits.length,
      distilled_decision_tokens: distilledTokens,
      recall_payload_tokens: recallTokens,
      note: "These are what a cold worker reads via recall. Measured from the real demo strings (~4 chars/token).",
    },
    modelled_rederivation: {
      rederive_tokens_per_coldstart_range: [REDERIVE_LOW, REDERIVE_HIGH],
      rederive_tokens_per_coldstart_mid: REDERIVE_MID,
      anchors: "repo benchmark item (3-5k/cold start); Yugabyte Meko benchmark 216k->2.4k in-scope (~99%), 'up to 90% fewer input tokens'.",
    },
    savings: {
      tokens_saved_per_coldstart_mid: savedPerColdstartMid,
      reduction_pct_mid: Number(pctMid),
      assumed_coldstarts_per_day: COLDSTARTS_PER_DAY,
      est_tokens_saved_per_day: dailySaved,
      est_tokens_saved_per_month: dailySaved * 30,
      formula: "saved = rederive_per_coldstart - recall_payload_tokens; identical heuristic both sides.",
    },
  };

  console.log(JSON.stringify(out, null, 2));
  await getDb().close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
