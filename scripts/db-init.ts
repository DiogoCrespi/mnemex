/**
 * Applies src/db/schema.sql to the configured database.
 *
 * Works against either engine (see src/db/client.ts):
 *   - a real Postgres / YugabyteDB server when DATABASE_URL is set, or
 *   - the embedded PGlite store (optionally persisted via PGLITE_DIR) when it is not.
 */
import "dotenv/config";
import { getDb } from "../src/db/client.js";
import { ensureSchema } from "../src/db/init.js";

const db = getDb();
await ensureSchema();
console.error(`[mnemex] schema applied (engine=${db.engine}).`);
await db.close();
