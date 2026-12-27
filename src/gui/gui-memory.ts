/**
 * GuiMemory — the persistence engine for the GUI / Affordance + Screen-Transition domain.
 *
 * This is the SECOND domain written into the SAME Meko datapack as the decision traces.
 * It does NOT fork the storage layer: it persists through the very same `MekoClient`
 * (`src/mcp/meko-client.ts`) that `src/core/mnemex.ts` uses, so a browser/GUI agent and a
 * coding agent literally share one datapack. Every item is a normal Meko memory tagged
 * with `mnemex_kind = screen | affordance | transition` (the remote client already carries
 * that in `metadata.mnemex_kind`), and recall rides on Meko `context_search` — the exact
 * same shared-context plumbing the rest of Mnemex uses.
 *
 * Items are keyed by `screen_id` (a stable hash of the UI skeleton, see skeleton.ts). To
 * recall everything known about a screen we `context_search` for that screen_id token and
 * exact-filter the hits, which works identically against the offline LocalMekoClient and a
 * live Meko datapack.
 */

import type { MekoClient, MekoItem } from "../mcp/meko-client.js";

export interface ScreenMemory {
  screenId: string;
  label?: string;
  url?: string;
  digest: string;
  controlKeys: string[];
  capturedBy: string;
}

export interface AffordanceMemory {
  screenId: string;
  controlKey: string;
  role: string;
  name: string;
  /** what acting on this control did, learned from experience */
  outcome: string;
  /** if the action navigated, the screen it led to */
  resultingScreenId?: string;
  observedBy: string;
}

export interface TransitionMemory {
  fromScreenId: string;
  action: string; // usually a controlKey
  toScreenId: string;
  observedBy: string;
}

/** Big enough that a screen's handful of screen/affordance/transition items all come back. */
const RECALL_LIMIT = 200;

export class GuiMemory {
  constructor(private meko: MekoClient) {}

  get mekoMode(): "remote" | "local" {
    return this.meko.mode;
  }

  // --- writes --------------------------------------------------------------

  async rememberScreen(s: ScreenMemory): Promise<MekoItem> {
    return this.meko.putItem({
      kind: "screen",
      title: `Screen ${s.screenId}${s.label ? ` — ${s.label}` : ""}`,
      // the screen_id and the skeleton digest live in the text so they are searchable AND
      // reconstructable by a cold agent; controls are listed for quick affordance lookup.
      text: JSON.stringify({
        screenId: s.screenId,
        label: s.label ?? null,
        url: s.url ?? null,
        controlKeys: s.controlKeys,
        digest: s.digest,
        capturedBy: s.capturedBy,
      }),
      tags: [s.screenId, "screen", s.capturedBy],
    });
  }

  async recordAffordance(a: AffordanceMemory): Promise<MekoItem> {
    return this.meko.putItem({
      kind: "affordance",
      title: `Affordance ${a.controlKey} @ ${a.screenId}`,
      text: JSON.stringify({
        screenId: a.screenId,
        controlKey: a.controlKey,
        role: a.role,
        name: a.name,
        outcome: a.outcome,
        resultingScreenId: a.resultingScreenId ?? null,
        observedBy: a.observedBy,
      }),
      tags: [a.screenId, "affordance", a.observedBy],
    });
  }

  async recordTransition(t: TransitionMemory): Promise<MekoItem> {
    return this.meko.putItem({
      kind: "transition",
      title: `Transition ${t.fromScreenId} -[${t.action}]-> ${t.toScreenId}`,
      text: JSON.stringify({
        fromScreenId: t.fromScreenId,
        action: t.action,
        toScreenId: t.toScreenId,
        observedBy: t.observedBy,
      }),
      // fromScreenId first: recalling a screen surfaces the edges OUT of it.
      tags: [t.fromScreenId, t.toScreenId, "transition", t.observedBy],
    });
  }

  // --- reads ---------------------------------------------------------------

  /**
   * Every GUI item whose content mentions this screen_id. Recall is keyed on an opaque
   * screen_id hash, which Meko's vector `context_search` cannot match — so we enumerate the
   * datapack (listItems -> Meko `memory_get_all`, an exact row scan) and exact-filter by
   * screen_id in the item's tags or text. (The offline client enumerates its table the same
   * way.) Classification is by payload shape in recallScreen, not by `kind`, because
   * `memory_get_all` does not return the item metadata that carries `mnemex_kind`.
   */
  private async itemsForScreen(screenId: string): Promise<MekoItem[]> {
    const all = await this.meko.listItems({ limit: RECALL_LIMIT });
    return all.filter((h) => h.tags?.includes(screenId) || h.text.includes(screenId));
  }

  /**
   * Parse an item's JSON payload. Tolerant of a human-readable title prefix the remote
   * client prepends to the memory text (e.g. "Screen scr_x — Home\n\n{...}"): if the whole
   * string isn't JSON, parse from the first "{".
   */
  private parse<T>(item: MekoItem): T | null {
    const t = item.text;
    try {
      return JSON.parse(t) as T;
    } catch {
      /* fall through */
    }
    const i = t.indexOf("{");
    if (i >= 0) {
      try {
        return JSON.parse(t.slice(i)) as T;
      } catch {
        /* not parseable */
      }
    }
    return null;
  }

  /** Recall everything the team knows about a screen, keyed by its screen_id. */
  async recallScreen(screenId: string): Promise<{
    known: boolean;
    screen: ScreenMemory | null;
    affordances: AffordanceMemory[];
    outgoing: TransitionMemory[];
  }> {
    const items = await this.itemsForScreen(screenId);
    let screen: ScreenMemory | null = null;
    const affordances: AffordanceMemory[] = [];
    const outgoing: TransitionMemory[] = [];

    // Classify by payload shape (kind-independent): a screen has a digest + controlKeys, an
    // affordance has a controlKey + outcome, a transition has from/to screen ids. This works
    // whether or not the backend returned `kind` in metadata.
    for (const it of items) {
      const obj = this.parse<any>(it);
      if (!obj || typeof obj !== "object") continue;
      if ("digest" in obj && "controlKeys" in obj) {
        if (obj.screenId === screenId && !screen) screen = obj as ScreenMemory;
      } else if ("controlKey" in obj && "outcome" in obj) {
        if (obj.screenId === screenId) affordances.push(obj as AffordanceMemory);
      } else if ("fromScreenId" in obj && "toScreenId" in obj) {
        if (obj.fromScreenId === screenId) outgoing.push(obj as TransitionMemory);
      }
    }
    // de-dupe affordances by controlKey (keep the most recent outcome seen)
    const byKey = new Map<string, AffordanceMemory>();
    for (const a of affordances) byKey.set(a.controlKey, a);
    // de-dupe transitions by (action -> toScreenId)
    const byEdge = new Map<string, TransitionMemory>();
    for (const t of outgoing) byEdge.set(`${t.action}→${t.toScreenId}`, t);

    return {
      known: screen !== null,
      screen,
      affordances: [...byKey.values()],
      outgoing: [...byEdge.values()],
    };
  }

  /** Recall the learned outcome of one specific control on one screen, BEFORE acting on it. */
  async recallAffordance(screenId: string, controlKey: string): Promise<AffordanceMemory | null> {
    const { affordances } = await this.recallScreen(screenId);
    return affordances.find((a) => a.controlKey === controlKey) ?? null;
  }
}
