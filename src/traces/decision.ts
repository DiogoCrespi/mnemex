/**
 * DecisionRecord — the core unit that makes multi-agent reasoning auditable.
 *
 * A decision is persisted two ways, on purpose:
 *   1. As structured rows in YugabyteDB (see src/db/schema.sql) for the trace graph.
 *   2. As a `decision`-kind item in the Meko datapack, so its rationale becomes
 *      searchable shared memory that other agents retrieve via Meko `context_search`.
 */

import { z } from "zod";

export const DecisionOption = z.object({
  label: z.string(),
  pros: z.string().optional(),
  cons: z.string().optional(),
  wasChosen: z.boolean().default(false),
});
export type DecisionOption = z.infer<typeof DecisionOption>;

export const DecisionRecord = z.object({
  datapack: z.string(),
  agentId: z.string(),
  title: z.string(),
  question: z.string(),
  options: z.array(DecisionOption).min(1),
  chosen: z.string(),
  rationale: z.string(),
  confidence: z.number().min(0).max(1).optional(),
  /** ids of Meko datapack items this decision was based on */
  evidence: z
    .array(z.object({ mekoItemId: z.string(), itemKind: z.string(), note: z.string().optional() }))
    .default([]),
  /** links to other decisions: {relation, decisionId} */
  edges: z
    .array(z.object({ relation: z.enum(["supersedes", "depends_on", "reverts", "informed_by"]), decisionId: z.string() }))
    .default([]),
});
export type DecisionRecord = z.infer<typeof DecisionRecord>;

/** Render a DecisionRecord as the memory text stored in Meko (so it is vector-searchable). */
/** Line that ties a decision memory to the one it replaces. Kept in the text because
 *  Meko's `memory_get_all` returns text without metadata. */
export const REPLACES = /^(Supersedes|Reverts) memory: (\S+)$/gm;

export function toMekoMemory(
  d: DecisionRecord,
  replaces: Array<{ relation: "supersedes" | "reverts"; mekoItemId: string }> = [],
): { title: string; text: string; tags: string[] } {
  const rejected = d.options.filter((o) => !o.wasChosen).map((o) => o.label);
  return {
    title: `Decision: ${d.title}`,
    text:
      `Q: ${d.question}\n` +
      `Chosen: ${d.chosen}\n` +
      (rejected.length ? `Rejected: ${rejected.join(", ")}\n` : "") +
      `Why: ${d.rationale}` +
      replaces.map((r) => `\n${r.relation === "reverts" ? "Reverts" : "Supersedes"} memory: ${r.mekoItemId}`).join(""),
    tags: ["decision", d.agentId],
  };
}

/**
 * Shape of a replayed "why" chain. Implemented in src/core/mnemex.ts (`Mnemex.why`),
 * which walks decision_edges and joins evidence + Meko items; see `WhyResult` there for
 * the richer runtime result.
 */
export interface TraceReplay {
  root: string; // decision id
  chain: Array<{ id: string; title: string; relation: string }>;
}
