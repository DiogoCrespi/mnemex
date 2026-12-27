/**
 * Affordance memory — "what does this control DO?", learned from experience and recalled
 * BEFORE acting.
 *
 * A vision-based agent re-discovers every button by clicking it and screenshotting the
 * result. Mnemex instead remembers, per screen + control, the OUTCOME of acting on it
 * (and, if it navigated, where it led). A cold agent then reads a few lines of text and
 * knows what the control will do without a trial click or a screenshot.
 *
 * This module is the thin, GUI-specific domain layer over GuiMemory (which does the actual
 * persistence into the shared Meko datapack). It adds: deriving affordance records from a
 * skeleton's controls, and formatting known affordances into the compact TEXT an agent
 * reads instead of a picture.
 */

import type { GuiMemory, AffordanceMemory } from "./gui-memory.js";
import type { Control, Skeleton } from "./skeleton.js";

export interface RecordAffordanceInput {
  screenId: string;
  control: Pick<Control, "role" | "name" | "key">;
  outcome: string;
  resultingScreenId?: string;
  observedBy: string;
}

/** Record the learned outcome of acting on one control of a screen. */
export async function learnAffordance(
  mem: GuiMemory,
  input: RecordAffordanceInput,
): Promise<AffordanceMemory> {
  const record: AffordanceMemory = {
    screenId: input.screenId,
    controlKey: input.control.key,
    role: input.control.role,
    name: input.control.name,
    outcome: input.outcome,
    resultingScreenId: input.resultingScreenId,
    observedBy: input.observedBy,
  };
  await mem.recordAffordance(record);
  return record;
}

/** Recall the outcome of a specific control before acting on it (null = never tried). */
export async function recallBeforeActing(
  mem: GuiMemory,
  screenId: string,
  controlKey: string,
): Promise<AffordanceMemory | null> {
  return mem.recallAffordance(screenId, controlKey);
}

/**
 * Split a screen's controls into those we already have affordance memory for and those we
 * don't — so an agent only needs to EXPLORE the unknown ones (the token/latency win).
 */
export function partitionControls(
  controls: Control[],
  known: AffordanceMemory[],
): { known: Array<{ control: Control; affordance: AffordanceMemory }>; unknown: Control[] } {
  const byKey = new Map(known.map((a) => [a.controlKey, a]));
  const knownOut: Array<{ control: Control; affordance: AffordanceMemory }> = [];
  const unknown: Control[] = [];
  for (const c of controls) {
    const a = byKey.get(c.key);
    if (a) knownOut.push({ control: c, affordance: a });
    else unknown.push(c);
  }
  return { known: knownOut, unknown };
}

/** Compact TEXT block an agent reads instead of a screenshot ("here's what each control does"). */
export function formatAffordances(skeleton: Skeleton, known: AffordanceMemory[]): string {
  const byKey = new Map(known.map((a) => [a.controlKey, a]));
  const lines = skeleton.controls.map((c) => {
    const a = byKey.get(c.key);
    if (a) {
      const to = a.resultingScreenId ? ` -> ${a.resultingScreenId}` : "";
      return `- ${c.role} "${c.name}": ${a.outcome}${to}`;
    }
    return `- ${c.role} "${c.name}": (unknown — never acted on)`;
  });
  return lines.join("\n");
}
