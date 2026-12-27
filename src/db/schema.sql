-- Mnemex decision-trace schema for YugabyteDB / PostgreSQL.
-- Yugabyte is Postgres wire-compatible, so this runs unchanged on either.
-- Meko owns the memory/knowledge/vector datapack; Mnemex adds a governed,
-- queryable decision-trace graph that references Meko datapack items by id.

CREATE TABLE IF NOT EXISTS agents (
    id           TEXT PRIMARY KEY,              -- e.g. "claude-orchestrator", "cursor-worker-1"
    display_name TEXT NOT NULL,
    kind         TEXT NOT NULL,                 -- claude | cursor | codex | worker
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One decision made by one agent, with the reasoning that produced it.
CREATE TABLE IF NOT EXISTS decisions (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    datapack     TEXT NOT NULL,                 -- Meko datapack this decision belongs to
    agent_id     TEXT NOT NULL REFERENCES agents(id),
    title        TEXT NOT NULL,                 -- short label: "Use connection pooling"
    question     TEXT NOT NULL,                 -- what was being decided
    chosen       TEXT NOT NULL,                 -- the option taken
    rationale    TEXT NOT NULL,                 -- why (natural language, becomes vector memory in Meko)
    confidence   REAL,                          -- 0..1
    status       TEXT NOT NULL DEFAULT 'open',  -- open | confirmed | reverted | superseded
    meko_item_id TEXT,                           -- id of the Meko memory item this decision was written back as
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Options the agent weighed (including the rejected ones — this is what makes it auditable).
CREATE TABLE IF NOT EXISTS decision_options (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    decision_id  UUID NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
    label        TEXT NOT NULL,
    pros         TEXT,
    cons         TEXT,
    was_chosen   BOOLEAN NOT NULL DEFAULT false
);

-- Evidence a decision was based on: pointers into the Meko datapack (memory/knowledge/artifact ids).
CREATE TABLE IF NOT EXISTS decision_evidence (
    decision_id  UUID NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
    meko_item_id TEXT NOT NULL,                 -- id of a Meko datapack item (memory/knowledge/artifact)
    item_kind    TEXT NOT NULL,                 -- memory | knowledge | artifact | decision
    note         TEXT,
    PRIMARY KEY (decision_id, meko_item_id)
);

-- The trace graph: how decisions relate (supersedes, depends_on, reverts, informed_by).
CREATE TABLE IF NOT EXISTS decision_edges (
    src_id       UUID NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
    dst_id       UUID NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
    relation     TEXT NOT NULL,                 -- supersedes | depends_on | reverts | informed_by
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (src_id, dst_id, relation)
);

-- Outcomes recorded later, closing the loop (did the decision work out?).
CREATE TABLE IF NOT EXISTS decision_outcomes (
    decision_id  UUID NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
    observed_by  TEXT NOT NULL REFERENCES agents(id),
    result       TEXT NOT NULL,                 -- success | failure | partial
    detail       TEXT,
    observed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (decision_id, observed_by, observed_at)
);

CREATE INDEX IF NOT EXISTS idx_decisions_datapack ON decisions(datapack, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_decisions_agent    ON decisions(agent_id);
CREATE INDEX IF NOT EXISTS idx_edges_dst          ON decision_edges(dst_id);

-- ---------------------------------------------------------------------------
-- Local Meko fallback store.
--
-- In production the shared searchable context lives in a Meko datapack (vector +
-- graph) reached over the Meko MCP endpoint — see src/mcp/meko-client.ts. When no
-- MEKO_MCP_URL is configured (offline dev / CI / the demo), Mnemex keeps the *same*
-- MekoClient interface but persists items here instead, so `recall` still works end
-- to end against one shared store. `recall` then ranks lexically (clearly marked as
-- a fallback) rather than via Meko's vector search.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS meko_items (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    datapack     TEXT NOT NULL,
    kind         TEXT NOT NULL,                 -- memory | knowledge | artifact | decision
    title        TEXT NOT NULL,
    text         TEXT NOT NULL,
    tags         TEXT[] NOT NULL DEFAULT '{}',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_meko_items_datapack ON meko_items(datapack, created_at DESC);
