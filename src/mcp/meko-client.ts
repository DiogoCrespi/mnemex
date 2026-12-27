/**
 * Client to Meko — the required context layer for ContextCon.
 *
 * Meko exposes ONE remote MCP endpoint plus a Datapack API. Agents (Claude, Cursor,
 * Codex) already talk to that MCP URL directly; Mnemex uses it server-side to read and
 * write the shared datapack (memory, knowledge, artifacts, decision items) and to run
 * `context_search` — Meko's single-call search over memory + knowledge + past
 * conversations.
 *
 * Two interchangeable implementations behind one interface:
 *
 *   - RemoteMekoClient — talks to the real Meko over MEKO_MCP_URL using the MCP SDK.
 *     This is the production path (Meko Cloud free tier or self-hosted Meko on Yugabyte).
 *   - LocalMekoClient  — a zero-setup offline fallback that persists items to the local
 *     Postgres/PGlite `meko_items` table and ranks `context_search` lexically. It lets
 *     the whole record -> recall -> why flow run end to end with no Meko account, and
 *     exposes the EXACT same interface, so swapping to the real Meko is just env config.
 *
 * Pick via env (see mekoFromEnv): set MEKO_MCP_URL to go remote; leave it empty for local.
 */

import { getDb } from "../db/client.js";

export interface MekoConfig {
  mcpUrl: string;
  apiKey: string;
  datapack: string;
  /**
   * Meko conversation id (UUID/hex). REQUIRED by the live endpoint on memory_add,
   * context_search and memory_get_by_id. If absent, RemoteMekoClient calls
   * conversation_create once and reuses the result.
   */
  conversationId?: string;
}

export type MekoItemKind =
  | "memory"
  | "knowledge"
  | "artifact"
  | "decision"
  // GUI / Affordance + Screen-Transition domain (second domain on the SAME datapack):
  | "screen"
  | "affordance"
  | "transition";

export interface MekoItem {
  id: string;
  kind: MekoItemKind;
  title: string;
  text: string;
  tags?: string[];
  /** relevance score from search, higher = more relevant */
  score?: number;
}

export interface MekoClient {
  /** Meko `context_search`: one call across memory, knowledge and past conversations. */
  contextSearch(query: string, opts?: { limit?: number }): Promise<MekoItem[]>;
  /** Write a memory/knowledge/decision item into the shared datapack; returns assigned id. */
  putItem(item: Omit<MekoItem, "id" | "score">): Promise<MekoItem>;
  getItem(id: string): Promise<MekoItem | null>;
  /**
   * Enumerate items in the datapack for EXACT (non-semantic) filtering. The GUI domain keys
   * recall on an opaque screen_id hash, which Meko's vector `context_search` cannot match;
   * GuiMemory uses this to scan and exact-filter instead. (Remote: Meko `memory_get_all`.)
   */
  listItems(opts?: { limit?: number }): Promise<MekoItem[]>;
  /** How this client is backed — surfaced in tool output so the demo is honest. */
  readonly mode: "remote" | "local";
}

/* ------------------------------------------------------------------------- *
 * Local offline fallback (runs with no Meko account).
 * ------------------------------------------------------------------------- */

const STOP = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "is", "are", "be",
  "we", "it", "that", "this", "with", "as", "at", "by", "so", "do", "where", "what",
  "why", "how", "should", "store", "our",
]);

function tokenize(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => t.length > 1 && !STOP.has(t));
}

/**
 * Deterministic lexical relevance (token-overlap, length-normalised). This is a
 * clearly-marked stand-in for Meko's vector/semantic search so `recall` runs offline;
 * the RemoteMekoClient path uses Meko's real `context_search` instead.
 */
function lexicalScore(query: string, item: { title: string; text: string; tags?: string[] }): number {
  const q = new Set(tokenize(query));
  if (q.size === 0) return 0;
  const docTokens = tokenize(`${item.title} ${item.text} ${(item.tags ?? []).join(" ")}`);
  if (docTokens.length === 0) return 0;
  const docSet = new Set(docTokens);
  let overlap = 0;
  for (const t of q) if (docSet.has(t)) overlap++;
  // Recall over the query terms, lightly boosted by how concentrated the match is.
  const recall = overlap / q.size;
  const precision = overlap / docSet.size;
  return recall * 0.8 + precision * 0.2;
}

export class LocalMekoClient implements MekoClient {
  readonly mode = "local" as const;
  constructor(private cfg: MekoConfig) {}

  async contextSearch(query: string, opts: { limit?: number } = {}): Promise<MekoItem[]> {
    const limit = opts.limit ?? 5;
    const { rows } = await getDb().query<{
      id: string; kind: MekoItemKind; title: string; text: string; tags: string[];
    }>(
      `SELECT id, kind, title, text, tags FROM meko_items WHERE datapack = $1`,
      [this.cfg.datapack],
    );
    return rows
      .map((r) => ({ ...r, score: lexicalScore(query, r) }))
      .filter((r) => (r.score ?? 0) > 0)
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
      .slice(0, limit);
  }

  async putItem(item: Omit<MekoItem, "id" | "score">): Promise<MekoItem> {
    const { rows } = await getDb().query<{ id: string }>(
      `INSERT INTO meko_items (datapack, kind, title, text, tags)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [this.cfg.datapack, item.kind, item.title, item.text, item.tags ?? []],
    );
    return { ...item, id: rows[0].id };
  }

  async getItem(id: string): Promise<MekoItem | null> {
    const { rows } = await getDb().query<MekoItem>(
      `SELECT id, kind, title, text, tags FROM meko_items WHERE id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  async listItems(opts: { limit?: number } = {}): Promise<MekoItem[]> {
    const { rows } = await getDb().query<MekoItem>(
      `SELECT id, kind, title, text, tags FROM meko_items WHERE datapack = $1
       ORDER BY id${opts.limit ? ` LIMIT ${Math.max(1, Math.floor(opts.limit))}` : ""}`,
      [this.cfg.datapack],
    );
    return rows;
  }
}

/* ------------------------------------------------------------------------- *
 * Remote Meko (production). Implemented against the documented Meko MCP shape.
 * ------------------------------------------------------------------------- */

/**
 * Talks to the real Meko over its single remote MCP endpoint using the official MCP SDK.
 *
 * Tool names, argument keys and the auth scheme below are taken from Meko's PUBLIC docs
 * (docs.mekodata.ai — "MCP Server reference" /reference/mcp-server/ and "Datapack API"
 * /reference/datapack-api/, both Apache-2.0 / openly published):
 *
 *   - Endpoint:    Meko Cloud is https://mcp.mekodata.ai/mcp ; a local install is
 *                  http://127.0.0.1:7777/mcp ; BYOC is <PUBLIC_URL>/mcp.
 *   - Auth:        `Authorization: Bearer <key>` where the Cloud key starts `mko_tkn_`
 *                  (a local install uses the token `meko token` prints). A `User-Agent`
 *                  header is REQUIRED — the Datapack API rejects requests that omit it.
 *   - Search:      tool `context_search`, args { query, datapack_id, conversation_id, limit }.
 *   - Write:       tool `memory_add`,     args { text, datapack_id, conversation_id, metadata }.
 *   - Read by id:  tool `memory_get_by_id`, args { memory_id, datapack_id, conversation_id }.
 *
 * VERIFIED ON LIVE DATAPACK (Meko MCP v3.2.4, mcp.mekodata.ai) — the three adjustments the
 * real endpoint requires, now applied below (previously NOTE(verify-on-live-datapack)):
 *   (a) `conversation_id` is REQUIRED on memory_add, context_search and memory_get_by_id.
 *       It comes from MEKO_CONVERSATION_ID; if unset we call `conversation_create` once and
 *       reuse the id (see `conversationId()`).
 *   (b) In memory_add, `metadata` must be a JSON STRING (JSON.stringify(...)), not an object.
 *   (c) Real response shapes (confirmed live):
 *         memory_add        -> { results: [{ id, memory, event, ... }] }
 *         context_search    -> { results: { knowledge_base: [], memory: [{ id, memory,
 *                               metadata: {...}, score, raw_similarity_score, ... }],
 *                               conversation: { hits, thread } } }
 *         memory_get_by_id  -> { id, memory, metadata: {...}, score, ... }   (object itself)
 *       `metadata` comes back as an OBJECT (but we still parse it if it ever arrives as a
 *       string). Our own items carry title/kind/tags in `metadata.mnemex_*` (confirmed to
 *       survive the round trip); items written by other agents may instead use plain
 *       `kind`/`title` keys, so `toMekoItem` accepts both.
 */
export class RemoteMekoClient implements MekoClient {
  readonly mode = "remote" as const;
  private clientPromise: Promise<any> | null = null;
  private convPromise: Promise<string> | null = null;

  constructor(private cfg: MekoConfig) {}

  /**
   * Resolve the conversation id Meko requires on memory_add/context_search/memory_get_by_id.
   * Uses MEKO_CONVERSATION_ID when set; otherwise creates one conversation and reuses it.
   */
  private async conversationId(): Promise<string> {
    if (this.cfg.conversationId) return this.cfg.conversationId;
    if (!this.convPromise) {
      this.convPromise = (async () => {
        const out = await this.callTool("conversation_create", {
          agent_id: "mnemex",
          title: "mnemex session",
          datapack_id: this.cfg.datapack,
        });
        const id = String(
          out?.id ?? out?.conversation_id ?? out?.results?.[0]?.id ?? out?.conversation?.id ?? "",
        );
        if (!id) throw new Error("conversation_create returned no conversation id");
        console.error(`[mnemex] Meko: created conversation ${id.slice(0, 8)}…`);
        return id;
      })();
    }
    return this.convPromise;
  }

  private async client(): Promise<any> {
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
        const { StreamableHTTPClientTransport } = await import(
          "@modelcontextprotocol/sdk/client/streamableHttp.js"
        );
        // Meko authenticates with the user API key as a Bearer token (Cloud keys start
        // `mko_tkn_`). A User-Agent is mandatory — Meko rejects requests without one.
        const transport = new StreamableHTTPClientTransport(new URL(this.cfg.mcpUrl), {
          requestInit: {
            headers: {
              "User-Agent": "mnemex/0.1.0 (+https://github.com; contextcon-hackathon)",
              ...(this.cfg.apiKey ? { Authorization: `Bearer ${this.cfg.apiKey}` } : {}),
            },
          },
        });
        const client = new Client({ name: "mnemex", version: "0.1.0" }, { capabilities: {} });
        await client.connect(transport);
        return client;
      })();
    }
    return this.clientPromise;
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<any> {
    const client = await this.client();
    const res = await client.callTool({ name, arguments: args });
    // MCP tool results come back as content parts; Meko returns JSON in a text part.
    const parts: any[] = res?.content ?? [];
    const textPart = parts.find((p) => p?.type === "text");
    if (textPart?.text) {
      try {
        return JSON.parse(textPart.text);
      } catch {
        return textPart.text;
      }
    }
    return res?.structuredContent ?? res;
  }

  async contextSearch(query: string, opts: { limit?: number } = {}): Promise<MekoItem[]> {
    // Meko MCP `context_search` — args { query, datapack_id, conversation_id, limit }.
    const out = await this.callTool("context_search", {
      query,
      datapack_id: this.cfg.datapack,
      conversation_id: await this.conversationId(),
      limit: opts.limit ?? 5,
    });
    // Live shape: { results: { knowledge_base: [], memory: [...], conversation: {...} } }.
    // `memory` holds the datapack memories Mnemex writes; `knowledge_base` holds uploaded
    // documents. Merge both (memory first) and tolerate older/array-shaped responses.
    const results = out?.results ?? out;
    const items: any[] = Array.isArray(results)
      ? results
      : [
          ...(Array.isArray(results?.memory) ? results.memory : []),
          ...(Array.isArray(results?.knowledge_base) ? results.knowledge_base : []),
          ...(Array.isArray(results?.items) ? results.items : []),
          ...(Array.isArray(results?.memories) ? results.memories : []),
        ];
    return items.map((it) => this.toMekoItem(it));
  }

  async putItem(item: Omit<MekoItem, "id" | "score">): Promise<MekoItem> {
    // Meko MCP `memory_add` — args { text, datapack_id, conversation_id, metadata }.
    // Meko memories are free text + metadata; Mnemex's title/kind/tags ride in `metadata`,
    // which the live endpoint requires as a JSON STRING. The title is also prepended to the
    // text so it stays semantically searchable by Meko's vector index.
    const text = item.title ? `${item.title}\n\n${item.text}` : item.text;
    const out = await this.callTool("memory_add", {
      text,
      datapack_id: this.cfg.datapack,
      conversation_id: await this.conversationId(),
      // (b) metadata MUST be a JSON string on the live endpoint.
      metadata: JSON.stringify({
        mnemex_kind: item.kind,
        mnemex_title: item.title,
        mnemex_tags: item.tags ?? [],
      }),
    });
    // (c) Live shape: { results: [{ id, memory, event }] }. Tolerate older spellings too.
    const id = String(
      out?.results?.[0]?.id ??
        out?.id ??
        out?.memory_id ??
        out?.memory?.id ??
        out?.data?.id ??
        "",
    );
    return { ...item, id };
  }

  async getItem(id: string): Promise<MekoItem | null> {
    // Meko MCP `memory_get_by_id` — args { memory_id, datapack_id, conversation_id }.
    // Live shape: the memory object itself ({ id, memory, metadata, score, ... }).
    const out = await this.callTool("memory_get_by_id", {
      memory_id: id,
      datapack_id: this.cfg.datapack,
      conversation_id: await this.conversationId(),
    });
    if (!out) return null;
    const mem = out.memory && typeof out.memory === "object" ? out.memory : out.data ?? out;
    return this.toMekoItem(mem, id);
  }

  async listItems(opts: { limit?: number } = {}): Promise<MekoItem[]> {
    // Meko MCP `memory_get_all` — paginated row enumeration (NOT a vector search), so an
    // opaque screen_id can be exact-matched. Live shape: { memories: [{ id, data, ... }],
    // total_pages, ... }. NOTE these items carry the text in `data` and DO NOT include
    // `metadata` (unlike context_search), so callers filter/classify by the item text.
    const cap = opts.limit ?? 500;
    const pageSize = 100;
    const conversation_id = await this.conversationId();
    const out: MekoItem[] = [];
    let page = 1;
    let totalPages = 1;
    do {
      const res = await this.callTool("memory_get_all", {
        conversation_id,
        datapack_id: this.cfg.datapack,
        page,
        page_size: pageSize,
      });
      const mems: any[] = Array.isArray(res)
        ? res
        : res?.memories ?? res?.results ?? res?.items ?? [];
      for (const m of mems) out.push(this.toMekoItem(m));
      totalPages = Number(res?.total_pages ?? 1) || 1;
      page++;
    } while (page <= totalPages && out.length < cap);
    return out.slice(0, cap);
  }

  /**
   * Map a Meko hit/memory object onto a MekoItem (shapes verified live, see class docblock).
   * The text lives in `memory`; `metadata` is an object (parsed if it ever arrives as a
   * string). Mnemex-authored items carry title/kind/tags in `metadata.mnemex_*`; items
   * written by other agents may use plain `kind`/`title`, so both are accepted. `score` may
   * be null (e.g. memory_get_by_id) — normalised to undefined.
   */
  private toMekoItem(it: any, fallbackId?: string): MekoItem {
    let meta: any = it?.metadata ?? {};
    if (typeof meta === "string") {
      try {
        meta = JSON.parse(meta);
      } catch {
        meta = {};
      }
    }
    // `memory` is the text on context_search/memory_get_by_id; `data` is the text field on
    // memory_get_all; fall back to text/content for other shapes.
    const text =
      typeof it?.memory === "string"
        ? it.memory
        : typeof it?.data === "string"
          ? it.data
          : it?.text ?? it?.content ?? "";
    const title =
      meta.mnemex_title ?? meta.title ?? it?.title ?? String(text).split("\n")[0]?.slice(0, 120) ?? "";
    const score = it?.score ?? it?.raw_similarity_score;
    return {
      id: String(it?.id ?? it?.memory_id ?? it?.item_id ?? fallbackId ?? ""),
      kind: (meta.mnemex_kind ?? meta.kind ?? it?.kind ?? "memory") as MekoItemKind,
      title,
      text: String(text),
      tags: meta.mnemex_tags ?? meta.tags ?? it?.tags ?? [],
      score: score == null ? undefined : score,
    };
  }
}

/** Build the right MekoClient from environment. */
export function mekoFromEnv(): MekoClient {
  const mcpUrl = process.env.MEKO_MCP_URL ?? "";
  const apiKey = process.env.MEKO_API_KEY ?? "";
  const datapack = process.env.MEKO_DATAPACK ?? "mnemex-demo";
  const conversationId = process.env.MEKO_CONVERSATION_ID || undefined;
  const cfg: MekoConfig = { mcpUrl, apiKey, datapack, conversationId };
  if (mcpUrl) {
    console.error(
      `[mnemex] Meko: remote (${new URL(mcpUrl).host}), datapack=${datapack}` +
        (conversationId ? `, conversation=${conversationId.slice(0, 8)}…` : " (will create conversation)"),
    );
    return new RemoteMekoClient(cfg);
  }
  console.error(`[mnemex] Meko: local offline fallback (no MEKO_MCP_URL), datapack=${datapack}`);
  return new LocalMekoClient(cfg);
}
