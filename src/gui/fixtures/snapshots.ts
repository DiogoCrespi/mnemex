/**
 * Offline snapshot fixtures: the DOM-derived role/name trees of the fixture site, captured
 * ONCE from live headless Chromium (via src/gui/browser.ts's extractor) and saved to
 * snapshots.json. They let the full skeleton -> screen_id -> affordance -> transition
 * pipeline run (tests, and the demo when no browser is available) with byte-for-byte the
 * same input a live browser produces — so the offline path exercises identical code.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { DomNode } from "../skeleton.js";

const here = dirname(fileURLToPath(import.meta.url));

export type SnapshotName = "home" | "docs";

const data = JSON.parse(readFileSync(join(here, "snapshots.json"), "utf8")) as Record<SnapshotName, DomNode>;

export function loadSnapshot(name: SnapshotName): DomNode {
  const snap = data[name];
  if (!snap) throw new Error(`no snapshot fixture named "${name}"`);
  return snap;
}
