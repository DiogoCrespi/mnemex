# Mnemex — Collective Memory & Replayable Decision Traces for Multi-Agent Teams

> Built for **ContextCon: Remember Everything** (HackerEarth · Yugabyte / Meko).
> Every project's context layer is **Meko** (governed datapacks over YugabyteDB), consumed through a **single MCP endpoint**.

**One line:** Mnemex gives a team of AI agents — Claude, Cursor, Codex, your own workers, **and a browser/computer-use agent** — one shared brain. They write memory, knowledge, *decision traces*, **and shared UI/screen memory** into a single Meko datapack, so any agent (or a human) can later ask "what do we know?", "*why* did we decide that?", and "**have I seen this screen, and what does this button do?**" — and get a replayable, provenance-backed answer.

Two domains, one datapack:
- **Code agents** share collective memory + replayable *decision traces* (record / recall / why / replay).
- **Browser/GUI agents** share *screen + affordance + transition memory*: recognise a screen from a tiny text skeleton (`screen_id`) instead of a screenshot, know what a control does before clicking it, and avoid navigation loops. A cold agent reads **~tens of tokens** of text instead of a **~2,765-token** 1080p screenshot.

---

## Demo

![Mnemex dashboard — decision trace graph + why() inspector](docs/mnemex-demo.gif)

> A short loop of the live dashboard: two agents' decisions, the supersedes edge, and the `why()` inspector reconstructing the rationale + rejected option + Meko evidence.
> The full muted screencast (EN + PT-BR, ~70s) and the pitch deck are in [`docs/`](docs/).

---

## The problem

Multi-agent systems forget. Each agent starts cold and re-derives context the team already paid for — the same files read, the same dead ends explored, the same decisions re-litigated. When something goes wrong, nobody can reconstruct *why* an agent did what it did, because the reasoning lived in a transcript that is gone.

Mnemex fixes both:
1. **Collective memory** — one governed datapack is the single source of truth every agent reads and writes, across tools and sessions.
2. **Decision traces** — every consequential action is recorded as a `DecisionRecord` (inputs considered → options → chosen option → rationale → outcome), linked into a graph you can replay and audit.

This directly answers the hackathon's two open challenges: **auditability** and **token efficiency** (agents stop re-reading what the team already summarized).

## Why it's built on Meko

Mnemex does **not** reinvent storage. It uses Meko as its context layer exactly as the challenge requires:

- **One datapack per project** holds the team's `memory`, `knowledge`, `traces`, and `artifacts` — relational + vector + graph together, persisted in **YugabyteDB/Postgres**.
- **One MCP endpoint.** Claude, Cursor, and Codex connect to the same Meko MCP URL; Mnemex adds a thin MCP server of its own that exposes higher-level *decision-trace* tools (`record_decision`, `replay_decisions`, `why`) on top of Meko's primitives (`context_search`, datapack read/write).
- **Governed sharing.** The datapack is shared with the whole agent team, so "shared memory" is literal — the exact thing the *Best use of shared memory* prize rewards.

## Architecture

```
┌────────────┐   ┌────────────┐   ┌────────────┐
│  Claude    │   │  Cursor    │   │  Codex /   │   AI agents (MCP clients)
│  agent     │   │  agent     │   │  workers   │
└─────┬──────┘   └─────┬──────┘   └─────┬──────┘
      │  MCP            │  MCP           │  MCP
      └─────────────────┼────────────────┘
                        ▼
        ┌───────────────────────────────┐
        │   Mnemex MCP server (TS)       │  record_decision / replay / why
        │   decision-trace layer         │  provenance graph, consensus
        └───────────────┬───────────────┘
                        │  Meko MCP + Datapack API
                        ▼
        ┌───────────────────────────────┐
        │   Meko  (datapacks)            │  memory · knowledge · traces · artifacts
        │   on  YugabyteDB / Postgres    │  relational + vector + graph
        └───────────────────────────────┘
```

## Second domain: Shared UI / Affordance + Screen-Transition memory

The same Meko datapack also serves **browser / computer-use agents**. A vision-based agent
re-screenshots every screen (~2,765 tokens/1080p frame), re-discovers every button by
clicking it, and oscillates in navigation loops. Mnemex gives those agents collective memory
too, as a second domain on the *same* datapack (new tools: `remember_screen`, `recall_screen`,
`record_affordance`, `record_transition`):

- **`screen_id`** — a stable hash of a normalized UI *skeleton* (roles, landmarks, control
  labels derived from the DOM/accessibility tree, **not** raw HTML and **not** volatile body
  text). An agent recognises "I've seen this screen" from a few hundred tokens of text.
- **affordance memory** — what a control *does*, learned from experience and recalled *before*
  acting, so a cold agent skips the trial click + screenshot.
- **screen-transition graph + loop detection** — "screen A + action → screen B" edges, with a
  warning when an agent is about to re-enter a screen it already visited this run.

`npm run demo:gui` shows Agent A (browser) exploring a site and walking into a Home↔Docs loop,
then Agent B cold-starting, recognising every screen from the stored skeleton **without a
screenshot**, following the known transitions, and **avoiding the loop** — all while the code
agent's decision traces sit in the same datapack. In that run the cold agent reads 232 tokens of
text. Three 1080p screenshots would cost about 8,295 by the published formula, so the estimated
saving is 97% (see `npm run impact:gui`). This is all **new, cross-platform code** written for this
hackathon (Playwright/Chromium on Linux/Mac/Win); it is *inspired by* — not copied from — the
author's prior Windows-only screen-control work, which is not used here.

### Mapping to the ContextCon challenges
- **Challenge 01 (shared memory across agents)** — two different agent *kinds* read/write one datapack.
- **Challenge 07 / 08 (token efficiency & agent context)** — a recall costs about 235 tokens, counted from the demo text. The savings (~94% and ~97%) are estimates: they compare with an assumed 4,000 tokens of re-reading and with the screenshot formula, not with a measured agent run.
- **Best use of shared memory** — governed, multi-writer, multi-domain datapack is literal shared memory.

## Quick start

Runs with **zero setup** — no `.env`, no database server, no Meko account. Mnemex falls
back to an embedded Postgres (PGlite) and an offline Meko store so the whole flow runs locally.

```bash
npm install
npm run build                # type-check (tsc) — passes clean
npm test                     # record -> recall -> why -> replay tests (PGlite, offline)
npm run demo                 # the two-agent shared-memory + decision-trace demo (code agents)
npm run demo:gui             # NEW: code agent + browser/GUI agent sharing ONE datapack
npm run impact               # measure tokens saved by recall vs. re-derivation (see docs/IMPACT.md)
npm run impact:gui           # NEW: measure VISION tokens saved (skeleton vs screenshot)
npm run web                  # read-only dashboard at http://localhost:8787 (seeds itself)
npm run mcp:http             # one MCP address for every agent: http://127.0.0.1:8788/mcp (8 tools)
npm run mcp                  # the same server over stdio, for a single agent
```

`npm run demo:gui` drives **real headless Chromium** (Playwright) over a local fixture site
when the browser binary is present (`npx playwright install chromium`), and **transparently
falls back** to replaying saved DOM snapshots through the identical pipeline when it isn't —
so it always runs for a judge, browser or no browser. The banner states which path ran.
`npm run impact:gui` is browser-free and deterministic by design.

### Several agents, one memory

Start `npm run mcp:http` once and give every agent the same address. For Claude Code:

```bash
claude mcp add --transport http mnemex http://127.0.0.1:8788/mcp
```

Cursor and any other client that supports HTTP MCP servers use the same URL. Agents see each
other's writes immediately, and the data stays in `.mnemex-data` between runs. The server only
accepts local clients.

When a decision has been superseded or reverted, `recall` lists the current one first and marks the
old one with `status` and `replacedBy`. `test/shared.test.ts` checks this with two connected agents.

### Going live on real Meko + YugabyteDB

```bash
cp .env.example .env         # set MEKO_MCP_URL + MEKO_API_KEY and/or DATABASE_URL
npm run db:init              # applies src/db/schema.sql to your Yugabyte/Postgres
```

- **DB engine** is auto-selected: `DATABASE_URL` set → real Postgres/YugabyteDB (via `pg`);
  otherwise → embedded PGlite. Force with `MNEMEX_DB=pg|pglite`. Set `PGLITE_DIR` to keep
  the embedded store between runs. Only one process can open it at a time; to share the decision graph between
  processes or machines, use `DATABASE_URL`.
- **Meko**: set `MEKO_MCP_URL` → the real remote Meko MCP endpoint; leave it empty → offline
  fallback. The two share one interface, so switching is pure config.

### Getting Meko (free)
- Sign up for **Meko Cloud** free tier at `https://cloud.mekodata.ai/signup` (the hackathon grants free Meko access on registration; extra credits via the Meko Discord), **or**
- Run **open-source Meko** (Apache-2.0, no account) locally. See `docs/ARCHITECTURE.md`.

## Repo map
- `src/core/mnemex.ts` — the decision-trace engine (record / recall / why / replay); the real logic.
- `src/mcp/server.ts` — Mnemex MCP server exposing the 8 tools (thin wrappers over the engines).
- `src/mcp/meko-client.ts` — Meko client: `RemoteMekoClient` (real MCP endpoint) + `LocalMekoClient` (offline fallback).
- `src/db/client.ts` — unified DB (real Postgres/Yugabyte via `pg`, or embedded PGlite).
- `src/db/schema.sql` — relational schema for decision traces + the local Meko store.
- `src/traces/decision.ts` — `DecisionRecord` model (zod) + `toMekoMemory` helper.
- `src/gui/` — **NEW, cross-platform GUI/screen-memory domain** (all original code, concepts only):
  - `skeleton.ts` — DOM/accessibility tree → normalized skeleton → stable `screen_id` hash.
  - `affordance.ts` — record/recall what a control does (recall-before-acting).
  - `transitions.ts` — screen-transition graph + loop detection.
  - `gui-memory.ts` — persists all of the above through the SAME `MekoClient`/datapack.
  - `browser.ts` — optional Playwright/Chromium driver (derives the tree from the live DOM).
  - `vision-cost.ts` — the screenshot-token model (`(W·H)/750`) used for the savings metric.
  - `fixtures/` — the fixture site + DOM snapshots captured once from live Chromium.
- `src/agents/demo.ts` — narrated orchestrator + worker demo that share one datapack.
- `src/agents/demo-gui.ts` — **NEW** fused demo: a code agent + a browser agent, one datapack.
- `web/server.ts` — read-only dashboard: timeline, "why" view, shared-memory recall box.
- `scripts/impact.ts` — reproducible decision-recall tokens-saved measurement (`npm run impact`).
- `scripts/impact-gui.ts` — **NEW** reproducible vision-tokens-saved measurement (`npm run impact:gui`).
- `test/` — end-to-end tests: record → recall → why → replay, **plus** skeleton/affordance/loop tests.
- `docs/` — `SUBMISSION.md` (the writeup), `IMPACT.md` (token-savings method + numbers),
  `VIDEO.md` (<5 min storyboard), `ARCHITECTURE.md`, `RUBRIC_MAP.md`, `DEMO_SCRIPT.md`.
- `SUBMISSION-CHECKLIST.md` — the exact ordered steps to go live and submit.

## License
Apache-2.0 (matches open-source Meko). See `LICENSE`.
