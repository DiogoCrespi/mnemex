# How Mnemex maps to the ContextCon judging rubric

| Weight | Criterion | How Mnemex scores |
|-------:|-----------|-------------------|
| **30%** | Use of Meko / shared context + Postgres | Meko is the *only* context layer: one datapack per project holds memory, knowledge, artifacts and decision items over YugabyteDB, accessed through the single MCP endpoint. Every agent reads and writes the *same* datapack — literal shared memory. Decision rationales are written back as Meko items so they become vector-searchable. This is the spine of the product, not a bolt-on. |
| **25%** | Impact / utility | Solves two real, universal multi-agent pains: (a) cold-start re-derivation (agents re-reading what the team already knows — wasted tokens and time) and (b) "why did the agent do that?" being unanswerable. Works across Claude/Cursor/Codex today, so it helps any team already using those tools. |
| **20%** | Technical execution / demo / code | Clean TS MCP server + typed `DecisionRecord` + a real relational schema on Yugabyte + a two-agent live demo + a read-only dashboard. Public repo, Apache-2.0, setup instructions, `.env.example`. |
| **15%** | Innovation | The **decision-trace graph** — recording rejected options, evidence pointers into Meko, and supersedes/depends_on/reverts edges, then `why()`-replaying them across agents — is the differentiator. Most "memory" projects store facts; Mnemex stores *reasoning*, auditable and replayable. |
| **10%** | Video (<5 min) + docs | Tight script (see DEMO_SCRIPT.md): show two agents sharing one datapack, a cold agent recalling instead of re-deriving, then `why()` reconstructing the chain. Docs: README, ARCHITECTURE, this map. |

## Prize-fit notes
- **Best use of shared memory ($1,000):** directly targeted — the whole design is about one governed, multi-writer datapack.
- **Token efficiency (open challenge):** `recall` replaces re-derivation; quantify saved tokens in the writeup for extra impact points.
- **Auditability (open challenge):** `why()` + the trace graph are an auditability feature by construction.

## Scope discipline (so it ships in the window)
MVP = `record_decision` + `recall` + `why` + timeline view, on Meko Cloud free tier. Everything else
(consensus voting, outcome analytics, self-hosted Yugabyte) is stretch. Deadline 2027-01-17.
