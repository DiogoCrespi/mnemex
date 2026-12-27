/** Postgres/YugabyteDB connection pool. Yugabyte is PG wire-compatible, so `pg` works as-is. */
import pg from "pg";

const { Pool } = pg;

let pool: pg.Pool | null = null;

export function getPool(): pg.Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set (see .env.example)");
    pool = new Pool({ connectionString, max: 10 });
  }
  return pool;
}
