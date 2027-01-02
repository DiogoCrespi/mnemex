/**
 * Mnemex MCP server.
 *
 * Sits beside Meko's MCP endpoint and exposes higher-level, team-facing tools that turn
 * Meko's shared datapack into an auditable decision-trace system. Any MCP client (Claude,
 * Cursor, Codex, or a custom worker) gets these tools over stdio:
 *
 *   - record_decision(record)      -> persists a DecisionRecord to Yugabyte + Meko datapack
 *   - recall(query)                -> proxies Meko context_search over the shared memory
 *   - why(decision_id)             -> reconstructs the rationale/evidence/edge chain
 *   - replay_decisions(datapack)   -> timeline + graph of decisions
 *
 * ...plus a SECOND domain on the SAME datapack for browser/GUI agents (Shared UI /
 * Affordance + Screen-Transition memory):
 *
 *   - remember_screen(tree)        -> hash the UI skeleton into a screen_id, store it
 *   - recall_screen(tree|screenId) -> recognise a screen from text, return known
 *                                     affordances + transitions (no screenshot)
 *   - record_affordance(...)       -> learn what a control does, for recall-before-acting
 *   - record_transition(...)       -> add a screen->screen edge, with loop warning
 *
 * All handlers delegate to framework-agnostic engines in ../core/mnemex.ts and ../gui/.
 */

import "dotenv/config";
import { createServer as createHttpServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Mnemex } from "../core/mnemex.js";
import { mekoFromEnv } from "./meko-client.js";
import { getDb } from "../db/client.js";
import { ensureSchema } from "../db/init.js";
import { GuiMemory } from "../gui/gui-memory.js";
import { identify, screenIdOf, controlKey, approxTokens, type DomNode } from "../gui/skeleton.js";
import { learnAffordance, formatAffordances } from "../gui/affordance.js";
import { LoopDetector } from "../gui/transitions.js";

const DEFAULT_DATAPACK = process.env.MEKO_DATAPACK ?? "mnemex-demo";
// One Meko client shared by BOTH domains — same datapack, not a forked store.
const meko = mekoFromEnv();
const mnemex = new Mnemex(meko);
const gui = new GuiMemory(meko);

const OPTION_SCHEMA = {
  type: "object",
  properties: {
    label: { type: "string" },
    pros: { type: "string" },
    cons: { type: "string" },
    wasChosen: { type: "boolean" },
  },
  required: ["label"],
};

const TOOLS = [
  {
    name: "record_decision",
    description:
      "Record a team decision with the options weighed (including rejected ones), the choice, the rationale, evidence pointers into Meko items, and edges to related decisions. Persisted to YugabyteDB (trace graph) and written back into the Meko datapack as searchable shared memory.",
    inputSchema: {
      type: "object",
      properties: {
        datapack: { type: "string", description: "Meko datapack id (defaults to configured datapack)" },
        agentId: { type: "string", description: "which agent is recording, e.g. claude-orchestrator" },
        title: { type: "string" },
        question: { type: "string", description: "what was being decided" },
        options: { type: "array", items: OPTION_SCHEMA, minItems: 1 },
        chosen: { type: "string" },
        rationale: { type: "string" },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        evidence: {
          type: "array",
          items: {
            type: "object",
            properties: {
              mekoItemId: { type: "string" },
              itemKind: { type: "string" },
              note: { type: "string" },
            },
            required: ["mekoItemId", "itemKind"],
          },
        },
        edges: {
          type: "array",
          items: {
            type: "object",
            properties: {
              relation: { type: "string", enum: ["supersedes", "depends_on", "reverts", "informed_by"] },
              decisionId: { type: "string" },
            },
            required: ["relation", "decisionId"],
          },
        },
      },
      required: ["agentId", "title", "question", "options", "chosen", "rationale"],
    },
  },
  {
    name: "recall",
    description:
      "Search the shared memory via Meko context_search so a cold agent retrieves team knowledge instead of re-deriving it. A hit with `status` is outdated: follow `replacedBy`, which is listed before it.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number", minimum: 1, maximum: 50 },
      },
      required: ["query"],
    },
  },
  {
    name: "why",
    description:
      "Reconstruct the rationale, options weighed (incl. rejected), evidence (Meko items) and graph edges behind a decision id.",
    inputSchema: {
      type: "object",
      properties: { decisionId: { type: "string" } },
      required: ["decisionId"],
    },
  },
  {
    name: "replay_decisions",
    description: "Return the timeline and graph edges of all decisions in a datapack.",
    inputSchema: {
      type: "object",
      properties: { datapack: { type: "string" } },
    },
  },
  // --- GUI / Affordance + Screen-Transition domain (same datapack) ---------
  {
    name: "remember_screen",
    description:
      "Record a UI screen a browser/GUI agent is on. Pass the accessibility/DOM tree ({role,name,children}); the server derives a normalized text skeleton and a stable screen_id (a hash of that skeleton), and stores it in the shared Meko datapack so any agent can later recognise the screen from text alone instead of a screenshot.",
    inputSchema: {
      type: "object",
      properties: {
        tree: { type: "object", description: "accessibility/DOM tree: { role, name, children[] }" },
        label: { type: "string", description: "human label for the screen" },
        url: { type: "string" },
        agentId: { type: "string" },
      },
      required: ["tree"],
    },
  },
  {
    name: "recall_screen",
    description:
      "Recognise the current screen from text (give its tree OR a known screen_id) and return what the team already knows: its skeleton, known affordances (what each control does), and outgoing transitions — so a cold agent can act WITHOUT taking a screenshot.",
    inputSchema: {
      type: "object",
      properties: {
        tree: { type: "object", description: "accessibility/DOM tree to recognise" },
        screenId: { type: "string", description: "a known screen_id (alternative to tree)" },
      },
    },
  },
  {
    name: "record_affordance",
    description:
      "Record what acting on a control did (learned from experience), so it can be recalled BEFORE acting next time. Give the screen (tree or screenId), the control (role + name), the outcome, and optionally the screen_id it navigated to.",
    inputSchema: {
      type: "object",
      properties: {
        tree: { type: "object" },
        screenId: { type: "string" },
        control: {
          type: "object",
          properties: { role: { type: "string" }, name: { type: "string" } },
          required: ["role", "name"],
        },
        outcome: { type: "string" },
        resultingScreenId: { type: "string" },
        agentId: { type: "string" },
      },
      required: ["control", "outcome"],
    },
  },
  {
    name: "record_transition",
    description:
      "Record a screen->screen transition (fromScreenId + action -> toScreenId) into the shared datapack. Pass recentPath (screen_ids visited this run) to get a loop warning when the step revisits a screen or repeats an edge — the classic computer-use oscillation.",
    inputSchema: {
      type: "object",
      properties: {
        fromScreenId: { type: "string" },
        action: { type: "string", description: "usually a control key like 'link:get started'" },
        toScreenId: { type: "string" },
        recentPath: { type: "array", items: { type: "string" } },
        agentId: { type: "string" },
      },
      required: ["fromScreenId", "action", "toScreenId"],
    },
  },
];

function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}
function err(message: string) {
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

/** One protocol server per connection; all of them share the engines above. */
function createServer(): Server {
  const server = new Server({ name: "mnemex", version: "0.1.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name } = req.params;
    const args = (req.params.arguments ?? {}) as Record<string, any>;
    try {
      switch (name) {
        case "record_decision": {
          const result = await mnemex.recordDecision({
            datapack: args.datapack ?? DEFAULT_DATAPACK,
            ...args,
          });
          return ok(result);
        }
        case "recall": {
          const hits = await mnemex.recall(String(args.query), { limit: args.limit });
          return ok({ query: args.query, mekoMode: mnemex.mekoMode, hits });
        }
        case "why": {
          const trace = await mnemex.why(String(args.decisionId));
          if (!trace) return err(`no decision with id ${args.decisionId}`);
          return ok(trace);
        }
        case "replay_decisions": {
          return ok(await mnemex.replayDecisions(args.datapack ?? DEFAULT_DATAPACK));
        }
        case "remember_screen": {
          const { screenId, skeleton } = identify(args.tree as DomNode);
          const item = await gui.rememberScreen({
            screenId,
            label: args.label,
            url: args.url,
            digest: skeleton.digest,
            controlKeys: skeleton.controls.map((c) => c.key),
            capturedBy: args.agentId ?? "gui-agent",
          });
          return ok({
            screenId,
            controls: skeleton.controls,
            skeleton_tokens: approxTokens(skeleton.digest),
            mekoItemId: item.id,
            mekoMode: gui.mekoMode,
          });
        }
        case "recall_screen": {
          let screenId: string | undefined = args.screenId;
          let skeleton = null as ReturnType<typeof identify>["skeleton"] | null;
          if (!screenId && args.tree) {
            const id = identify(args.tree as DomNode);
            screenId = id.screenId;
            skeleton = id.skeleton;
          }
          if (!screenId) return err("recall_screen needs a tree or a screenId");
          const recall = await gui.recallScreen(screenId);
          return ok({
            screenId,
            known: recall.known,
            screen: recall.screen,
            affordances: recall.affordances,
            outgoing: recall.outgoing,
            // the compact text an agent reads instead of a screenshot, when it has the tree
            affordance_text: skeleton ? formatAffordances(skeleton, recall.affordances) : undefined,
            skeleton_tokens: skeleton ? approxTokens(skeleton.digest) : undefined,
          });
        }
        case "record_affordance": {
          let screenId: string | undefined = args.screenId;
          if (!screenId && args.tree) screenId = identify(args.tree as DomNode).screenId;
          if (!screenId) return err("record_affordance needs a tree or a screenId");
          const key = controlKey(args.control.role, args.control.name);
          const rec = await learnAffordance(gui, {
            screenId,
            control: { role: args.control.role, name: args.control.name, key },
            outcome: String(args.outcome),
            resultingScreenId: args.resultingScreenId,
            observedBy: args.agentId ?? "gui-agent",
          });
          return ok({ screenId, controlKey: key, recorded: rec });
        }
        case "record_transition": {
          await gui.recordTransition({
            fromScreenId: String(args.fromScreenId),
            action: String(args.action),
            toScreenId: String(args.toScreenId),
            observedBy: args.agentId ?? "gui-agent",
          });
          // Stateless loop check over the path the client passes for this run.
          const path: string[] = Array.isArray(args.recentPath) ? args.recentPath : [];
          const detector = new LoopDetector();
          for (const s of path) detector.step(s);
          const report = detector.step(String(args.toScreenId), String(args.action));
          return ok({
            recorded: { from: args.fromScreenId, action: args.action, to: args.toScreenId },
            loop: report.loop,
            repeatedEdge: report.repeatedEdge,
            warning: report.warning,
            cycle: report.cycle,
          });
        }
        default:
          return err(`unknown tool: ${name}`);
      }
    } catch (e) {
      return err(e instanceof Error ? e.message : String(e));
    }
  });
  return server;
}

/** One local address that Claude, Cursor and Codex can all use at the same time. */
async function serveHttp(port: number) {
  const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const http = createHttpServer(async (req, res) => {
    // Only local clients: a web page must not reach this through the browser.
    if (!allowed.has(req.headers.host ?? "") || req.headers.origin) return void res.writeHead(403).end();
    if (req.url !== "/mcp") return void res.writeHead(404).end();
    if (req.method !== "POST") return void res.writeHead(405, { Allow: "POST" }).end();
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => void server.close());
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve, reject) => http.once("error", reject).listen(port, "127.0.0.1", resolve));
  const stop = () => {
    http.close();
    http.closeAllConnections();
    void getDb().close().finally(() => process.exit(0));
  };
  process.once("SIGINT", stop).once("SIGTERM", stop);
  console.error(`[mnemex] MCP server live at http://127.0.0.1:${port}/mcp; datapack=${DEFAULT_DATAPACK}`);
}

async function main() {
  // Make sure the trace tables exist so the server is usable out of the box
  // (idempotent; against real Yugabyte this is a no-op once db:init has run).
  const http = process.argv.includes("--http");
  if (http && !process.env.DATABASE_URL) process.env.PGLITE_DIR ||= ".mnemex-data";
  await ensureSchema();
  if (http) return serveHttp(Number(process.env.MNEMEX_MCP_PORT || 8788));
  await createServer().connect(new StdioServerTransport());
  console.error(
    `[mnemex] MCP server live (stdio). tools: ${TOOLS.map((t) => t.name).join(", ")}; datapack=${DEFAULT_DATAPACK}`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
