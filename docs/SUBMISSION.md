# Mnemex — Collective Memory & Replayable Decision Traces for Multi-Agent Teams

**ContextCon: Remember Everything** · HackerEarth · Yugabyte / Meko
Team: solo · 100% online · Apache-2.0 · Repo: https://github.com/DiogoCrespi/mnemex · Demo video (<5 min, muted, EN + PT-BR): [`docs/mnemex-demo.mp4`](https://github.com/DiogoCrespi/mnemex/blob/main/docs/mnemex-demo.mp4) · [`docs/mnemex-demo-ptbr.mp4`](https://github.com/DiogoCrespi/mnemex/blob/main/docs/mnemex-demo-ptbr.mp4)

> **One line:** Mnemex gives a team of AI agents — Claude, Cursor, Codex, your own workers,
> **and a browser/computer-use agent** — one shared brain *and a memory of why*. They write
> memory, knowledge, **decision traces**, **and shared UI/screen memory** into a single Meko
> datapack, and any agent or human can later ask "what do we know?", "**why** did we decide
> that?", and "**have I seen this screen, and what does this control do?**" — and get a
> replayable, provenance-backed answer.

> **Fused story:** two agent kinds on one datapack. A **code agent** records replayable
> *decision traces*; a **browser/GUI agent** records *screen + affordance + transition*
> memory. The browser agent recognises a screen from a ~tens-of-tokens text skeleton instead
> of a ~2,765-token screenshot, knows what a control does before clicking, and avoids
> navigation loops — reusing the exact same Meko plumbing. Challenge 01 + 07 + 08 + Best use
> of shared memory.

---

## 1. Problem

Multi-agent systems forget, and they can't explain themselves.

- **They forget.** Each agent starts cold and re-derives context the team already paid for —
  the same files read, the same dead ends explored, the same decisions re-litigated. Memory
  lives in per-tool local files that no other agent can see.
- **They can't explain themselves.** When something goes wrong, nobody can reconstruct *why*
  an agent did what it did, because the reasoning lived in a transcript that is gone. "Why
  did it pick that?" is unanswerable.

Both are the ContextCon open challenges by another name: **token efficiency** and
**auditability**.

## 2. Solution

Mnemex is a thin layer on top of Meko that turns the shared datapack into an **auditable
decision-trace system**. It adds an MCP server exposing four team-facing tools:

- **`record_decision`** — store a decision with the options weighed (including the *rejected*
  ones), the choice, the rationale, confidence, and evidence pointers into Meko items.
  Persisted to YugabyteDB (trace graph) **and** written back into the Meko datapack as a
  searchable `decision` memory via `memory_add`.
- **`recall`** — proxy Meko `context_search` so a cold agent retrieves team knowledge instead
  of re-deriving it.
- **`why`** — replay the rationale + options + evidence + edge chain behind any decision,
  across agents.
- **`replay_decisions`** — the datapack's decision timeline + graph (for the dashboard).

And a **second domain on the same datapack** for browser/computer-use agents (new tools):

- **`remember_screen`** — hash a UI *skeleton* (roles/landmarks/control-labels from the
  DOM/accessibility tree, not raw HTML) into a stable `screen_id` and store it.
- **`recall_screen`** — recognise the current screen from that text skeleton and return its
  known affordances + transitions, so a cold agent acts **without a screenshot**.
- **`record_affordance`** — learn what a control does, recalled *before* acting next time.
- **`record_transition`** — add a "screen A + action → screen B" edge, with a **loop warning**
  when the agent is about to re-enter a screen it already visited.

Most "memory" projects store **facts**. Mnemex stores **reasoning** (decision traces) **and
operational experience** (what each screen/control does) — both auditable, replayable, and
shared across agent kinds. That is the whole pitch.

## 3. How it uses Meko + YugabyteDB + MCP  *(rubric: Meko/Postgres — 30%)*

Mnemex does **not** reinvent storage. Meko is the only context layer, used exactly as the
challenge requires:

- **One datapack per project** holds the team's `memory`, `knowledge`, `artifacts`, and
  `decision` items — relational + vector + graph together — persisted in **YugabyteDB /
  Postgres**. Every agent reads and writes the **same** datapack: literally shared memory.
- **One MCP endpoint.** Claude, Cursor, and Codex connect to the same Meko MCP URL; Mnemex
  adds a thin MCP server of its own that exposes the higher-level decision-trace tools on top
  of Meko's primitives. The integration targets Meko's **real, documented MCP tools**
  (`src/mcp/meko-client.ts`):
  - search → `context_search` (args `query`, `datapack_id`, `limit`)
  - write → `memory_add` (args `text`, `datapack_id`, `metadata`)
  - read → `memory_get_by_id` (args `memory_id`, `datapack_id`)
  - auth → `Authorization: Bearer mko_tkn_…` + a required `User-Agent` header, against
    `https://mcp.mekodata.ai/mcp`.
  (Confirmed from docs.mekodata.ai — MCP Server reference & Datapack API.)
- **Decision rationales become shared context.** Every `record_decision` writes the rationale
  back into the datapack via `memory_add`, so it is vector-searchable by every other agent —
  Meko is the spine, not a bolt-on.
- **Governed sharing** = real "shared memory" — the exact thing the *Best use of shared
  memory* prize rewards.

**Why two stores?** Meko is the source of truth for *searchable* shared context (its
vector/graph search is the point). A normalized relational trace graph on Yugabyte
(`src/db/schema.sql`) gives cheap, exact, ordered queries ("every decision this week and what
each superseded") and makes auditability a verifiable feature, not a prompt. The trace rows
reference Meko items by id, so content is never duplicated.

## 4. The differentiator: replayable decision traces  *(rubric: Innovation — 15%)*

The novel, judge-facing contribution is the **decision-trace graph**:

- Each decision records its **rejected options** (with cons), not just the winner.
- Each decision carries **evidence pointers** into Meko items (the knowledge it was based on).
- Decisions are linked by typed **edges**: `supersedes`, `depends_on`, `reverts`,
  `informed_by`. A `supersedes`/`reverts` edge automatically flips the target's status.
- **`why(id)`** walks those edges + joins evidence + resolves the Meko items to reconstruct
  the full reasoning chain across agents — a decision made by Claude can be explained to, and
  built on by, Cursor.

This is reasoning you can **replay and audit**, not a lost transcript.

And the **GUI/screen-memory domain** is the differentiator almost no one else will have: a
`screen_id` from a normalized DOM/accessibility skeleton (volatile text dropped, so the same
screen recognises across visits), affordance memory recalled *before* acting, a
screen-transition graph, and loop detection — all on the *same* Meko datapack as the code
agent. Computer-use agents stop re-screenshotting and stop looping. It is all **new,
cross-platform code** (Playwright/Chromium, runs on Linux for judges), *inspired by* — not
copied from — a prior Windows-only screen-control project.

## 5. Impact  *(rubric: Impact — 25%)*

Mnemex kills the two universal multi-agent pains and it helps any team **today** (works with
Claude / Cursor / Codex over the one MCP URL they already use).

**Quantified (reproducible via `npm run impact`; full method in `docs/IMPACT.md`):**
a cold agent that `recall`s a prior decision reads **~79–221 tokens** (measured from the live
demo) instead of re-reading **~3,000–5,000 tokens** of raw source to re-derive it (modelled
from this repo's benchmark item and Yugabyte's published Meko benchmark of 216k→2.4k in-scope
tokens, "up to 90% fewer input tokens"). That's a **~94% reduction per cold start**, ~189k
tokens/day and **~5.7M tokens/month** for a modest 50-cold-start/day team. Beyond tokens,
`recall` removes re-reasoning latency and prevents two agents from re-deriving *different*
answers from the same source.

**Vision tokens (reproducible via `npm run impact:gui`):** a browser agent that recalls a
screen reads its **~25-token** skeleton + **~50-token** affordance list instead of a
**2,765-token** 1080p screenshot (Anthropic's documented `(W·H)/750` estimate). In the
`npm run demo:gui` run, Agent B recognised 3 screens with **0 screenshots**, reading **232
measured text tokens** vs **8,295 modelled screenshot tokens** — a **~97% vision-token cut** —
and it avoided the Home↔Docs loop Agent A fell into. The two savings **stack on one datapack**:
decision-recall for the code agent, vision-recall for the browser agent. (Measured text and
modelled screenshot costs are kept strictly separate; see `docs/IMPACT.md`.)

## 6. Technical execution  *(rubric: Tech — 20%)*

- **Clean TypeScript**: a framework-agnostic engine (`src/core/mnemex.ts`) shared by the MCP
  server, the demo, and the tests; typed `DecisionRecord` validated with zod.
- **Real schema** on YugabyteDB/Postgres (`src/db/schema.sql`): agents, decisions,
  decision_options, decision_evidence, decision_edges.
- **Dual DB engine**: `pg` against real Yugabyte via `DATABASE_URL`, or embedded PGlite for a
  zero-setup offline run — same SQL both ways.
- **Dual Meko client**: `RemoteMekoClient` against the real Meko MCP endpoint, or an offline
  `LocalMekoClient` fallback, behind one interface — switching is pure config.
- **GUI/screen-memory domain** (`src/gui/`): new cross-platform TS — pure skeleton/hash,
  affordance + transition logic, a `GuiMemory` that persists through the *same* `MekoClient`,
  and an *optional* Playwright/Chromium driver. The browser is optional by design: everything
  works on a plain `{role,name,children}` tree, so tests and the offline demo path run without
  it, and `demo:gui` falls back to saved snapshots with an honest banner.
- **Live demos**: `npm run demo` (two code agents, cold recall, supersede edge, `why()`
  replay) and `npm run demo:gui` (code agent + browser agent on one datapack; cold screen
  recognition with no screenshot; loop avoided — drives real headless Chromium here).
  **Dashboard** (`npm run web`): timeline + why + recall box. **MCP server** (`npm run mcp`):
  all **8 tools** over stdio. **Tests** (`npm test`): record → recall → why → replay **plus**
  skeleton determinism, affordance recall, and loop detection — all green.
- Public repo, Apache-2.0 (matches open-source Meko), `.env.example`, setup instructions.

## 7. What's live vs. stretch

- **Live:** all **8 MCP tools**; decision-trace graph with rejected options, evidence, and
  supersedes/depends_on/reverts/informed_by edges; `why()` replay; the GUI domain
  (screen_id/skeleton, affordance recall, transition graph, loop detection) sharing the same
  datapack; dashboard; both demos; tests; vision-tokens-saved metric. `npm run demo:gui`
  drives real headless Chromium in this environment.
- **Live behind config:** the real Meko MCP integration (tool names/args/auth confirmed from
  public docs — set `MEKO_MCP_URL` + `MEKO_API_KEY`); real YugabyteDB (set `DATABASE_URL`).
- **Pending-browser:** `npm run demo:gui` needs `npx playwright install chromium` to drive a
  live browser on a judge's machine; without it, it transparently replays saved DOM snapshots
  through the identical pipeline.
- **Stretch:** a GUI panel in the dashboard (screen graph + affordances), consensus voting,
  outcome analytics, self-hosted Yugabyte cluster deployment.

## Rubric checklist

| Weight | Criterion | Where |
|---:|---|---|
| **30%** | Meko / shared context + Postgres | §3 — Meko is the only context layer; `context_search`/`memory_add`/`memory_get_by_id`; one shared datapack over Yugabyte holding **two domains** (decisions + screens/affordances/transitions); rationales and screen memory both written back as Meko items |
| **25%** | Impact / utility | §5 — ~94% input-token cut per cold start **and** ~97% vision-token cut per screen (measured+modelled, `docs/IMPACT.md`); works with Claude/Cursor/Codex **and** browser agents today |
| **20%** | Technical execution / demo / code | §6 — typed TS engines, real schema, dual DB + dual Meko client, optional Playwright driver, two demos + web + mcp (8 tools) + tests all green, Apache-2.0 |
| **15%** | Innovation | §4 — decision-trace graph (rejected options + evidence + typed edges + `why()`) **plus** shared screen/affordance/transition memory with loop detection for computer-use agents |
| **10%** | Video (<5 min) + docs | `docs/VIDEO.md` storyboard (now two-agent fused); README, ARCHITECTURE, RUBRIC_MAP, IMPACT, this writeup |

### Challenge mapping
- **Challenge 01 — shared memory across agents:** two agent *kinds* (code + browser) read/write one Meko datapack.
- **Challenge 07 / 08 — token efficiency & agent context:** decision-recall (~94%) and vision-recall (~97%) savings stack on one store; `recall`/`recall_screen` hand a cold agent exactly what it needs.
- **Best use of shared memory:** governed, multi-writer, **multi-domain** datapack — literal shared memory, demonstrated end to end in `npm run demo:gui`.
