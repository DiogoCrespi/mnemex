# Mnemex — submission checklist (ContextCon: Remember Everything)

**Deadline: 2027-01-17, 11:59 PM PT.** Everything in the repo already builds, tests, and
demos green offline. This is the exact minimal ordered path to a live submission. Steps
marked **(you)** are identity-bound — a human must do them; I cannot.

> Repo is ready now: `npm install && npm run build && npm test && npm run demo` all pass with
> no accounts and no `.env`. The steps below take it from "works offline" to "submitted on
> real Meko + Yugabyte".

---

## 1. Register for the hackathon  **(you)**
- Go to https://www.hackerearth.com/challenges/hackathon/contextcon-remember-everything/ and
  register (name, email, company, LinkedIn, GitHub). 18+, free, solo is fine.

## 2. Confirm Brazil prize payout  **(you)** — do this early
- Email **support@hackerearth.com**: ask the **payout method** (wire/PayPal/etc.) and any
  **tax withholding** for a winner **resident in Brazil**. Eligibility is fine (18+, global);
  this is just the operational payout detail that isn't stated on the page. Not a blocker, but
  confirm before you invest the full build.
- Once logged in, read the official **Rules & Regulations** once (final honeypot check).

## 3. Get Meko (free)  **(you)**
- On hackathon registration you're granted **free Meko access**. Also create a Meko Cloud
  account: https://cloud.mekodata.ai/signup (join the Meko Discord for extra credits).
- Create a **datapack** (e.g. name it `mnemex-demo`). Note its **datapack ID** (use the
  `datapack_search` tool or the Cloud dashboard — tools take `datapack_id`, not the name).
- Create a **user API key**: Meko **Settings → API Keys** (Cloud keys start `mko_tkn_`).

## 4. Configure `.env`
```bash
cp .env.example .env
```
Set:
```
MEKO_MCP_URL=https://mcp.mekodata.ai/mcp
MEKO_API_KEY=mko_tkn_...        # your key from step 3
MEKO_DATAPACK=<your datapack ID>
# Optional: real YugabyteDB instead of embedded PGlite:
# DATABASE_URL=postgresql://yugabyte:yugabyte@<host>:5433/mnemex
```

## 5. Install + build
```bash
npm install
npm run build        # tsc, passes clean
npm test             # record -> recall -> why -> replay, all green
```

## 6. Initialize the database (only if using real Yugabyte)
```bash
# Skip if DATABASE_URL is unset — Mnemex uses embedded PGlite automatically.
DATABASE_URL=postgresql://yugabyte:yugabyte@<host>:5433/mnemex npm run db:init
```

## 7. Run the demo on real Meko  **(you confirm)**
```bash
npm run demo
```
- Expect the banner to read `Meko: remote (mcp.mekodata.ai)` and the recall step to return the
  orchestrator's decision. If the response field mapping needs a tweak, see the
  `NOTE(verify-on-live-datapack)` in `src/mcp/meko-client.ts` (tool names/args/auth are already
  confirmed from Meko's public docs; only the per-hit response field spellings are unverified
  until you see a live datapack — the mapper is tolerant of the common ones).
- Also run `npm run impact` to regenerate the token-savings numbers, and `npm run web` to open
  the dashboard at http://localhost:8787.

## 8. Record the video (<5 min)  **(you)**
- Follow `docs/VIDEO.md` shot-by-shot (tied to `npm run demo` + the dashboard). Keep it under
  5:00. Upload (YouTube/Loom unlisted is fine) and grab the link.

## 9. Publish the public GitHub repo  **(you)**
```bash
# from the repo root
git init && git add -A && git commit -m "Mnemex: collective memory + decision traces for ContextCon"
gh repo create mnemex --public --source=. --remote=origin --push
```
- Confirm `.env` is **not** committed (`.gitignore` already excludes it; only `.env.example`
  ships). No secrets in the repo.

## 10. Submit on the challenge page  **(you)**
- On the ContextCon page, submit: the **public repo URL**, the **video link**, and (optional
  but recommended) link `docs/SUBMISSION.md`, `docs/ARCHITECTURE.md`, `docs/IMPACT.md`.
- Double-check the deadline is **PT** and submit with margin.

---

### Quick sanity commands
```bash
npm run build && npm test && npm run demo && npm run impact   # all offline, all green
npm run web                                                   # dashboard for the video
npm run mcp                                                   # the 4 MCP tools over stdio
```
