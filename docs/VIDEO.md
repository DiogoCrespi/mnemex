# Mnemex — <5 min video script & storyboard

Target length **4:55**. Record 1920×1080. Everything here is tied to the **real**
`npm run demo`, `npm run demo:gui` output and the `npm run web` dashboard — no mockups. Two
terminals + a browser is enough. Narration is written to be read aloud verbatim.

The spine of the video is the **fused two-agent story**: a code agent and a browser agent
sharing ONE Meko datapack. Challenge 01 + 07 + 08 + Best use of shared memory.

## Prep (before recording)
- Terminal A (big font) in the repo. Pre-run `npm install`, `npm run build`, and
  `npx playwright install chromium` off-camera (so `demo:gui` drives a live browser).
- Terminal B for the dashboard.
- Browser at `http://localhost:8787` (run `npm run web` first so it has seeded).
- Have `docs/IMPACT.md` and the architecture diagram (README §Architecture) ready to flash.
- Optional: set `MEKO_MCP_URL` + `MEKO_API_KEY` in `.env` to show `mode=remote`; otherwise the
  offline fallback shows `mode=local` and the story is identical.

---

### 0:00–0:25 — The problem  *(talking head or title card)*
> "Multi-agent teams forget and can't explain themselves. Code agents re-derive what the team
> already figured out. And browser agents are worse — they re-screenshot every screen, re-click
> every button to see what it does, and get stuck in navigation loops. Mnemex gives both kinds
> one shared brain, on top of Meko."

**On screen:** title card "Mnemex — one brain, a memory of *why*, and a memory of *what this
screen does*."

### 0:25–1:00 — The setup  *(Terminal A)*
> "Every agent — Claude, Cursor, Codex — talks to one Meko datapack over a single MCP URL.
> Meko is the context layer, persisted on YugabyteDB. Mnemex adds a thin MCP server with four
> tools: record_decision, recall, why, and replay. Here's the whole thing running."

**Action:** show `.env.example` (the `MEKO_MCP_URL` / `MEKO_DATAPACK` lines) for 2s, then run:
```
npm run demo
```
Let the header + `[mnemex] Meko: …` lines render.

### 1:00–1:55 — Shared memory + cold recall  *(Terminal A, scroll through demo output)*
> "Step one: the Claude orchestrator records a decision — store memory in Meko, not local
> files — with the rejected option and its evidence. Mnemex writes it to Yugabyte *and* back
> into the Meko datapack as searchable memory."

**On screen:** STEP 1 block — `recorded decision …` and `written back to Meko as item …`.

> "Step two: a different agent, the Cursor worker, cold starts. It doesn't re-derive anything —
> it calls recall, which is Meko context_search, and instantly gets the orchestrator's
> reasoning back."

**On screen:** STEP 2 block — the two ranked hits:
`[0.823] (knowledge) Benchmark…` and `[0.545] (decision) Persist agent memory…`.

> "That's the token win. The worker reads about 220 tokens of distilled decision instead of
> re-reading three-to-five thousand tokens of source — a ~94% cut per cold start. The method
> and numbers are in IMPACT.md; you can reproduce them with `npm run impact`."

**On screen (optional 3s):** flash the `savings` block of `npm run impact` output.

### 1:55–2:35 — Building on shared memory  *(Terminal A)*
> "Step three: the worker builds on what it recalled and records a follow-up decision — expose
> Meko through one MCP endpoint — that *supersedes* the first. Mnemex records a typed edge and
> flips the old decision's status automatically."

**On screen:** STEP 3 block — `recorded decision … (supersedes …)`.

### 2:35–3:40 — Auditability: `why()`  *(switch to browser dashboard)*
> "Now the part most memory projects don't have. Open the dashboard."

**Action:** switch to `http://localhost:8787`. Point at the **Decision timeline** (left).
> "Two decisions. The first is tagged *superseded*. Click it."

**Action:** click the superseded decision. The **Why** panel (right) fills.
> "This is `why()`. It reconstructs the full reasoning: the question, the chosen option, and —
> crucially — the *rejected* one, struck through. The evidence it was based on, pointing into
> real Meko items. And the graph edge showing the later decision that superseded it. A decision
> made by Claude, explained to and built on by Cursor. This is reasoning you can replay and
> audit — not a lost transcript."

**On screen:** highlight the struck-through rejected option, the Evidence card, and the
`← supersedes by "…"` edge line.

### 3:40–3:55 — Recall in the UI  *(dashboard, Recall box)*
> "The same shared memory is one search away for any agent or human — that's Meko
> context_search over the governed datapack, straight from the dashboard."

**Action:** type `where do we store shared memory?` in the **Recall** box; hits appear live.

### 3:55–4:40 — The payoff: a BROWSER agent shares the same datapack  *(Terminal A)*
> "Now the part that makes this one shared brain, not just a code-agent tool. Same datapack — a
> browser agent joins."

**Action:** run:
```
npm run demo:gui
```
> "Agent A explores a web app in real headless Chromium. For each screen it stores a tiny text
> *skeleton* — a screen_id — plus what each control does and where it leads. Exploring blindly,
> it walks into a Home-Docs loop, and loop detection flags it."

**On screen:** STEP 1 — the `A: "Home" --[link:get started]--> "Getting Started"` lines and the
`⚠ loop:` warnings.

> "Then Agent B cold-starts. From the text skeleton alone it recognises every screen — no
> screenshot — already knows what each button does, follows the stored transitions, and avoids
> the loop Agent A fell into."

**On screen:** STEP 2 — the `B recognises … — NO screenshot` blocks and `⚠ loop avoided`.

> "One datapack holds both: a cross-domain recall returns the code agent's decision next to the
> browser agent's screen memory. And the numbers: Agent B recognised three screens reading about
> 230 tokens of text instead of roughly eight thousand tokens of screenshots — a ~97% vision cut,
> reproducible with `npm run impact:gui`. That stacks on the ~94% decision-recall cut."

**On screen:** STEP 3 cross-domain recall + the `RESULT — vision tokens saved` block.

### 4:40–4:55 — Why Meko + close  *(flash architecture diagram, then title card)*
> "Why Meko: one governed, multi-writer datapack holding two domains is real shared memory —
> the Best-use-of-shared-memory prize by construction — and the single MCP endpoint means it
> works with the agents you already use. Mnemex: public, Apache-2.0, on Meko and YugabyteDB.
> One brain for your agent team — a memory of why, and of what every screen does."

**On screen:** README architecture diagram, then title card with repo URL +
"Apache-2.0 · Meko · YugabyteDB · Challenge 01 + 07 + 08".

---

## Shot list / assets
- `.env.example` (Meko lines).
- Terminal A: `npm run demo` output (STEP 1–5) and `npm run demo:gui` output (STEP 1–3 + RESULT).
- `npm run impact` / `npm run impact:gui` `savings` blocks (optional 3s flash).
- Dashboard: timeline, the Why panel (rejected option + evidence + supersedes edge), Recall box.
- README architecture diagram.
- Title cards: open + close.

## Recording tips
- Increase terminal font to ~18–20pt; dark theme matches the dashboard.
- If `mode=remote`, say "running on real Meko Cloud" once — it's a credibility beat.
- Keep each terminal pause ~2s so judges can read; the whole demo runs in well under a minute.
