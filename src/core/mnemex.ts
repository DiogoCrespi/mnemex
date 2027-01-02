/**
 * Mnemex core — the decision-trace engine shared by the MCP server, the demo and tests.
 *
 * It does the real work for the four product capabilities:
 *   - recordDecision : persist a DecisionRecord to Postgres/Yugabyte (trace graph) AND
 *                      write its rationale back into the Meko datapack as searchable memory.
 *   - recall         : Meko context_search over the shared datapack (semantic/lexical).
 *   - why            : reconstruct the rationale + evidence + edge chain behind a decision.
 *   - replayDecisions: the datapack's decision timeline + graph edges.
 *
 * Keeping this engine framework-agnostic means the MCP tool handlers are thin wrappers,
 * and the demo/tests can exercise the exact same code without spawning a subprocess.
 */

import { getDb } from "../db/client.js";
import { DecisionRecord, REPLACES, toMekoMemory } from "../traces/decision.js";
import type { MekoClient, MekoItem } from "../mcp/meko-client.js";

export interface RecordDecisionResult {
  id: string;
  mekoItemId: string | null;
  mekoMode: "remote" | "local";
}

/** A recall hit. `status` and `replacedBy` are set when a later decision replaced it. */
export interface RecallHit extends MekoItem {
  status?: "superseded" | "reverted";
  replacedBy?: { id: string; title: string };
}

export interface DecisionRow {
  id: string;
  datapack: string;
  agent_id: string;
  title: string;
  question: string;
  chosen: string;
  rationale: string;
  confidence: number | null;
  status: string;
  meko_item_id: string | null;
  created_at: string;
}

export interface OptionRow {
  label: string;
  pros: string | null;
  cons: string | null;
  was_chosen: boolean;
}

export interface EdgeRow {
  src_id: string;
  dst_id: string;
  relation: string;
}

export interface WhyResult {
  decision: DecisionRow;
  options: OptionRow[];
  evidence: Array<{ mekoItemId: string; itemKind: string; note: string | null; item: MekoItem | null }>;
  /** decisions this one points at (supersedes / depends_on / informed_by / reverts) */
  outgoing: Array<{ relation: string; decision: Pick<DecisionRow, "id" | "title" | "chosen"> }>;
  /** decisions that point at this one (e.g. a later decision that superseded it) */
  incoming: Array<{ relation: string; decision: Pick<DecisionRow, "id" | "title" | "chosen"> }>;
}

export interface ReplayResult {
  datapack: string;
  decisions: DecisionRow[];
  edges: EdgeRow[];
}

export class Mnemex {
  constructor(private meko: MekoClient) {}

  get mekoMode(): "remote" | "local" {
    return this.meko.mode;
  }

  /** Ensure an agent row exists (idempotent). */
  private async ensureAgent(id: string): Promise<void> {
    const kind = id.includes("cursor")
      ? "cursor"
      : id.includes("codex")
        ? "codex"
        : id.includes("claude")
          ? "claude"
          : "worker";
    await getDb().query(
      `INSERT INTO agents (id, display_name, kind) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO NOTHING`,
      [id, id, kind],
    );
  }

  /**
   * Record a decision: writes the trace graph to Postgres/Yugabyte and the rationale
   * back into the Meko datapack as a searchable `decision` memory item.
   */
  async recordDecision(input: unknown): Promise<RecordDecisionResult> {
    const record: DecisionRecord = DecisionRecord.parse(input);
    const db = getDb();

    await this.ensureAgent(record.agentId);

    // 1. Write the rationale back into Meko so other agents can recall it.
    // Name the memories this one replaces, so recall can tell current from outdated.
    const replaces = [];
    for (const edge of record.edges) {
      if (edge.relation !== "supersedes" && edge.relation !== "reverts") continue;
      const { rows } = await db.query<{ meko_item_id: string | null }>(
        `SELECT meko_item_id FROM decisions WHERE id = $1`,
        [edge.decisionId],
      );
      if (!rows[0]) throw new Error(`cannot ${edge.relation}: no decision with id ${edge.decisionId}`);
      if (rows[0].meko_item_id) replaces.push({ relation: edge.relation, mekoItemId: rows[0].meko_item_id });
    }
    const memory = toMekoMemory(record, replaces);
    const mekoItem = await this.meko.putItem({
      kind: "decision",
      title: memory.title,
      text: memory.text,
      tags: memory.tags,
    });

    // 2. Persist the normalized decision row.
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO decisions (datapack, agent_id, title, question, chosen, rationale, confidence, meko_item_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        record.datapack,
        record.agentId,
        record.title,
        record.question,
        record.chosen,
        record.rationale,
        record.confidence ?? null,
        mekoItem.id,
      ],
    );
    const decisionId = rows[0].id;

    // 3. Options (including the rejected ones — this is what makes it auditable).
    for (const opt of record.options) {
      await db.query(
        `INSERT INTO decision_options (decision_id, label, pros, cons, was_chosen)
         VALUES ($1, $2, $3, $4, $5)`,
        [decisionId, opt.label, opt.pros ?? null, opt.cons ?? null, opt.wasChosen],
      );
    }

    // 4. Evidence pointers into Meko items.
    for (const ev of record.evidence) {
      await db.query(
        `INSERT INTO decision_evidence (decision_id, meko_item_id, item_kind, note)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (decision_id, meko_item_id) DO NOTHING`,
        [decisionId, ev.mekoItemId, ev.itemKind, ev.note ?? null],
      );
    }

    // 5. Graph edges to other decisions (supersedes / depends_on / reverts / informed_by).
    for (const edge of record.edges) {
      await db.query(
        `INSERT INTO decision_edges (src_id, dst_id, relation) VALUES ($1, $2, $3)
         ON CONFLICT (src_id, dst_id, relation) DO NOTHING`,
        [decisionId, edge.decisionId, edge.relation],
      );
      // A supersedes/reverts edge flips the status of the target decision.
      if (edge.relation === "supersedes") {
        await db.query(`UPDATE decisions SET status = 'superseded' WHERE id = $1`, [edge.decisionId]);
      } else if (edge.relation === "reverts") {
        await db.query(`UPDATE decisions SET status = 'reverted' WHERE id = $1`, [edge.decisionId]);
      }
    }

    return { id: decisionId, mekoItemId: mekoItem.id, mekoMode: this.meko.mode };
  }

  /** Semantic recall over the shared Meko datapack (cold agents retrieve instead of re-deriving). */
  async recall(query: string, opts: { limit?: number } = {}): Promise<RecallHit[]> {
    const hits = await this.meko.contextSearch(query, opts);
    if (!hits.some((h) => h.kind === "decision")) return hits;

    // Search ranks by similarity, so an outdated decision can come first. Put the decision
    // that replaced it ahead of it, and label the old one.
    const byId = new Map<string, MekoItem>();
    const next = new Map<string, { id: string; status: "superseded" | "reverted" }>();
    for (const item of await this.meko.listItems({ limit: 5000 })) {
      byId.set(item.id, item);
      for (const [, verb, oldId] of item.text.matchAll(REPLACES)) {
        next.set(oldId, { id: item.id, status: verb === "Reverts" ? "reverted" : "superseded" });
      }
    }
    const out = new Map<string, RecallHit>();
    for (const hit of hits) {
      const first = next.get(hit.id);
      if (!first) {
        if (!out.has(hit.id)) out.set(hit.id, hit);
        continue;
      }
      let id = first.id;
      const seen = new Set([hit.id, id]);
      for (let n = next.get(id); n && !seen.has(n.id); n = next.get(id)) seen.add((id = n.id));
      const current = hits.find((h) => h.id === id) ?? byId.get(id)!;
      if (!out.has(id)) out.set(id, { ...current, kind: "decision" });
      out.set(hit.id, { ...hit, status: first.status, replacedBy: { id, title: current.title } });
    }
    return [...out.values()].slice(0, opts.limit ?? 5);
  }

  /** Reconstruct the rationale + evidence + edge chain behind a decision. */
  async why(decisionId: string): Promise<WhyResult | null> {
    const db = getDb();
    const { rows: decRows } = await db.query<DecisionRow>(
      `SELECT * FROM decisions WHERE id = $1`,
      [decisionId],
    );
    const decision = decRows[0];
    if (!decision) return null;

    const { rows: options } = await db.query<OptionRow>(
      `SELECT label, pros, cons, was_chosen FROM decision_options WHERE decision_id = $1
       ORDER BY was_chosen DESC, label`,
      [decisionId],
    );

    const { rows: evRows } = await db.query<{ meko_item_id: string; item_kind: string; note: string | null }>(
      `SELECT meko_item_id, item_kind, note FROM decision_evidence WHERE decision_id = $1`,
      [decisionId],
    );
    const evidence = [];
    for (const ev of evRows) {
      const item = await this.meko.getItem(ev.meko_item_id).catch(() => null);
      evidence.push({ mekoItemId: ev.meko_item_id, itemKind: ev.item_kind, note: ev.note, item });
    }

    const { rows: outRows } = await db.query<EdgeRow & Pick<DecisionRow, "title" | "chosen">>(
      `SELECT e.src_id, e.dst_id, e.relation, d.title, d.chosen
       FROM decision_edges e JOIN decisions d ON d.id = e.dst_id
       WHERE e.src_id = $1`,
      [decisionId],
    );
    const { rows: inRows } = await db.query<EdgeRow & Pick<DecisionRow, "title" | "chosen">>(
      `SELECT e.src_id, e.dst_id, e.relation, d.title, d.chosen
       FROM decision_edges e JOIN decisions d ON d.id = e.src_id
       WHERE e.dst_id = $1`,
      [decisionId],
    );

    return {
      decision,
      options,
      evidence,
      outgoing: outRows.map((r) => ({
        relation: r.relation,
        decision: { id: r.dst_id, title: r.title, chosen: r.chosen },
      })),
      incoming: inRows.map((r) => ({
        relation: r.relation,
        decision: { id: r.src_id, title: r.title, chosen: r.chosen },
      })),
    };
  }

  /** The datapack's decision timeline + graph edges (for the dashboard / replay). */
  async replayDecisions(datapack: string): Promise<ReplayResult> {
    const db = getDb();
    const { rows: decisions } = await db.query<DecisionRow>(
      `SELECT * FROM decisions WHERE datapack = $1 ORDER BY created_at ASC`,
      [datapack],
    );
    const { rows: edges } = await db.query<EdgeRow>(
      `SELECT e.src_id, e.dst_id, e.relation FROM decision_edges e
       JOIN decisions d ON d.id = e.src_id WHERE d.datapack = $1`,
      [datapack],
    );
    return { datapack, decisions, edges };
  }
}
