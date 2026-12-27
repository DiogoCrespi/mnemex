# Mnemex architecture

## Layers
1. **MCP clients** — Claude, Cursor, Codex, custom workers, **and browser/computer-use agents**. They connect to Meko's single MCP URL *and* to the Mnemex MCP server (which adds decision-trace *and* GUI/screen-memory tools).
2. **Mnemex MCP server** (`src/mcp/server.ts`) — stateless TS service exposing 8 tools: the decision-trace four (`record_decision`, `recall`, `why`, `replay_decisions`) and the GUI four (`remember_screen`, `recall_screen`, `record_affordance`, `record_transition`).
3. **Meko** — the required context layer. One datapack per project holds `memory`, `knowledge`, `artifacts`, and `decision` items (relational + vector + graph). Accessed via Meko MCP + Datapack API (`src/mcp/meko-client.ts`).
4. **YugabyteDB / PostgreSQL** — Meko persists the datapack here; Mnemex adds the normalized decision-trace graph (`src/db/schema.sql`) for fast timeline/graph queries and auditing.

## Data flow for a decision
```
agent -> record_decision ->  INSERT decisions/options/evidence/edges  (Yugabyte)
                        \->  meko.putItem(toMekoMemory(record))        (Meko datapack, vector-searchable)

other agent -> recall("...") -> meko.contextSearch -> returns the earlier decision as memory
             (no re-derivation; fewer tokens)

anyone -> why(id) -> walk decision_edges + join decision_evidence + Meko items -> rationale chain
```

## Second domain: Shared UI / Affordance + Screen-Transition memory (`src/gui/`)
A browser/GUI agent shares the **same** Meko datapack as the code agents — not a separate
store. The GUI domain is pure new TypeScript on top of the existing `MekoClient`:

```
browser agent -> remember_screen(tree) -> buildSkeleton -> screen_id hash
                                        \-> GuiMemory.putItem (kind='screen')   (SAME datapack)
              -> record_affordance(...) -> GuiMemory.putItem (kind='affordance')
              -> record_transition(...) -> GuiMemory.putItem (kind='transition') + loop check

cold agent    -> recall_screen(tree) -> screen_id -> context_search(screen_id) -> filter
                 -> known skeleton + affordances + outgoing transitions (NO screenshot)
```

- **`skeleton.ts`** reduces an accessibility/DOM tree (`{role,name,children}`) to a structural
  digest — landmarks, headings and control labels, with volatile content dropped — and hashes
  it to a stable `screen_id`. Pure and deterministic, so it is fully testable offline.
- **`affordance.ts`** records/recalls what a control does (recall-before-acting).
- **`transitions.ts`** is the screen→screen graph + a `LoopDetector` that flags revisits and
  repeated edges.
- **`gui-memory.ts`** persists all three as ordinary Meko memories tagged
  `mnemex_kind = screen|affordance|transition` through the same `MekoClient` the decision
  traces use — reads ride on Meko `context_search`, keyed by `screen_id`. No storage fork.
- **`browser.ts`** is an *optional* Playwright/Chromium driver that derives the tree from the
  live DOM via one `page.evaluate`; everything else works on a plain tree, so tests and the
  offline demo path use saved snapshots and never need a browser.

This is the token win for computer-use agents: a cold agent reads tens–hundreds of tokens of
text skeleton + affordances instead of a ~2,765-token 1080p screenshot per screen, and uses
the transition graph to avoid loops.

## Why two stores, not one?
Meko is the source of truth for *searchable* shared context (its vector/graph search is the point).
The relational trace tables give cheap, exact, ordered queries ("show every decision this week,
and what each one superseded") and make auditability a first-class, verifiable feature rather than
a prompt. They reference Meko items by id, so there is no duplication of the content itself.

## Running Meko
- **Cloud (free tier):** sign up at `cloud.mekodata.ai/signup`; registering for the hackathon grants free Meko access, with extra credits via the Meko Discord. Put the MCP URL + key + datapack name in `.env`.
- **Self-host (Apache-2.0):** install open-source Meko (one-command install documented at docs.mekodata.ai) pointing at a local YugabyteDB; no account needed. Good for a fully offline demo.

## Relationship to the author's prior work
Mnemex is the hackathon-framed, Postgres/Yugabyte + MCP evolution of an existing personal system
(a Python cross-agent memory/history indexer that unified Claude Code, Cursor, Codex, Antigravity
and OpenCode sessions into one searchable store with GraphRAG entity extraction). That proved the
*idea* — one brain across many agents — on local SQLite. Mnemex moves it onto Meko's governed,
multi-writer datapack so the memory is genuinely *shared* and adds the decision-trace graph, which
is the novel, judge-facing contribution. No private data from the prior system is used.

The `src/gui/` domain is likewise *inspired by* a separate pre-existing personal project — a
Windows-only screen-control server (UIA/WinRT) with screen memory and affordance inference. None
of that code is imported or copied: `src/gui/` is all new, cross-platform TypeScript written for
this hackathon (Playwright/Chromium, runs on Linux for judges), reusing only the *concepts*
(screen_id, affordance memory, transition graph, loop detection) re-expressed on Meko + the DOM.
