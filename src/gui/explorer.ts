/**
 * A `Driver` produces the screen trees an agent navigates. Two implementations behind one
 * interface, so the demo's recording logic is identical whether a real browser is present:
 *
 *   - LiveDriver    — drives headless Chromium (Playwright) over the local fixture site,
 *                     clicking real links and reading the live DOM.
 *   - FixtureDriver — replays the saved snapshots with a small action map, for when no
 *                     browser binary is available (and for deterministic tests).
 *
 * Both return the same `{ role, name, children }` trees, so skeleton/affordance/transition
 * code downstream can't tell them apart.
 */

import type { DomNode } from "./skeleton.js";
import { loadSnapshot, type SnapshotName } from "./fixtures/snapshots.js";
import { normalizeName } from "./skeleton.js";

export interface Driver {
  readonly mode: "browser" | "fixture";
  /** Go to the start screen; return its tree. */
  start(): Promise<DomNode>;
  /** Act on a control by role + name; return the resulting screen's tree. */
  act(role: string, name: string): Promise<DomNode>;
  /** Human label of the current screen (for narration). */
  label(): string;
  close(): Promise<void>;
}

/* ----------------------------- fixture driver ----------------------------- */

const LABELS: Record<SnapshotName, string> = { home: "Home", docs: "Getting Started" };

// (currentScreen, normalized control name) -> next screen. Mirrors the fixture site's links.
const ACTION_MAP: Record<string, SnapshotName> = {
  "home::get started": "docs",
  "home::docs": "docs",
  "docs::back home": "home",
  "docs::home": "home",
};

export class FixtureDriver implements Driver {
  readonly mode = "fixture" as const;
  private current: SnapshotName = "home";

  async start(): Promise<DomNode> {
    this.current = "home";
    return loadSnapshot(this.current);
  }

  async act(_role: string, name: string): Promise<DomNode> {
    const key = `${this.current}::${normalizeName(name)}`;
    const next = ACTION_MAP[key];
    if (next) this.current = next;
    return loadSnapshot(this.current);
  }

  label(): string {
    return LABELS[this.current];
  }

  async close(): Promise<void> {}
}

/* ------------------------------- live driver ------------------------------ */

export class LiveDriver implements Driver {
  readonly mode = "browser" as const;
  private current: SnapshotName = "home";
  constructor(
    private agent: import("./browser.js").BrowserAgent,
    private baseUrl: string,
    private site: { close(): Promise<void> },
  ) {}

  async start(): Promise<DomNode> {
    this.current = "home";
    await this.agent.goto(`${this.baseUrl}/home.html`);
    return this.agent.tree();
  }

  async act(role: string, name: string): Promise<DomNode> {
    await this.agent.click(role, name);
    // track which fixture screen we're on from the resulting URL (for the label only)
    this.current = this.agent.url().includes("docs.html") ? "docs" : "home";
    return this.agent.tree();
  }

  label(): string {
    return LABELS[this.current];
  }

  async close(): Promise<void> {
    await this.agent.close();
    await this.site.close();
  }
}
