/**
 * End-to-end tests for the Mnemex core: record -> recall -> why -> replay.
 * Runs on the embedded PGlite engine with the offline Meko fallback (no services).
 */
import "dotenv/config";
import { test, before } from "node:test";
import assert from "node:assert/strict";

// Force the embedded engine regardless of any ambient DATABASE_URL.
delete process.env.DATABASE_URL;
process.env.MNEMEX_DB = "pglite";
delete process.env.MEKO_MCP_URL; // -> LocalMekoClient

const { getDb } = await import("../src/db/client.js");
const { ensureSchema } = await import("../src/db/init.js");
const { LocalMekoClient } = await import("../src/mcp/meko-client.js");
const { Mnemex } = await import("../src/core/mnemex.js");

const DATAPACK = "test-pack";
const meko = new LocalMekoClient({ mcpUrl: "", apiKey: "", datapack: DATAPACK });
const mnemex = new Mnemex(meko);

before(async () => {
  await ensureSchema();
});

test("record_decision persists the trace graph and writes back to Meko", async () => {
  const res = await mnemex.recordDecision({
    datapack: DATAPACK,
    agentId: "claude-orchestrator",
    title: "Use Meko datapack for shared memory",
    question: "Where should shared memory live?",
    options: [
      { label: "Local files", cons: "not shared", wasChosen: false },
      { label: "Meko datapack", pros: "shared + searchable", wasChosen: true },
    ],
    chosen: "Meko datapack",
    rationale: "A governed datapack is shared across every agent via one MCP endpoint.",
    confidence: 0.9,
  });
  assert.ok(res.id, "returns a decision id");
  assert.ok(res.mekoItemId, "writes a Meko memory item");
  assert.equal(res.mekoMode, "local");

  const { rows } = await getDb().query("SELECT * FROM decisions WHERE id = $1", [res.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].chosen, "Meko datapack");
});

test("recall retrieves a prior decision instead of re-deriving it", async () => {
  const hits = await mnemex.recall("where does the team store shared memory?", { limit: 5 });
  assert.ok(hits.length >= 1, "recall surfaces at least one item");
  const top = hits[0];
  assert.match(top.text, /datapack/i);
  assert.ok((top.score ?? 0) > 0, "has a positive relevance score");
});

test("why reconstructs options (incl. rejected), evidence and edges", async () => {
  // Record two linked decisions: B supersedes A, citing A as evidence.
  const a = await mnemex.recordDecision({
    datapack: DATAPACK,
    agentId: "claude-orchestrator",
    title: "Decision A: store memory in Meko",
    question: "storage?",
    options: [
      { label: "sqlite", wasChosen: false },
      { label: "meko", wasChosen: true },
    ],
    chosen: "meko",
    rationale: "shared",
  });
  const b = await mnemex.recordDecision({
    datapack: DATAPACK,
    agentId: "cursor-worker-1",
    title: "Decision B: expose via one MCP endpoint",
    question: "access?",
    options: [{ label: "one endpoint", wasChosen: true }],
    chosen: "one endpoint",
    rationale: "builds on A",
    evidence: [{ mekoItemId: a.mekoItemId!, itemKind: "decision", note: "A" }],
    edges: [{ relation: "supersedes", decisionId: a.id }],
  });

  const why = await mnemex.why(a.id);
  assert.ok(why, "why(a) returns a trace");
  // rejected option is preserved — the core auditability claim
  const rejected = why!.options.filter((o) => !o.was_chosen).map((o) => o.label);
  assert.deepEqual(rejected, ["sqlite"]);
  // B shows up as an incoming "supersedes" edge
  assert.equal(why!.incoming.length, 1);
  assert.equal(why!.incoming[0].relation, "supersedes");
  assert.equal(why!.incoming[0].decision.id, b.id);

  // the supersedes edge flipped A's status
  const whyAfter = await mnemex.why(a.id);
  assert.equal(whyAfter!.decision.status, "superseded");

  // B's evidence resolves back to a real Meko item
  const whyB = await mnemex.why(b.id);
  assert.equal(whyB!.evidence.length, 1);
  assert.ok(whyB!.evidence[0].item, "evidence pointer resolves to a Meko item");
});

test("replay_decisions returns the timeline and edges for the datapack", async () => {
  const replay = await mnemex.replayDecisions(DATAPACK);
  assert.ok(replay.decisions.length >= 3);
  assert.ok(replay.edges.some((e) => e.relation === "supersedes"));
  // ordered ascending by creation time
  const times = replay.decisions.map((d) => new Date(d.created_at).getTime());
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

test("record_decision rejects invalid input (zod validation)", async () => {
  await assert.rejects(
    mnemex.recordDecision({ datapack: DATAPACK, agentId: "x", title: "t" }),
    "missing required fields must throw",
  );
});
