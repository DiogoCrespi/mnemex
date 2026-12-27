/**
 * Quiet seeding of the canonical two-agent scenario, shared by the web dashboard
 * (so `npm run web` shows something) and available to any harness that wants data.
 * The narrated, step-by-step version lives in demo.ts.
 */
import type { Mnemex } from "../core/mnemex.js";
import type { MekoClient } from "../mcp/meko-client.js";

export interface SeedResult {
  evidenceId: string;
  decisionAId: string;
  decisionBId: string;
}

/** Records the orchestrator decision, a superseding worker decision, and their evidence. */
export async function seedScenario(mnemex: Mnemex, meko: MekoClient, datapack: string): Promise<SeedResult> {
  const evidence = await meko.putItem({
    kind: "knowledge",
    title: "Benchmark: local file memory causes cold-start re-derivation",
    text: "Agents using per-agent local files re-read ~3-5k tokens of context each cold start because nothing is shared across tools or sessions.",
    tags: ["benchmark", "tokens"],
  });

  const a = await mnemex.recordDecision({
    datapack,
    agentId: "claude-orchestrator",
    title: "Persist agent memory in Meko datapack, not local files",
    question: "Where should the team store shared memory so every agent can read it?",
    options: [
      { label: "Local per-agent files", cons: "not shared; each agent re-derives context", wasChosen: false },
      { label: "Meko datapack over YugabyteDB", pros: "one governed, searchable source for all agents", wasChosen: true },
    ],
    chosen: "Meko datapack over YugabyteDB",
    rationale:
      "A governed datapack gives every agent the same memory + knowledge + decision traces via one MCP endpoint, eliminating cold-start re-derivation.",
    confidence: 0.9,
    evidence: [{ mekoItemId: evidence.id, itemKind: "knowledge", note: "token-waste benchmark" }],
  });

  const b = await mnemex.recordDecision({
    datapack,
    agentId: "cursor-worker-1",
    title: "Expose Meko memory to all agents through one MCP endpoint",
    question: "Given memory lives in Meko, how do heterogeneous agents reach it uniformly?",
    options: [
      { label: "Per-tool bespoke adapters", cons: "N integrations, drift", wasChosen: false },
      { label: "Single shared MCP endpoint", pros: "Claude/Cursor/Codex use the same URL", wasChosen: true },
    ],
    chosen: "Single shared MCP endpoint",
    rationale: "Building on the datapack decision: one MCP URL means every agent reads/writes the same governed memory.",
    confidence: 0.85,
    evidence: [{ mekoItemId: a.mekoItemId!, itemKind: "decision", note: "orchestrator's storage decision" }],
    edges: [{ relation: "supersedes", decisionId: a.id }],
  });

  return { evidenceId: evidence.id, decisionAId: a.id, decisionBId: b.id };
}
