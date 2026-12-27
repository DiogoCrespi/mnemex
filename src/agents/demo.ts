/**
 * Two-agent shared-memory + decision-trace demo — the <5 min video centerpiece.
 *
 * Scenario: a Claude "orchestrator" and a Cursor "worker" collaborate on one project,
 * sharing a single Meko datapack.
 *   1. The orchestrator records a decision (with a rejected option + evidence) into the
 *      shared datapack.
 *   2. The worker — a DIFFERENT agent, cold start — `recall`s it via Meko context_search
 *      instead of re-deriving it (token efficiency), then records a follow-up decision
 *      that supersedes the first.
 *   3. `why()` replays the full rationale + evidence + edge chain across both agents
 *      (auditability), and `replay_decisions` shows the team timeline.
 *
 * Runs end to end against the local embedded DB + offline Meko fallback with zero setup:
 *   npm run demo
 * Point DATABASE_URL / MEKO_MCP_URL at real Yugabyte + Meko to run the identical flow there.
 */

import "dotenv/config";
import { getDb } from "../db/client.js";
import { ensureSchema } from "../db/init.js";
import { mekoFromEnv, type MekoClient } from "../mcp/meko-client.js";
import { Mnemex } from "../core/mnemex.js";
import type { DecisionRecord } from "../traces/decision.js";

const DATAPACK = process.env.MEKO_DATAPACK ?? "mnemex-demo";

function h(title: string) {
  console.log(`\n${"=".repeat(72)}\n${title}\n${"=".repeat(72)}`);
}

async function main() {
  await ensureSchema();
  const meko: MekoClient = mekoFromEnv();
  const mnemex = new Mnemex(meko);

  // Pre-seed one piece of shared knowledge the orchestrator "learned" earlier, so the
  // decision can cite real evidence that lives in the Meko datapack.
  const evidenceItem = await meko.putItem({
    kind: "knowledge",
    title: "Benchmark: local file memory causes cold-start re-derivation",
    text: "Measured that agents using per-agent local files re-read ~3-5k tokens of context each cold start because nothing is shared across tools or sessions.",
    tags: ["benchmark", "tokens"],
  });

  h("STEP 1 — Orchestrator (Claude) records a decision into the shared Meko datapack");
  const orchestratorDecision: DecisionRecord = {
    datapack: DATAPACK,
    agentId: "claude-orchestrator",
    title: "Persist agent memory in Meko datapack, not local files",
    question: "Where should the team store shared memory so every agent can read it?",
    options: [
      { label: "Local per-agent files", cons: "not shared; each agent re-derives context", wasChosen: false },
      {
        label: "Meko datapack over YugabyteDB",
        pros: "one governed, searchable source for all agents",
        wasChosen: true,
      },
    ],
    chosen: "Meko datapack over YugabyteDB",
    rationale:
      "A governed datapack gives every agent the same memory + knowledge + decision traces via one MCP endpoint, eliminating cold-start re-derivation.",
    confidence: 0.9,
    evidence: [
      { mekoItemId: evidenceItem.id, itemKind: "knowledge", note: "token-waste benchmark" },
    ],
    edges: [],
  };
  const rec1 = await mnemex.recordDecision(orchestratorDecision);
  console.log(`recorded decision ${rec1.id}`);
  console.log(`  -> written back to Meko as item ${rec1.mekoItemId} (mode=${rec1.mekoMode})`);

  h("STEP 2 — Worker (Cursor), cold start, RECALLs instead of re-deriving");
  const query = "where do we store shared memory for the agents?";
  const hits = await mnemex.recall(query, { limit: 3 });
  console.log(`recall(${JSON.stringify(query)}) via Meko context_search [mode=${meko.mode}]:`);
  for (const hit of hits) {
    console.log(`  [${hit.score?.toFixed(3)}] (${hit.kind}) ${hit.title}`);
  }
  if (hits.length === 0) throw new Error("demo invariant failed: worker recalled nothing");
  console.log(
    "\nThe worker did NOT re-derive the storage decision — it retrieved the orchestrator's\n" +
      "reasoning from shared memory, then builds on it below.",
  );

  h("STEP 3 — Worker records a follow-up decision that SUPERSEDES the first");
  const workerDecision: DecisionRecord = {
    datapack: DATAPACK,
    agentId: "cursor-worker-1",
    title: "Expose Meko memory to all agents through one MCP endpoint",
    question: "Given memory lives in Meko, how do heterogeneous agents reach it uniformly?",
    options: [
      { label: "Per-tool bespoke adapters", cons: "N integrations, drift", wasChosen: false },
      { label: "Single shared MCP endpoint", pros: "Claude/Cursor/Codex use the same URL", wasChosen: true },
    ],
    chosen: "Single shared MCP endpoint",
    rationale:
      "Building on the datapack decision: one MCP URL means every agent reads/writes the same governed memory with no per-tool glue.",
    confidence: 0.85,
    evidence: [{ mekoItemId: rec1.mekoItemId!, itemKind: "decision", note: "orchestrator's storage decision" }],
    edges: [{ relation: "supersedes", decisionId: rec1.id }],
  };
  const rec2 = await mnemex.recordDecision(workerDecision);
  console.log(`recorded decision ${rec2.id} (supersedes ${rec1.id})`);

  h("STEP 4 — why(): replay the rationale + evidence + edge chain across both agents");
  const why = await mnemex.why(rec1.id);
  if (!why) throw new Error("why() returned nothing");
  console.log(`DECISION  ${why.decision.title}`);
  console.log(`  by ${why.decision.agent_id} | status=${why.decision.status} | confidence=${why.decision.confidence}`);
  console.log(`  question: ${why.decision.question}`);
  console.log(`  chosen:   ${why.decision.chosen}`);
  console.log("  options weighed:");
  for (const o of why.options) {
    console.log(`    - ${o.was_chosen ? "[CHOSEN] " : "[rejected] "}${o.label}${o.cons ? ` (cons: ${o.cons})` : ""}`);
  }
  console.log("  evidence (from Meko datapack):");
  for (const e of why.evidence) {
    console.log(`    - (${e.itemKind}) ${e.item?.title ?? e.mekoItemId}${e.note ? ` — ${e.note}` : ""}`);
  }
  console.log("  graph:");
  for (const i of why.incoming) {
    console.log(`    <- ${i.relation} by "${i.decision.title}" (${i.decision.id})`);
  }
  if (why.incoming.length === 0 && why.outgoing.length === 0) console.log("    (no edges)");

  h("STEP 5 — replay_decisions(): the team timeline");
  const replay = await mnemex.replayDecisions(DATAPACK);
  replay.decisions.forEach((d, i) => {
    console.log(`  ${i + 1}. [${d.status}] ${d.title}  (by ${d.agent_id})`);
  });
  console.log(`  edges: ${replay.edges.map((e) => `${e.src_id.slice(0, 8)} -${e.relation}-> ${e.dst_id.slice(0, 8)}`).join(", ") || "none"}`);

  console.log(
    `\nDone. Two agents shared one ${meko.mode === "local" ? "local " : "Meko "}datapack; a cold agent recalled instead of\n` +
      "re-deriving; and why()/replay reconstructed the reasoning across both. This is the\n" +
      "shared-memory + auditable-decision-trace story end to end.",
  );

  await getDb().close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
