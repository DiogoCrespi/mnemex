# Mnemex dashboard (read-only)

A small web UI for the demo and the judges. Three views, all reading from the Meko
datapack + Yugabyte trace tables:

1. **Decision timeline** — every decision the agent team made, newest first, with the agent that made it.
2. **"Why" view** — click a decision to see options weighed (incl. rejected), rationale, evidence (links to Meko items), and the supersedes/depends_on graph.
3. **Shared-memory browser** — free-text box that calls `recall` (Meko `context_search`) so judges can watch any agent's memory surface in one query.

Keep it tiny (static HTML + one fetch to the Mnemex HTTP endpoint). It exists to make the
shared-memory + auditability story *visible* in the video, not to be a product.
