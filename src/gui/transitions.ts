/**
 * Screen-transition graph + loop detection.
 *
 * Edges are "screen A + action -> screen B". Recording them turns a GUI into a map an
 * agent can plan over instead of re-exploring. Loop detection warns when an agent is
 * about to re-enter a screen it has already been on in the current run — the classic
 * computer-use failure where an agent oscillates between two screens forever, burning
 * tokens on redundant screenshots.
 *
 * The graph is pure/in-memory and deterministic (testable offline). Persistence of edges
 * into the shared Meko datapack is done through GuiMemory; `recordAndCheck` combines the
 * two: persist the edge AND tell the caller whether the step closed a loop.
 */

import type { GuiMemory, TransitionMemory } from "./gui-memory.js";

export interface TransitionEdge {
  from: string;
  action: string;
  to: string;
}

export class TransitionGraph {
  private edges: TransitionEdge[] = [];

  add(edge: TransitionEdge): void {
    if (!this.edges.some((e) => e.from === edge.from && e.action === edge.action && e.to === edge.to)) {
      this.edges.push(edge);
    }
  }

  outgoing(from: string): TransitionEdge[] {
    return this.edges.filter((e) => e.from === from);
  }

  has(from: string, action: string): TransitionEdge | undefined {
    return this.edges.find((e) => e.from === from && e.action === action);
  }

  all(): TransitionEdge[] {
    return [...this.edges];
  }
}

export interface LoopReport {
  loop: boolean;
  /** true when the exact same edge (from,action,to) was already traversed this run */
  repeatedEdge: boolean;
  warning?: string;
  /** the cyclic slice of the visited screen path, when a revisit is detected */
  cycle?: string[];
}

/**
 * Tracks the path of screens an agent walks in one run and flags loops.
 *
 * `step()` is called with the screen the agent just arrived on (and optionally the action
 * that got it there). A loop is flagged when that screen already appears in the current
 * path (a revisit), and escalated when the same edge has been traversed before.
 */
export class LoopDetector {
  private path: string[] = [];
  private seenEdges = new Set<string>();

  constructor(start?: string) {
    if (start) this.path.push(start);
  }

  get visited(): string[] {
    return [...this.path];
  }

  step(toScreenId: string, viaAction?: string): LoopReport {
    const from = this.path[this.path.length - 1];
    const edgeKey = `${from ?? "∅"}→${viaAction ?? "?"}→${toScreenId}`;
    const repeatedEdge = this.seenEdges.has(edgeKey);
    if (from !== undefined) this.seenEdges.add(edgeKey);

    const priorIndex = this.path.indexOf(toScreenId);
    const revisit = priorIndex !== -1;
    this.path.push(toScreenId);

    if (!revisit && !repeatedEdge) {
      return { loop: false, repeatedEdge: false };
    }

    const cycle = revisit ? this.path.slice(priorIndex) : undefined;
    const warning = repeatedEdge
      ? `loop: re-traversing the same transition ${edgeKey} — the agent is oscillating; stop and pick a different action.`
      : `loop: screen ${toScreenId} already visited this run (cycle length ${cycle!.length - 1}) — likely going in circles.`;
    return { loop: true, repeatedEdge, warning, cycle };
  }
}

/**
 * Persist a transition into the shared datapack AND report whether the step closed a loop,
 * updating the given detector + graph. One call for the common "I just navigated" case.
 */
export async function recordAndCheck(
  mem: GuiMemory,
  graph: TransitionGraph,
  detector: LoopDetector,
  edge: TransitionEdge,
  observedBy: string,
): Promise<{ persisted: TransitionMemory; report: LoopReport }> {
  graph.add(edge);
  const persisted: TransitionMemory = {
    fromScreenId: edge.from,
    action: edge.action,
    toScreenId: edge.to,
    observedBy,
  };
  await mem.recordTransition(persisted);
  const report = detector.step(edge.to, edge.action);
  return { persisted, report };
}
