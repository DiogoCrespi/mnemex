# Mnemex — Build Status

_Last updated: 2026-12-26. Secrets (MEKO_API_KEY, full `.env`) are never printed here._

## Headline

**The ContextCon rubric's 30% "real Meko + YugabyteDB" row is now satisfied.** Mnemex runs
end to end against the **live Meko Cloud MCP endpoint** (`mcp.mekodata.ai`, Meko MCP v3.2.4)
on the real datapack `3bb3838d-…` — not just the offline fallback. Both the code-agent
decision domain and the browser/GUI domain share that one live datapack.

## Build & tests (offline path, unchanged)

- `npm run build` — PASS (tsc clean).
- `npm test` — **13/13 PASS** (PGlite + LocalMekoClient; remote path is env-gated, so the
  offline/CI story is untouched).

## Live Meko validation (mode=remote)

Run with the live `.env` present (`MEKO_MCP_URL` set → `RemoteMekoClient`):

### `npm run demo` (two code agents, one datapack)
- `record_decision` → **`memory_add` writes live** (returned real memory id `36a6bd81-…`).
- `recall` → **`context_search` returns real hits with real scores**:
  - `[0.527] (knowledge) Benchmark: local file memory causes cold-start re-derivation`
  - `[0.483] (decision) Persist agent memory in Meko datapack`
  - `[0.334] (decision) Decision: Persist agent memory in Meko datapack, not local files`
  - (scores are Meko's real `score`/`raw_similarity_score`.)
- `why()` → reconstructs options (incl. rejected), evidence resolved live via
  `memory_get_by_id`, and the `supersedes` edge across the two agents.
- `replay_decisions` → timeline + edge `c16e505d -supersedes-> d3e538d3`.

### `npm run demo:gui` (code agent + browser agent, SAME live datapack)
- Agent A explores real headless Chromium, writes screen/affordance/transition memories live.
- Agent B **cold-starts and recognises 3 screens from the live datapack with ZERO
  screenshots**, follows stored transitions, and **avoids the Home↔Getting-Started loop**.
- **Cross-domain recall on the one datapack**: the code agent's decision (via
  `context_search`) AND the browser agent's screen memory (via `memory_get_all`) both come
  back — `recallScreen(scr_b223…)` → `Home with 1 affordance, 1 transition`.
- Measured impact this run: **97.2% vision-token reduction** (8295 modelled screenshot
  tokens avoided vs 230 skeleton+affordance tokens actually read; 8065 net saved).

## What was fixed in `src/mcp/meko-client.ts` (RemoteMekoClient)

Three live-endpoint adjustments (verified against the real datapack, resolving the old
`NOTE(verify-on-live-datapack)` markers):

1. **`conversation_id` is required** on `memory_add`, `context_search`, `memory_get_by_id`.
   Sourced from `MEKO_CONVERSATION_ID`; if unset, `conversation_create` is called once and
   the id reused (`conversationId()`). Added `conversationId` to `MekoConfig`/`mekoFromEnv`.
2. **`memory_add` `metadata` must be a JSON string** (`JSON.stringify(...)`), not an object.
3. **Real response shapes parsed**:
   - `memory_add` → `{ results: [{ id, memory, event }] }`.
   - `context_search` → `{ results: { knowledge_base, memory:[{ id, memory, metadata,
     score, raw_similarity_score }], conversation } }` (memory + knowledge_base merged).
   - `memory_get_by_id` → the memory object itself (`memory` = text, `metadata` = object).
   - `toMekoItem` now reads text from `memory`/`data`/`text`, parses `metadata` whether
     object or string, accepts both our `mnemex_*` keys and plain `kind`/`title` (items
     written by other agents), and normalises null `score` → undefined.

### Extra live-only fix: GUI-domain recall
On the live endpoint, `context_search` is **semantic**, so an opaque `screen_id` hash
cannot be vector-matched (this silently worked offline only because the LocalMekoClient did
a lexical scan). Added a `listItems()` primitive (remote → Meko **`memory_get_all`**, an
exact paginated row scan; local → table scan) and reworked `GuiMemory` to enumerate +
exact-filter by `screen_id`, classify items by **payload shape** (kind-independent, since
`memory_get_all` returns no metadata), and tolerate the title prefix when parsing the JSON
payload. This is what makes Agent B's cross-domain cold-start work against real Meko.

## Still off against the real endpoint (honest notes)

- Repeated demo runs **accumulate** near-duplicate memories in the shared datapack (e.g. the
  decision shows twice in cross-domain recall). For a clean video, start from a fresh
  datapack or clear it first; functionally harmless.
- `context_search` is semantic only — any exact-key lookup (screen_id, tags) must go through
  `memory_get_all`, which is what `listItems` now does. Fine for demo-scale datapacks;
  for very large datapacks the enumerate-and-filter would want a server-side tag filter.
- Not done (out of scope / by rule): no push, no registration, no submission.

## Secret handling

`.env` is chmod 600 and listed in `.gitignore`. The repo is not a git repo, so nothing is
committed. The API key was never printed, logged, or written to any file during validation
(probe scripts redacted it and were deleted).
