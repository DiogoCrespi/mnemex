/**
 * Screen skeleton + screen_id — the text-first alternative to a screenshot.
 *
 * A computer-use / browser agent normally sends a full screenshot to the model to
 * understand "what screen am I on?" (~2,700 tokens at 1080p). Instead, Mnemex derives a
 * STRUCTURAL skeleton of the UI from the accessibility tree — roles, landmarks, headings
 * and the labels of interactive controls — and hashes it into a stable `screen_id`.
 *
 * The skeleton is intentionally lossy: it keeps the SHAPE of the screen (what controls
 * exist and how they are nested under which landmarks) and drops volatile content
 * (body prose, specific numbers, timestamps), so the same page recognises as the same
 * screen even when its dynamic text changes. That is what lets a cold agent say
 * "I've seen this screen before" from a few hundred tokens of TEXT alone.
 *
 * Cross-platform by construction: the input is a normalized accessibility tree
 * (`DomNode`). In the browser it comes from Playwright's `page.accessibility.snapshot()`
 * (Chromium on Linux/Mac/Win); in tests it comes from saved/synthetic snapshots. The
 * hashing + normalization below never touches a browser, so it is fully testable offline.
 */

import { createHash } from "node:crypto";

/**
 * A normalized accessibility node. This is exactly the shape Playwright's
 * `page.accessibility.snapshot()` returns (role / name / children), which is also the
 * shape a native UIA / AX tree reduces to — so the same code works across drivers.
 */
export interface DomNode {
  role?: string;
  name?: string;
  children?: DomNode[];
  /** optional, ignored by the skeleton; kept so drivers can attach extras */
  [k: string]: unknown;
}

/**
 * Roles that carry STRUCTURE/affordance (worth keeping in the skeleton) vs. roles that
 * are pure content (dropped). An agent recognises a screen by its structure and controls,
 * not by its paragraph text.
 */
const STRUCTURAL_ROLES = new Set([
  // landmarks
  "banner", "navigation", "main", "contentinfo", "complementary", "region", "search", "form",
  // headings / structure
  "heading", "article", "list", "listitem", "table", "row", "tabpanel", "dialog", "alertdialog",
  // interactive controls (these are the affordances)
  "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox",
  "option", "menu", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider",
  "spinbutton", "treeitem", "disclosure",
]);

/** Roles whose NAME is volatile content we must drop (keep the node's shape, not its words). */
const VOLATILE_NAME_ROLES = new Set([
  "heading", "article", "list", "listitem", "table", "row", "region", "tabpanel",
  "dialog", "alertdialog", "main", "banner", "contentinfo", "complementary",
]);

/** Roles we treat as interactive controls — their (role,name) pair is a stable affordance key. */
export const CONTROL_ROLES = new Set([
  "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox",
  "option", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider",
  "spinbutton", "treeitem", "disclosure",
]);

/** Normalize a control/landmark name so cosmetic differences don't change identity. */
export function normalizeName(name: string | undefined): string {
  if (!name) return "";
  return name
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\d+/g, "#") // counts/timestamps/ids collapse to '#', so "Inbox (3)" == "Inbox (12)"
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .trim()
    .slice(0, 80);
}

export interface SkeletonLine {
  depth: number;
  role: string;
  /** normalized name, kept only for controls + landmarks; "" when dropped as volatile */
  name: string;
}

export interface Control {
  /** stable identity of a control on a screen: `${role}:${normalizedName}` */
  key: string;
  role: string;
  name: string;
}

export interface Skeleton {
  lines: SkeletonLine[];
  controls: Control[];
  /** the canonical text that gets hashed — what the agent "reads" instead of a screenshot */
  digest: string;
}

/** Build the control identity used everywhere (affordance memory, transitions). */
export function controlKey(role: string, name: string): string {
  return `${role}:${normalizeName(name)}`;
}

/**
 * Reduce an accessibility tree to its structural skeleton. Pure + deterministic.
 */
export function buildSkeleton(root: DomNode | null | undefined): Skeleton {
  const lines: SkeletonLine[] = [];
  const controls: Control[] = [];

  const walk = (node: DomNode | undefined, depth: number) => {
    if (!node) return;
    const role = (node.role ?? "").toLowerCase();
    const keep = STRUCTURAL_ROLES.has(role);
    let nextDepth = depth;
    if (keep) {
      // Controls keep their normalized name (it's the affordance); landmarks/headings keep
      // their role but drop the volatile name text.
      const isControl = CONTROL_ROLES.has(role);
      const name = isControl ? normalizeName(node.name) : (VOLATILE_NAME_ROLES.has(role) ? "" : normalizeName(node.name));
      lines.push({ depth, role, name });
      if (isControl) {
        const key = controlKey(role, node.name ?? "");
        // de-dupe identical controls (e.g. repeated "next" buttons) — identity, not count
        if (!controls.some((c) => c.key === key)) controls.push({ key, role, name });
      }
      nextDepth = depth + 1;
    }
    for (const child of node.children ?? []) walk(child, nextDepth);
  };

  walk(root ?? undefined, 0);

  const digest = lines
    .map((l) => `${"  ".repeat(l.depth)}${l.role}${l.name ? `:${l.name}` : ""}`)
    .join("\n");

  return { lines, controls, digest };
}

/** Stable screen_id: a short, collision-resistant hash of the skeleton digest. */
export function screenIdOf(skeleton: Skeleton | string): string {
  const digest = typeof skeleton === "string" ? skeleton : skeleton.digest;
  return "scr_" + createHash("sha256").update(digest).digest("hex").slice(0, 16);
}

/** Convenience: tree -> { screenId, skeleton } in one call. */
export function identify(root: DomNode | null | undefined): { screenId: string; skeleton: Skeleton } {
  const skeleton = buildSkeleton(root);
  return { screenId: screenIdOf(skeleton), skeleton };
}

/** ~4 chars/token heuristic (same one the decision-trace impact script uses). */
export function approxTokens(s: string): number {
  return Math.ceil(s.length / 4);
}
