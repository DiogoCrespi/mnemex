/**
 * Unified database client for Mnemex.
 *
 * Mnemex targets YugabyteDB in production (Postgres wire-compatible), but must also
 * run fully offline in dev / CI / the demo with no external service. We therefore
 * support two interchangeable engines behind one tiny interface:
 *
 *   - "pg"     — a real Postgres / YugabyteDB server, via the `pg` driver and DATABASE_URL.
 *                This is the real target: point DATABASE_URL at your Yugabyte cluster.
 *   - "pglite" — an embedded Postgres (PGlite, Postgres 16 compiled to WASM) that runs
 *                in-process with no server. This is the zero-setup local/offline default.
 *
 * Both speak the same SQL (gen_random_uuid(), UUID, TIMESTAMPTZ, arrays, FKs), so the
 * schema and every query in Mnemex run unchanged on either. Selection is by env:
 *
 *   MNEMEX_DB=pg|pglite   (explicit; optional)
 *   DATABASE_URL=...      (if set and MNEMEX_DB != pglite -> use pg)
 *   PGLITE_DIR=...        (pglite persistence dir; default in-memory)
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { getPool } from "./pool.js";

export interface QueryResult<T = any> {
  rows: T[];
}

export interface Db {
  readonly engine: "pg" | "pglite";
  /** Parameterised query ($1, $2, ...). */
  query<T = any>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Run a multi-statement SQL script (no params) — used for schema init. */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

function chooseEngine(): "pg" | "pglite" {
  const explicit = process.env.MNEMEX_DB?.toLowerCase();
  if (explicit === "pg" || explicit === "pglite") return explicit;
  // Default: use a real Postgres/Yugabyte if a connection string is present, else embedded.
  return process.env.DATABASE_URL ? "pg" : "pglite";
}

class PgDb implements Db {
  readonly engine = "pg" as const;
  query<T = any>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    return getPool().query(sql, params as any[]) as unknown as Promise<QueryResult<T>>;
  }
  async exec(sql: string): Promise<void> {
    // pg runs a multi-statement string in a single simple query when no params are given.
    await getPool().query(sql);
  }
  async close(): Promise<void> {
    await getPool().end();
  }
}

/**
 * PGlite is single-process: two processes on one directory do not see each other's writes
 * and can damage the files. Refuse the second one. Returns the release function.
 */
function lockDir(dir: string): () => void {
  mkdirSync(dir, { recursive: true });
  const file = `${dir.replace(/\/+$/, "")}.lock`;
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx" });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const pid = Number(readFileSync(file, "utf8"));
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch (k) {
        alive = (k as NodeJS.ErrnoException).code === "EPERM";
      }
      if (alive || attempt > 0) {
        throw new Error(
          `${dir} is already open in process ${pid}. Run one \`npm run mcp:http\` and connect every agent to it, or set DATABASE_URL.`,
        );
      }
      rmSync(file, { force: true }); // left behind by a process that is gone
    }
  }
  const release = () => rmSync(file, { force: true });
  process.once("exit", release);
  return release;
}

class PgliteDb implements Db {
  readonly engine = "pglite" as const;
  // Typed as any so we don't hard-depend on pglite's types at build time.
  private db: Promise<any>;
  private release = () => {};
  constructor() {
    const dir = process.env.PGLITE_DIR; // undefined -> in-memory
    if (dir) this.release = lockDir(dir);
    this.db = import("@electric-sql/pglite").then(({ PGlite }) => {
      return dir ? new PGlite(dir) : new PGlite();
    });
  }
  async query<T = any>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const db = await this.db;
    const res = await db.query(sql, params);
    return { rows: res.rows as T[] };
  }
  async exec(sql: string): Promise<void> {
    const db = await this.db;
    await db.exec(sql);
  }
  async close(): Promise<void> {
    const db = await this.db;
    await db.close?.();
    this.release();
  }
}

let singleton: Db | null = null;

/** Get the process-wide database client (one engine per process). */
export function getDb(): Db {
  if (!singleton) {
    const engine = chooseEngine();
    singleton = engine === "pg" ? new PgDb() : new PgliteDb();
    if (engine === "pglite") {
      const where = process.env.PGLITE_DIR ? `dir=${process.env.PGLITE_DIR}` : "in-memory";
      console.error(`[mnemex] db engine: pglite (embedded Postgres, ${where})`);
    } else {
      console.error("[mnemex] db engine: pg (DATABASE_URL -> Postgres/YugabyteDB)");
    }
  }
  return singleton;
}

/** For tests: drop the cached client so the next getDb() re-reads env. */
export function resetDbForTests(): void {
  singleton = null;
}
