/** Two agents on one memory: current decisions win, and both see each other's writes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const PORT = 18788;
const URL_ = `http://127.0.0.1:${PORT}/mcp`;

function start(dir: string, port: number) {
  // Empty strings stop dotenv from filling these in from a local .env.
  const env = { ...process.env, MEKO_MCP_URL: "", DATABASE_URL: "", MNEMEX_DB: "pglite", MEKO_DATAPACK: "t", PGLITE_DIR: dir, MNEMEX_MCP_PORT: String(port) };
  const child = spawn(process.execPath, ["--import", "tsx", "src/mcp/server.ts", "--http"], { env, stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  const ready = new Promise<boolean>((resolve) => {
    child.stderr.on("data", (d) => (log += d).includes("live at") && resolve(true));
    child.once("exit", () => resolve(false));
  });
  const stop = () => new Promise<void>((r) => (child.exitCode !== null ? r() : (child.once("exit", () => r()), child.kill())));
  return { ready, stop, log: () => log };
}

async function agent(name: string) {
  const client = new Client({ name, version: "1" }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(URL_)));
  return async (tool: string, args: Record<string, unknown>) => {
    const res: any = await client.callTool({ name: tool, arguments: args });
    assert.ok(!res.isError, res.content[0].text);
    return JSON.parse(res.content[0].text);
  };
}

const decision = (agentId: string, title: string, chosen: string, edges: unknown[] = []) => ({
  agentId, title, question: "Which job queue do we use?", chosen, rationale: "r", options: [{ label: chosen, wasChosen: true }], edges,
});

test("agents connected at the same time share memory, and recall puts the current decision first", async () => {
  const root = mkdtempSync(join(tmpdir(), "mnemex-"));
  const dir = join(root, "db");
  let server = start(dir, PORT);
  try {
    assert.ok(await server.ready, server.log());
    const claude = await agent("claude");
    const cursor = await agent("cursor");

    const a = await claude("record_decision", decision("claude", "Use Redis for the job queue", "Redis"));
    const b = await cursor("record_decision", decision("cursor", "Move tasks to Postgres", "Postgres", [{ relation: "supersedes", decisionId: a.id }]));
    const c = await claude("record_decision", decision("claude", "Hosted runner", "SQS", [{ relation: "supersedes", decisionId: b.id }]));
    assert.equal((await claude("replay_decisions", {})).decisions.length, 3);

    const { hits } = await cursor("recall", { query: "job queue Redis" });
    assert.equal(hits[0].id, c.mekoItemId);
    assert.equal(hits[0].status, undefined);
    const old = hits.find((h: any) => h.id === a.mekoItemId);
    assert.equal(old.status, "superseded");
    assert.equal(old.replacedBy.id, c.mekoItemId);
    const one = await cursor("recall", { query: "job queue Redis", limit: 1 });
    assert.equal(one.hits[0].id, c.mekoItemId);

    // A second process on the same files is refused, and a web page cannot call the server.
    const second = start(dir, PORT + 1);
    assert.equal(await second.ready, false);
    assert.match(second.log(), /already open/);
    assert.equal((await fetch(URL_, { method: "POST", headers: { Origin: "https://example.com" }, body: "{}" })).status, 403);

    await server.stop();
    server = start(dir, PORT);
    assert.ok(await server.ready, server.log());
    assert.equal((await (await agent("codex"))("replay_decisions", {})).decisions.length, 3);
  } finally {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
