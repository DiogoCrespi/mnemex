/** Reads src/db/schema.sql and applies it to the current db (idempotent — all CREATE IF NOT EXISTS). */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { getDb } from "./client.js";

const here = dirname(fileURLToPath(import.meta.url));

export function readSchemaSql(): string {
  return readFileSync(join(here, "schema.sql"), "utf8");
}

export async function ensureSchema(): Promise<void> {
  await getDb().exec(readSchemaSql());
}
