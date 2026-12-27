# Demo / video script (target: under 5 minutes)

**0:00–0:30 — The problem.** Two agents, no shared memory. Show agent B redoing work agent A
already did, and nobody able to say *why* A chose what it chose. "Multi-agent teams forget, and
they can't explain themselves."

**0:30–1:15 — The setup.** One screen: Claude, Cursor (or Codex) and a worker, all pointed at the
same Meko datapack via one MCP URL. Show `.env` with `MEKO_MCP_URL` + datapack. State plainly:
Meko is the context layer, persisted on YugabyteDB.

**1:15–2:30 — Shared memory in action.** Orchestrator agent calls `record_decision` ("store memory
in Meko, not local files"). Switch to the worker — a cold agent — and have it call `recall`
(Meko `context_search`). It instantly surfaces the orchestrator's decision and builds on it instead
of re-deriving. Call out the token saving on screen.

**2:30–3:45 — Auditability.** Open the dashboard timeline. Click the decision. `why()` shows the
options weighed (including the rejected "local files"), the rationale, the evidence pointing into
Meko items, and the graph edge to a later decision that superseded it. "This is reasoning you can
replay and audit — not a lost transcript."

**3:45–4:30 — Why Meko.** Flash the architecture diagram. Emphasize: one governed, multi-writer
datapack = real shared memory; relational trace graph on Yugabyte = exact, auditable queries;
single MCP endpoint = works with the agents you already use.

**4:30–5:00 — Close.** Repo (public, Apache-2.0), what's live vs. stretch, and the one-line pitch:
"Mnemex gives your agent team one brain and a memory of why."

## Shot list / assets to prep
- Architecture diagram (from README).
- Split-screen of two agents + the dashboard.
- A counter showing tokens saved by `recall` vs. re-derivation.
