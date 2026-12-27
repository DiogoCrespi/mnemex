/**
 * Mnemex read-only dashboard — visual workbench for ContextCon judges and demo video.
 *
 * Dependency-free HTTP server (Node built-in `http`) reading the same Postgres/Yugabyte +
 * Meko datapack used by coding and browser/GUI agents.
 *
 * Routes:
 *   GET /                 -> light editorial dashboard (Decisions + GUI Graph + Token Impact)
 *   GET /api/replay       -> decision timeline + edges (existing contract preserved)
 *   GET /api/why?id=...   -> full rationale/evidence/edge chain for a decision
 *   GET /api/recall?q=... -> cross-domain Meko context_search over the shared datapack
 *   GET /api/gui          -> screen/transition graph, learned affordances & loop warnings
 *   GET /api/impact       -> live JSON output consumed from scripts/impact.ts & impact-gui.ts
 *                            (cached after first run; pass ?refresh=1 to re-execute scripts)
 */
import "dotenv/config";
import { createServer, type ServerResponse } from "node:http";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getDb } from "../src/db/client.js";
import { ensureSchema } from "../src/db/init.js";
import { mekoFromEnv, type MekoItem } from "../src/mcp/meko-client.js";
import { Mnemex } from "../src/core/mnemex.js";
import { seedScenario } from "../src/agents/seed.js";
import {
  GuiMemory,
  type ScreenMemory,
  type AffordanceMemory,
  type TransitionMemory,
} from "../src/gui/gui-memory.js";
import { identify, approxTokens, controlKey } from "../src/gui/skeleton.js";
import { learnAffordance } from "../src/gui/affordance.js";
import {
  TransitionGraph,
  LoopDetector,
  recordAndCheck,
  type LoopReport,
} from "../src/gui/transitions.js";
import { FixtureDriver } from "../src/gui/explorer.js";

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.MNEMEX_HTTP_PORT ?? 8787);
const DATAPACK = process.env.MEKO_DATAPACK ?? "mnemex-demo";
const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = existsSync(join(here, "..", "scripts", "impact.ts"))
  ? join(here, "..")
  : join(here, "..", "..");

const meko = mekoFromEnv();
const mnemex = new Mnemex(meko);
const gui = new GuiMemory(meko);

interface LoopWarningEntry {
  step: number;
  agent: string;
  from: string;
  action: string;
  to: string;
  repeatedEdge: boolean;
  warning: string;
  cycle: string[];
}

interface ColdAgentSummary {
  agent: string;
  screensRecognised: number;
  screenshotsTaken: number;
  loopAvoided: boolean;
  avoidedAction?: string;
  avoidedTarget?: string;
  visited: string[];
}

interface GuiPayload {
  datapack: string;
  mekoMode: "remote" | "local";
  screens: Array<
    ScreenMemory & {
      skeletonTokens: number;
      affordances: AffordanceMemory[];
      outgoing: TransitionMemory[];
    }
  >;
  transitions: Array<TransitionMemory & { isLoopEdge: boolean }>;
  loopWarnings: LoopWarningEntry[];
  coldAgent: ColdAgentSummary;
}

interface ImpactBundle {
  generatedAt: string;
  decisionImpact: Record<string, unknown> | null;
  guiImpact: Record<string, unknown> | null;
  errors: string[];
}

let seededLoopWarnings: LoopWarningEntry[] = [];
let seededColdAgent: ColdAgentSummary = {
  agent: "browser-cold-b",
  screensRecognised: 0,
  screenshotsTaken: 0,
  loopAvoided: false,
  visited: [],
};
let cachedImpact: ImpactBundle | null = null;
let inflightImpact: Promise<ImpactBundle> | null = null;

function json(res: ServerResponse, code: number, data: unknown) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
  });
  res.end(body);
}

function parseJsonTail(stdout: string): Record<string, unknown> {
  const trimmed = stdout.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Script did not emit a JSON object on stdout");
  }
  return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
}

async function runMetricScript(scriptRelPath: string): Promise<Record<string, unknown>> {
  const scriptPath = join(REPO_ROOT, scriptRelPath);
  const { stdout } = await execFileAsync(
    process.execPath,
    ["--import", "tsx", scriptPath],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, MEKO_DATAPACK: DATAPACK },
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  return parseJsonTail(stdout);
}

async function loadImpact(refresh = false): Promise<ImpactBundle> {
  if (cachedImpact && !refresh) return cachedImpact;
  if (inflightImpact && !refresh) return inflightImpact;

  inflightImpact = (async () => {
    const errors: string[] = [];
    const [decRes, guiRes] = await Promise.allSettled([
      runMetricScript("scripts/impact.ts"),
      runMetricScript("scripts/impact-gui.ts"),
    ]);
    let decisionImpact: Record<string, unknown> | null = null;
    let guiImpact: Record<string, unknown> | null = null;

    if (decRes.status === "fulfilled") decisionImpact = decRes.value;
    else errors.push(`impact.ts: ${decRes.reason instanceof Error ? decRes.reason.message : String(decRes.reason)}`);

    if (guiRes.status === "fulfilled") guiImpact = guiRes.value;
    else errors.push(`impact-gui.ts: ${guiRes.reason instanceof Error ? guiRes.reason.message : String(guiRes.reason)}`);

    const bundle: ImpactBundle = {
      generatedAt: new Date().toISOString(),
      decisionImpact,
      guiImpact,
      errors,
    };
    cachedImpact = bundle;
    inflightImpact = null;
    return bundle;
  })();

  return inflightImpact;
}

async function listGuiMekoItems(): Promise<MekoItem[]> {
  if (meko.mode === "local") {
    const { rows } = await getDb().query<MekoItem>(
      `SELECT id, kind, title, text, tags FROM meko_items
       WHERE datapack = $1 AND kind IN ('screen', 'affordance', 'transition')
       ORDER BY created_at ASC`,
      [DATAPACK],
    );
    return rows;
  }
  const [sHits, aHits, tHits] = await Promise.all([
    meko.contextSearch("screen", { limit: 200 }),
    meko.contextSearch("affordance", { limit: 200 }),
    meko.contextSearch("transition", { limit: 200 }),
  ]);
  const byId = new Map<string, MekoItem>();
  for (const it of [...sHits, ...aHits, ...tHits]) {
    if (it.kind === "screen" || it.kind === "affordance" || it.kind === "transition") {
      byId.set(it.id, it);
    }
  }
  return [...byId.values()];
}

async function seedGuiIntoDatapack(): Promise<void> {
  const existing = await listGuiMekoItems();
  if (existing.some((i) => i.kind === "screen")) return;

  const AGENT_A = "browser-explorer-a";
  const ROUTE = [
    { role: "link", name: "Get Started" },
    { role: "link", name: "Back home" },
    { role: "link", name: "Get Started" },
  ];

  const driver = new FixtureDriver();
  const graph = new TransitionGraph();
  let tree = await driver.start();
  let { screenId, skeleton } = identify(tree);
  const detector = new LoopDetector(screenId);

  await gui.rememberScreen({
    screenId,
    label: driver.label(),
    digest: skeleton.digest,
    controlKeys: skeleton.controls.map((c) => c.key),
    capturedBy: AGENT_A,
  });

  const warnings: LoopWarningEntry[] = [];
  let stepNum = 0;
  for (const step of ROUTE) {
    stepNum++;
    const fromId = screenId;
    const key = controlKey(step.role, step.name);
    tree = await driver.act(step.role, step.name);
    const toLabel = driver.label();
    ({ screenId, skeleton } = identify(tree));

    await gui.rememberScreen({
      screenId,
      label: toLabel,
      digest: skeleton.digest,
      controlKeys: skeleton.controls.map((c) => c.key),
      capturedBy: AGENT_A,
    });
    await learnAffordance(gui, {
      screenId: fromId,
      control: { role: step.role, name: step.name.toLowerCase(), key },
      outcome: `navigates to "${toLabel}"`,
      resultingScreenId: screenId,
      observedBy: AGENT_A,
    });
    const { report } = await recordAndCheck(
      gui,
      graph,
      detector,
      { from: fromId, action: key, to: screenId },
      AGENT_A,
    );
    if (report.loop && report.warning) {
      warnings.push({
        step: stepNum,
        agent: AGENT_A,
        from: fromId,
        action: key,
        to: screenId,
        repeatedEdge: report.repeatedEdge,
        warning: report.warning,
        cycle: report.cycle ?? [fromId, screenId],
      });
    }
  }
  seededLoopWarnings = warnings;

  // Run cold Agent B over the stored GUI memory (zero screenshots, avoids loop).
  const coldDriver = new FixtureDriver();
  const coldDetector = new LoopDetector();
  let coldTree = await coldDriver.start();
  let coldId = identify(coldTree);
  const visited: string[] = [];
  let recognised = 0;
  let loopAvoided = false;
  let avoidedAction: string | undefined;
  let avoidedTarget: string | undefined;

  for (let i = 0; i < 6; i++) {
    const rec = await gui.recallScreen(coldId.screenId);
    if (!rec.known) break;
    recognised++;
    visited.push(coldId.screenId);
    coldDetector.step(coldId.screenId);

    const next = rec.outgoing.find((t) => !coldDetector.visited.includes(t.toScreenId));
    const loopEdge = rec.outgoing.find((t) => coldDetector.visited.includes(t.toScreenId));
    if (!next) {
      if (loopEdge) {
        loopAvoided = true;
        avoidedAction = loopEdge.action;
        avoidedTarget = loopEdge.toScreenId;
      }
      break;
    }
    const ctrl = coldId.skeleton.controls.find((c) => c.key === next.action);
    coldTree = await coldDriver.act(next.action.split(":")[0], ctrl?.name ?? "");
    coldId = identify(coldTree);
  }

  seededColdAgent = {
    agent: "browser-cold-b",
    screensRecognised: recognised,
    screenshotsTaken: 0,
    loopAvoided,
    avoidedAction,
    avoidedTarget,
    visited,
  };
  console.error("[mnemex] seeded GUI screen/affordance/transition memory into shared datapack");
}

function safeParse<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function buildGuiPayload(): Promise<GuiPayload> {
  const items = await listGuiMekoItems();
  const screensMap = new Map<string, ScreenMemory>();
  const affordancesByScreen = new Map<string, Map<string, AffordanceMemory>>();
  const transitionsRaw: TransitionMemory[] = [];

  for (const it of items) {
    if (it.kind === "screen") {
      const s = safeParse<ScreenMemory>(it.text);
      if (s?.screenId && !screensMap.has(s.screenId)) screensMap.set(s.screenId, s);
    } else if (it.kind === "affordance") {
      const a = safeParse<AffordanceMemory>(it.text);
      if (a?.screenId && a.controlKey) {
        if (!affordancesByScreen.has(a.screenId)) affordancesByScreen.set(a.screenId, new Map());
        affordancesByScreen.get(a.screenId)!.set(a.controlKey, a);
      }
    } else if (it.kind === "transition") {
      const t = safeParse<TransitionMemory>(it.text);
      if (t?.fromScreenId && t.toScreenId) transitionsRaw.push(t);
    }
  }

  // Re-evaluate loops across stored transitions when not freshly seeded.
  let warnings: LoopWarningEntry[] = seededLoopWarnings;
  if (warnings.length === 0 && transitionsRaw.length > 0) {
    const det = new LoopDetector(transitionsRaw[0].fromScreenId);
    const derived: LoopWarningEntry[] = [];
    transitionsRaw.forEach((t, idx) => {
      const rep: LoopReport = det.step(t.toScreenId, t.action);
      if (rep.loop && rep.warning) {
        derived.push({
          step: idx + 1,
          agent: t.observedBy,
          from: t.fromScreenId,
          action: t.action,
          to: t.toScreenId,
          repeatedEdge: rep.repeatedEdge,
          warning: rep.warning,
          cycle: rep.cycle ?? [t.fromScreenId, t.toScreenId],
        });
      }
    });
    warnings = derived;
  }

  const loopEdgeKeys = new Set(warnings.map((w) => `${w.from}|${w.action}|${w.to}`));
  const uniqueTransitions = new Map<string, TransitionMemory & { isLoopEdge: boolean }>();
  for (const t of transitionsRaw) {
    const k = `${t.fromScreenId}|${t.action}|${t.toScreenId}`;
    uniqueTransitions.set(k, { ...t, isLoopEdge: loopEdgeKeys.has(k) });
  }
  const transitions = [...uniqueTransitions.values()];

  const screens = [...screensMap.values()].map((s) => ({
    ...s,
    skeletonTokens: approxTokens(s.digest),
    affordances: [...(affordancesByScreen.get(s.screenId)?.values() ?? [])],
    outgoing: transitions.filter((t) => t.fromScreenId === s.screenId),
  }));

  return {
    datapack: DATAPACK,
    mekoMode: mnemex.mekoMode,
    screens,
    transitions,
    loopWarnings: warnings,
    coldAgent: seededColdAgent,
  };
}

const PAGE = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mnemex — Shared Memory, GUI Affordances & Decision Traces</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Anton&family=Fraunces:ital,opsz,wght@0,9..144,400;0,9..144,500;0,9..144,600;1,9..144,400;1,9..144,600&family=Inter:wght@400;500;600;700&display=swap');
  :root {
    /* Henry broadside — warm monochrome, no chromatic accent */
    --paper: #fafaf8;
    --surface: #fafaf8;
    --surface-muted: #f0efe9;
    --border: #e4e2da;        /* hairline */
    --border-strong: #2a2722; /* ink rule */
    --ink: #2a2722;           /* headline ink */
    --ink-soft: #56524b;
    --ink-faint: #645f57;  /* darkened for WCAG AA (~4.8:1 on paper) */
    --sepia: #3e3b36;
    /* color roles collapsed to monochrome inks */
    --accent: #2a2722;
    --accent-soft: #eceae2;
    --ok: #2a2722;
    --ok-bg: #efeee7;
    --warn: #3e3b36;
    --warn-bg: #eceae2;
    --danger: #2a2722;
    --danger-bg: #efeee7;
    --mono: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    --sans: "Inter", ui-sans-serif, system-ui, -apple-system, sans-serif;
    --serif: "Fraunces", Georgia, "Times New Roman", serif;
    --display: "Anton", "Inter", sans-serif;
  }

  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--paper); color: var(--ink); font: 14px/1.55 var(--sans); -webkit-font-smoothing: antialiased; }
  button, input { font: inherit; color: inherit; }

  .topbar {
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    padding: 16px 28px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    flex-wrap: wrap;
  }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand-mark {
    width: 34px; height: 34px; border-radius: 7px;
    background: var(--accent); color: #fff;
    display: grid; place-items: center; flex-shrink: 0;
  }
  .brand h1 { margin: 0; font-size: 18px; font-weight: 700; letter-spacing: -0.02em; }
  .brand-sub { font-size: 12.5px; color: var(--ink-soft); margin-top: 1px; }

  .meta-strip { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .pill {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 4px 10px; border-radius: 6px;
    background: var(--surface-muted); border: 1px solid var(--border);
    font-size: 12.5px; color: var(--ink-soft);
  }
  .pill code { font-family: var(--mono); font-size: 12px; color: var(--ink); font-weight: 600; }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); }
  .dot.local { background: var(--warn); }

  .kpi-strip {
    background: var(--paper);
    border-bottom: 1px solid var(--border);
    padding: 14px 28px;
    display: grid;
    grid-template-columns: repeat(4, minmax(150px, 1fr));
    gap: 24px;
  }
  .kpi { border-left: 2px solid var(--border-strong); padding-left: 14px; }
  .kpi.accent { border-left-color: var(--accent); }
  .kpi.ok { border-left-color: var(--ok); }
  .kpi.danger { border-left-color: var(--danger); }
  .kpi-label { font-size: 12.5px; color: var(--ink-soft); font-weight: 500; }
  .kpi-val {
    font-size: 24px; font-weight: 700; letter-spacing: -0.025em;
    font-variant-numeric: tabular-nums; margin-top: 2px; line-height: 1.2;
  }
  .kpi-note { font-size: 12px; color: var(--ink-faint); margin-top: 2px; }

  .nav-bar {
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    padding: 0 28px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
  }
  .tabs { display: flex; gap: 4px; }
  .tab {
    display: inline-flex; align-items: center; gap: 8px;
    padding: 12px 14px; border: none; background: transparent;
    color: var(--ink-soft); font-weight: 500; font-size: 13.5px;
    cursor: pointer; border-bottom: 2px solid transparent;
    transition: color .12s, border-color .12s;
  }
  .tab:hover { color: var(--ink); }
  .tab.active { color: var(--accent); border-bottom-color: var(--accent); font-weight: 600; }
  .tab-count {
    font-family: var(--mono); font-size: 11.5px; padding: 1px 6px;
    border-radius: 5px; background: var(--surface-muted); color: var(--ink-soft);
  }
  .tab.active .tab-count { background: var(--accent-soft); color: var(--accent); }

  .search-wrap {
    display: flex; align-items: center; gap: 8px;
    padding: 6px 10px; border: 1px solid var(--border); border-radius: 6px;
    background: var(--paper); min-width: 310px;
  }
  .search-wrap:focus-within { border-color: var(--accent); background: var(--surface); }
  .search-wrap input { border: none; background: transparent; outline: none; width: 100%; font-size: 13px; }

  .workspace { padding: 22px 28px 36px; max-width: 1440px; margin: 0 auto; }
  .panel-view { display: none; }
  .panel-view.active { display: block; }

  .split-main {
    display: grid;
    grid-template-columns: minmax(0, 1.35fr) minmax(340px, 0.95fr);
    gap: 22px;
    align-items: start;
  }
  .stack { display: flex; flex-direction: column; gap: 18px; }

  .panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
  }
  .panel.elevated { box-shadow: 0 2px 10px rgba(24, 28, 32, 0.05); }
  .panel-head {
    padding: 13px 18px;
    border-bottom: 1px solid var(--border);
    display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
    flex-wrap: wrap;
  }
  .panel-head h2 { margin: 0; font-size: 15px; font-weight: 650; letter-spacing: -0.01em; }
  .panel-head p { margin: 0; font-size: 12.5px; color: var(--ink-soft); }
  .panel-body { padding: 16px 18px; }

  .svg-stage {
    width: 100%;
    background: #f0efe9;
    border-bottom: 1px solid var(--border);
    overflow-x: auto;
  }
  .svg-stage svg { display: block; width: 100%; height: auto; min-height: 220px; }
  .graph-node { cursor: pointer; }
  .graph-node rect { transition: stroke-width .12s, fill .12s; }
  .graph-node:hover rect { stroke-width: 2.2; }

  .legend-row {
    display: flex; align-items: center; gap: 16px; flex-wrap: wrap;
    padding: 10px 18px; font-size: 12px; color: var(--ink-soft);
    background: var(--surface);
  }
  .legend-item { display: inline-flex; align-items: center; gap: 6px; }
  .swatch { width: 10px; height: 10px; border-radius: 3px; border: 1px solid transparent; }

  .list-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .list-table th {
    text-align: left; font-weight: 600; color: var(--ink-soft);
    padding: 9px 14px; border-bottom: 1px solid var(--border);
    background: var(--paper); font-size: 12.5px;
  }
  .list-table td {
    padding: 10px 14px; border-bottom: 1px solid var(--border);
    vertical-align: top;
  }
  .list-table tr:last-child td { border-bottom: none; }
  .list-table tbody tr.clickable { cursor: pointer; }
  .list-table tbody tr.clickable:hover { background: #f0efe9; }
  .list-table tbody tr.selected { background: var(--accent-soft); }

  .badge {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 2px 8px; border-radius: 5px; font-size: 12px; font-weight: 600;
    border: 1px solid transparent; white-space: nowrap;
  }
  .badge-open { background: var(--ok-bg); color: var(--ok); border-color: #2a2722; }
  .badge-superseded { background: var(--warn-bg); color: var(--warn); border-color: #2a2722; }
  .badge-loop { background: var(--danger-bg); color: var(--danger); border-color: #3e3b36; }
  .badge-info { background: var(--accent-soft); color: var(--accent); border-color: #2a2722; }
  .badge-neutral { background: var(--surface-muted); color: var(--ink-soft); border-color: var(--border); }

  .detail-title { font-size: 16px; font-weight: 700; margin: 0 0 6px; letter-spacing: -0.015em; }
  .detail-meta { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; font-size: 12.5px; color: var(--ink-soft); margin-bottom: 14px; }
  .field-label { font-size: 12px; font-weight: 600; color: var(--ink-soft); margin: 14px 0 5px; }
  .prose-box {
    background: var(--paper); border: 1px solid var(--border); border-radius: 6px;
    padding: 10px 12px; font-size: 13.5px; color: var(--ink);
  }
  .opt-row {
    display: flex; align-items: flex-start; gap: 8px;
    padding: 7px 10px; border-radius: 6px; margin-bottom: 6px;
    border: 1px solid var(--border); background: var(--surface);
  }
  .opt-row.chosen { background: var(--ok-bg); border-color: #2a2722; }
  .opt-row.rejected { background: var(--paper); color: var(--ink-soft); }
  .opt-row.rejected .opt-label { text-decoration: line-through; }
  .opt-note { font-size: 12px; color: var(--ink-soft); margin-top: 2px; }

  .evidence-row {
    border-left: 3px solid var(--accent);
    background: var(--paper); padding: 8px 11px; margin-bottom: 7px;
    border-radius: 0 5px 5px 0; font-size: 13px;
  }
  .edge-row {
    display: flex; align-items: center; gap: 8px; padding: 6px 10px;
    background: var(--warn-bg); border: 1px solid #2a2722; border-radius: 6px;
    margin-bottom: 6px; font-size: 12.5px; color: var(--warn);
  }

  .alert-box {
    border: 1px solid #3e3b36; background: var(--danger-bg);
    border-left: 4px solid var(--danger); border-radius: 6px;
    padding: 12px 14px; margin-bottom: 10px;
  }
  .alert-box.ok-box {
    border-color: #2a2722; background: var(--ok-bg); border-left-color: var(--ok);
  }
  .alert-head { display: flex; align-items: center; gap: 8px; font-weight: 650; font-size: 13.5px; color: var(--danger); }
  .ok-box .alert-head { color: var(--ok); }
  .alert-body { font-size: 12.5px; color: var(--ink); margin-top: 5px; }

  pre.digest {
    margin: 0; padding: 12px; border-radius: 6px;
    background: var(--paper); border: 1px solid var(--border);
    font: 12px/1.5 var(--mono); color: var(--ink);
    overflow-x: auto; white-space: pre;
  }
  .mono { font-family: var(--mono); font-size: 12px; }

  .impact-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 20px;
  }
  .bar-group { margin: 14px 0; }
  .bar-label-row {
    display: flex; justify-content: space-between; align-items: baseline;
    font-size: 13px; margin-bottom: 5px;
  }
  .bar-track {
    height: 22px; background: var(--surface-muted);
    border-radius: 5px; overflow: hidden; border: 1px solid var(--border);
  }
  .bar-fill {
    height: 100%; display: flex; align-items: center; padding-left: 8px;
    font-size: 11.5px; font-weight: 600; color: #fff; font-variant-numeric: tabular-nums;
    min-width: 4px;
  }
  .bar-before { background: #8a857c; }
  .bar-after { background: var(--accent); }
  .bar-distilled { background: var(--ok); }

  .btn {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 6px 12px; border-radius: 6px; cursor: pointer;
    border: 1px solid var(--border-strong); background: var(--surface);
    font-size: 12.5px; font-weight: 600; color: var(--ink);
  }
  .btn:hover { background: var(--surface-muted); }
  .btn:disabled { opacity: 0.55; cursor: wait; }

  .recall-drawer {
    margin-bottom: 18px;
    background: var(--surface);
    border: 1px solid var(--accent);
    border-radius: 8px;
    padding: 14px 18px;
    display: none;
  }
  .recall-drawer.open { display: block; }
  .recall-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 10px; margin-top: 10px; }
  .recall-hit {
    padding: 10px 12px; border-radius: 6px;
    background: var(--paper); border: 1px solid var(--border);
    border-left: 3px solid var(--accent);
  }

  .footnote {
    font-size: 12px; color: var(--ink-soft); line-height: 1.55;
    padding-top: 10px; border-top: 1px solid var(--border); margin-top: 12px;
  }

  @media (max-width: 980px) {
    .kpi-strip { grid-template-columns: repeat(2, 1fr); }
    .split-main, .impact-grid { grid-template-columns: 1fr; }
    .search-wrap { min-width: 220px; width: 100%; }
  }

  /* ============================================================
     HENRY BROADSIDE OVERRIDES — editorial monochrome, type-led
     ============================================================ */
  * { box-shadow: none !important; }
  html, body { background: var(--paper); color: var(--ink); font-family: var(--sans); letter-spacing: -0.011em; }

  /* structure: full-bleed ink rules instead of tinted bars */
  .topbar, .kpi-strip, .nav-bar { background: var(--paper); border-bottom: 1px solid var(--ink); }
  .topbar { padding: 12px 34px; }

  /* brand — serif wordmark, ink mark */
  .brand-mark { width: 30px; height: 30px; background: var(--ink) !important; color: var(--paper); border-radius: 10px; }
  .brand h1 { font-family: var(--serif); font-weight: 600; font-size: 22px; letter-spacing: -0.02em; }
  .brand-sub { font-family: var(--serif); font-style: italic; font-size: 12.5px; color: var(--ink-soft); }

  /* pills — outlined ghost, uppercase */
  .pill, .tab-count, .badge, .btn {
    border-radius: 12px; text-transform: uppercase; letter-spacing: 0.04em;
    font-size: 11px; font-weight: 600; background: transparent;
    border: 1px solid var(--border-strong); color: var(--ink);
  }
  .pill code { color: var(--ink); }
  .dot, .dot.local { background: var(--ink); }

  /* KPIs — the broadside move: huge serif numerals, no colored bars */
  .kpi-strip { padding: 13px 34px; gap: 20px; }
  .kpi, .kpi.accent, .kpi.ok, .kpi.danger { border-left: none; padding-left: 0; }
  .kpi-label { text-transform: uppercase; letter-spacing: 0.09em; font-size: 10px; font-weight: 700; color: var(--ink-faint); }
  .kpi-val { font-family: var(--serif); font-size: 30px; font-weight: 600; letter-spacing: -0.02em; line-height: 1.05; margin-top: 3px; }
  .kpi-note { font-family: var(--serif); font-style: italic; font-size: 12px; color: var(--ink-soft); margin-top: 1px; }

  /* nav tabs — uppercase, scale/ink emphasis, no color */
  .nav-bar { padding: 0 34px; }
  .search-wrap { min-width: 440px; }
  .tab { text-transform: uppercase; letter-spacing: 0.05em; font-size: 12px; font-weight: 700; color: var(--ink-faint); }
  .tab:hover { color: var(--ink); }
  .tab.active { color: var(--ink); border-bottom-color: var(--ink); }
  .tab.active .tab-count { background: var(--ink); color: var(--paper); }

  /* search — ink hairline, 12px */
  .search-wrap { border: 1px solid var(--border-strong); border-radius: 12px; background: var(--paper); }
  .search-wrap:focus-within { border-color: var(--ink); background: var(--paper); }

  /* panels — paper with ink rule, serif heads, no fill tint, no shadow */
  .workspace { max-width: 1460px; padding: 32px; }
  .panel, .panel.elevated { background: var(--paper); border: 1px solid var(--border-strong); border-radius: 12px; box-shadow: none; }
  .panel-head { border-bottom: 1px solid var(--border-strong); padding: 16px 20px; }
  .panel-head h2 { font-family: var(--serif); font-weight: 600; font-size: 22px; letter-spacing: -0.015em; }
  .panel-head p { text-transform: uppercase; letter-spacing: 0.07em; font-size: 10.5px; color: var(--ink-faint); }

  /* tables — editorial header */
  .list-table th { text-transform: uppercase; letter-spacing: 0.07em; font-size: 10.5px; color: var(--ink-faint); background: var(--paper); border-bottom: 1px solid var(--ink); }
  .list-table tbody tr.clickable:hover { background: var(--surface-muted); }
  .list-table tbody tr.selected { background: var(--surface-muted); }

  /* why() inspector */
  .detail-title { font-family: var(--serif); font-weight: 600; font-size: 26px; letter-spacing: -0.015em; }
  .field-label { text-transform: uppercase; letter-spacing: 0.07em; font-size: 10.5px; color: var(--ink-faint); }
  .prose-box, .opt-row, .recall-hit, .recall-drawer, .evidence-row, .edge-row, .alert-box, pre.digest { border-radius: 12px; }
  .prose-box { font-family: var(--serif); font-size: 15px; line-height: 1.4; background: var(--paper); border: 1px solid var(--border); }
  .opt-row { background: var(--paper); border: 1px solid var(--border-strong); }
  .opt-row.chosen { background: var(--surface-muted); border-color: var(--ink); }
  .opt-row.rejected { background: var(--paper); border-color: var(--border); color: var(--ink-faint); }
  .opt-row.rejected .opt-label { text-decoration: line-through; }
  .evidence-row { border-left: 3px solid var(--ink); background: var(--paper); }
  .edge-row { background: var(--surface-muted); border: 1px solid var(--ink); color: var(--ink); font-style: italic; }

  /* badges — outlined ink, superseded in italic sepia (no color) */
  .badge { border: 1px solid var(--ink) !important; color: var(--ink); background: transparent; }
  .badge-superseded { font-style: italic; color: var(--sepia); border-color: var(--sepia) !important; }
  /* status glyphs — colour-independent differentiation (IHC) */
  .badge-open::before { content: "\\25CB"; margin-right: 5px; font-style: normal; }       /* ○ hollow = active */
  .badge-superseded::before { content: "\\2298"; margin-right: 5px; font-style: normal; } /* ⊘ struck = replaced */
  .badge-loop::before { content: "\\21BB"; margin-right: 5px; font-style: normal; }        /* ⟳ cycle */

  /* buttons — ghost, invert on hover */
  .btn { border: 1px solid var(--ink); }
  .btn:hover { background: var(--ink); color: var(--paper); }

  /* recall drawer */
  .recall-drawer { border: 1px solid var(--ink); }
  .recall-hit { background: var(--paper); border: 1px solid var(--border); border-left: 3px solid var(--ink); }

  /* impact bars — monochrome stepped inks */
  .bar-track { background: var(--surface-muted); border: 1px solid var(--border-strong); border-radius: 12px; }
  .bar-before { background: var(--ink-faint); }
  .bar-after { background: var(--ink); }
  .bar-distilled { background: var(--sepia); }
  .bar-fill { color: var(--paper); }

  /* decision graph svg — force monochrome */
  .svg-stage { background: var(--paper); }
  .graph-node rect { fill: var(--paper) !important; stroke: var(--ink) !important; }
  .svg-stage svg text { fill: var(--ink) !important; }
  .svg-stage svg path, .svg-stage svg line, .svg-stage svg polygon { stroke: var(--ink) !important; }
  .swatch { border-radius: 12px; }
</style>
</head>
<body>

<header class="topbar">
  <div class="brand">
    <div class="brand-mark" aria-hidden="true">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="12" cy="18" r="3"/>
        <path d="M8.5 7.5 11 15.2M15.5 7.5 13 15.2M9 6h6"/>
      </svg>
    </div>
    <div>
      <h1>Mnemex</h1>
      <div class="brand-sub">Collective decision traces &amp; shared GUI affordance memory over Meko + YugabyteDB</div>
    </div>
  </div>
  <div class="meta-strip">
    <span class="pill">Datapack <code id="dp">loading</code></span>
    <span class="pill"><span id="mode-dot" class="dot"></span>Meko mode <code id="mode">loading</code></span>
  </div>
</header>

<section class="kpi-strip" aria-label="Key metrics">
  <div class="kpi accent">
    <div class="kpi-label">Decision trace graph</div>
    <div class="kpi-val" id="kpi-decisions">—</div>
    <div class="kpi-note" id="kpi-decisions-sub">Loading decisions and edges</div>
  </div>
  <div class="kpi ok">
    <div class="kpi-label">GUI screens &amp; affordances</div>
    <div class="kpi-val" id="kpi-gui">—</div>
    <div class="kpi-note" id="kpi-gui-sub">Loading screen memory</div>
  </div>
  <div class="kpi danger">
    <div class="kpi-label">Loop warnings caught</div>
    <div class="kpi-val" id="kpi-loops">—</div>
    <div class="kpi-note" id="kpi-loops-sub">Cold agent avoidance trace</div>
  </div>
  <div class="kpi accent">
    <div class="kpi-label">Token reduction (Before vs. After)</div>
    <div class="kpi-val" id="kpi-tokens">—</div>
    <div class="kpi-note" id="kpi-tokens-sub">Live output from impact scripts</div>
  </div>
</section>

<nav class="nav-bar" aria-label="Dashboard sections">
  <div class="tabs" role="tablist">
    <button class="tab active" role="tab" aria-selected="true" data-tab="decisions">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M8.5 7.8 15.5 16.2"/><circle cx="18" cy="6" r="3"/><path d="M9 6h6"/></svg>
      Decision Graph
      <span class="tab-count" id="cnt-decisions">0</span>
    </button>
    <button class="tab" role="tab" aria-selected="false" data-tab="gui">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 20h8M12 18v2"/></svg>
      GUI Screens, Affordances &amp; Loops
      <span class="tab-count" id="cnt-gui">0</span>
    </button>
    <button class="tab" role="tab" aria-selected="false" data-tab="impact">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16"/><rect x="6" y="10" width="4" height="7"/><rect x="14" y="5" width="4" height="12"/></svg>
      Token Impact (Before / After)
      <span class="tab-count" id="cnt-impact">Live</span>
    </button>
  </div>

  <div class="search-wrap" role="search">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#6c747c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
    <input id="recall-q" type="search" placeholder="Cross-domain Meko recall…" aria-label="Search shared Meko datapack">
  </div>
</nav>

<main class="workspace">
  <section id="recall-drawer" class="recall-drawer" aria-live="polite">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
      <div>
        <strong style="font-size:13.5px;">Cross-domain Meko recall</strong>
        <span id="recall-summary" style="font-size:12.5px;color:var(--ink-soft);margin-left:8px;"></span>
      </div>
      <button class="btn" id="recall-clear" type="button">Clear</button>
    </div>
    <div id="recall-hits" class="recall-grid"></div>
  </section>

  <!-- TAB 1: DECISION GRAPH -->
  <section id="view-decisions" class="panel-view active">
    <div class="split-main">
      <div class="stack">
        <div class="panel elevated">
          <div class="panel-head">
            <h2>Decision trace graph</h2>
            <p>Click any node to inspect options weighed, Meko evidence, and superseding edges</p>
          </div>
          <div class="svg-stage" id="decision-graph-stage"></div>
          <div class="legend-row">
            <span class="legend-item"><span class="swatch" style="background:#f0efe9;border-color:#2a2722;"></span>Status: open (active)</span>
            <span class="legend-item"><span class="swatch" style="background:#f0efe9;border-color:#3e3b36;"></span>Status: superseded</span>
            <span class="legend-item"><span class="swatch" style="background:#2a2722;"></span>Directed edge (supersedes / depends_on / informed_by)</span>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h2>Chronological decision log</h2>
            <p>Shared Postgres / YugabyteDB relational trace index</p>
          </div>
          <table class="list-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Decision</th>
                <th>Agent</th>
                <th>Status</th>
                <th>Confidence</th>
              </tr>
            </thead>
            <tbody id="decision-rows"></tbody>
          </table>
        </div>
      </div>

      <div class="panel elevated">
        <div class="panel-head">
          <h2>Why() trace inspector</h2>
          <p>Auditable rationale, rejected options &amp; Meko item pointers</p>
        </div>
        <div class="panel-body" id="why-panel">
          Select a decision node to replay its trace.
        </div>
      </div>
    </div>
  </section>

  <!-- TAB 2: GUI SCREENS, AFFORDANCES & LOOPS -->
  <section id="view-gui" class="panel-view">
    <div class="split-main">
      <div class="stack">
        <div class="panel elevated">
          <div class="panel-head">
            <h2>GUI screen-transition graph</h2>
            <p>Same Meko datapack: screens identified by text skeleton, no screenshots needed on recall</p>
          </div>
          <div class="svg-stage" id="gui-graph-stage"></div>
          <div class="legend-row">
            <span class="legend-item"><span class="swatch" style="background:#f0efe9;border-color:#2a2722;"></span>Remembered screen node (click to inspect)</span>
            <span class="legend-item"><span class="swatch" style="background:#2a2722;"></span>Learned transition</span>
            <span class="legend-item"><span class="swatch" style="background:#3e3b36;"></span>Loop-closing transition flagged by LoopDetector</span>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h2>Loop warnings &amp; cold-agent avoidance</h2>
            <p>Detected oscillations during blind exploration vs. cold start</p>
          </div>
          <div class="panel-body" id="loop-panel">Loading loop diagnostics...</div>
        </div>
      </div>

      <div class="stack">
        <div class="panel elevated">
          <div class="panel-head">
            <h2>Screen &amp; affordance inspector</h2>
            <p>Learned control outcomes recalled before acting</p>
          </div>
          <div class="panel-body" id="screen-inspector">
            Select a screen node on the left to inspect its skeleton and affordances.
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- TAB 3: TOKEN IMPACT -->
  <section id="view-impact" class="panel-view">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;flex-wrap:wrap;gap:12px;">
      <div>
        <h2 style="margin:0;font-size:17px;font-weight:700;letter-spacing:-0.015em;">Measured token impact — Before vs. After Mnemex</h2>
        <div style="font-size:13px;color:var(--ink-soft);" id="impact-meta">Consuming live JSON from scripts/impact.ts and scripts/impact-gui.ts</div>
      </div>
      <button class="btn" id="refresh-impact" type="button">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
        Re-run impact scripts
      </button>
    </div>

    <div class="impact-grid">
      <div class="panel elevated" id="impact-gui-card">
        <div class="panel-head">
          <h2>GUI vision tokens (scripts/impact-gui.ts)</h2>
          <span class="badge badge-open" id="gui-pct-badge">—</span>
        </div>
        <div class="panel-body" id="impact-gui-body">Loading GUI benchmark...</div>
      </div>

      <div class="panel elevated" id="impact-dec-card">
        <div class="panel-head">
          <h2>Coding decision recall (scripts/impact.ts)</h2>
          <span class="badge badge-info" id="dec-pct-badge">—</span>
        </div>
        <div class="panel-body" id="impact-dec-body">Loading decision benchmark...</div>
      </div>
    </div>
  </section>
</main>

<script>
const state = {
  replay: null,
  selectedDecisionId: null,
  gui: null,
  selectedScreenId: null,
  impact: null,
};

function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}
function fmt(n) {
  return typeof n === "number" ? n.toLocaleString("en-US") : "—";
}
async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

// --- Tabs -------------------------------------------------------------------
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.getAttribute("data-tab");
    document.querySelectorAll(".tab").forEach((b) => {
      const on = b === btn;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.querySelectorAll(".panel-view").forEach((v) => {
      v.classList.toggle("active", v.id === "view-" + target);
    });
  });
});

// --- Cross-domain Recall ----------------------------------------------------
const recallInput = document.getElementById("recall-q");
const recallDrawer = document.getElementById("recall-drawer");
const recallHits = document.getElementById("recall-hits");
const recallSummary = document.getElementById("recall-summary");
document.getElementById("recall-clear").addEventListener("click", () => {
  recallInput.value = "";
  recallDrawer.classList.remove("open");
});

let recallTimer = null;
recallInput.addEventListener("input", () => {
  clearTimeout(recallTimer);
  const q = recallInput.value.trim();
  if (!q) { recallDrawer.classList.remove("open"); return; }
  recallTimer = setTimeout(async () => {
    try {
      const data = await getJson("/api/recall?q=" + encodeURIComponent(q));
      recallDrawer.classList.add("open");
      recallSummary.textContent = data.hits.length + " matching items across coding + GUI memory";
      if (!data.hits.length) {
        recallHits.innerHTML = '<div style="font-size:13px;color:var(--ink-soft);">No matching items in this datapack.</div>';
        return;
      }
      recallHits.innerHTML = data.hits.map((h) => {
        const sc = typeof h.score === "number" ? "score " + h.score.toFixed(3) : "";
        return '<div class="recall-hit">' +
          '<div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:4px;">' +
          '<span class="badge badge-neutral">' + esc(h.kind) + '</span>' +
          '<span class="mono" style="color:var(--ink-faint);">' + esc(sc) + '</span></div>' +
          '<div style="font-weight:600;font-size:13px;">' + esc(h.title) + '</div>' +
          '<div style="font-size:12px;color:var(--ink-soft);margin-top:3px;word-break:break-word;">' + esc(String(h.text || "").slice(0, 140)) + '</div>' +
          '</div>';
      }).join("");
    } catch (e) {
      recallSummary.textContent = "Recall failed: " + e.message;
    }
  }, 220);
});

// --- Decision Graph SVG -----------------------------------------------------
function renderDecisionGraph() {
  const stage = document.getElementById("decision-graph-stage");
  const { decisions, edges } = state.replay;
  if (!decisions.length) {
    stage.innerHTML = '<div style="padding:24px;color:var(--ink-soft);">No decisions recorded yet.</div>';
    return;
  }
  const nodeW = 268, nodeH = 74, gapX = 96, padX = 28, padY = 48;
  const totalW = Math.max(690, padX * 2 + decisions.length * nodeW + Math.max(0, decisions.length - 1) * gapX);
  const totalH = 220;
  const pos = new Map();
  decisions.forEach((d, i) => {
    const x = padX + i * (nodeW + gapX);
    const y = padY + (i % 2 === 0 ? 18 : 56);
    pos.set(d.id, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 });
  });

  let svg = '<svg viewBox="0 0 ' + totalW + ' ' + totalH + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Decision trace graph">';
  svg += '<defs><marker id="arr-dec" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#2a2722"/></marker></defs>';

  // Edges (curved paths so supersedes pointing backwards are legible)
  edges.forEach((e, idx) => {
    const a = pos.get(e.src_id);
    const b = pos.get(e.dst_id);
    if (!a || !b) return;
    const forward = b.cx >= a.cx;
    const x1 = forward ? a.x + nodeW : a.x;
    const x2 = forward ? b.x : b.x + nodeW;
    const y1 = a.cy - 10;
    const y2 = b.cy - 10;
    const arcY = Math.min(a.y, b.y) - 28 - idx * 14;
    const midX = (x1 + x2) / 2;
    svg += '<path d="M ' + x1 + ' ' + y1 + ' Q ' + midX + ' ' + arcY + ' ' + x2 + ' ' + y2 + '" fill="none" stroke="#2a2722" stroke-width="1.8" marker-end="url(#arr-dec)"/>';
    svg += '<rect x="' + (midX - 46) + '" y="' + (arcY - 2) + '" width="92" height="20" rx="4" fill="#fafaf8" stroke="#2a2722"/>';
    svg += '<text x="' + midX + '" y="' + (arcY + 12) + '" text-anchor="middle" font-size="11" font-family="ui-monospace,monospace" font-weight="600" fill="#2a2722">' + esc(e.relation) + '</text>';
  });

  // Nodes
  decisions.forEach((d, i) => {
    const p = pos.get(d.id);
    const isSel = d.id === state.selectedDecisionId;
    const isSup = d.status === "superseded";
    const fill = isSel ? "#f0efe9" : (isSup ? "#f0efe9" : "#fafaf8");
    const stroke = isSel ? "#2a2722" : (isSup ? "#3e3b36" : "#2a2722");
    const sw = isSel ? 2.4 : 1.5;
    const shortTitle = d.title.length > 28 ? d.title.slice(0, 27) + "…" : d.title;
    svg += '<g class="graph-node" data-dec-id="' + esc(d.id) + '">';
    svg += '<rect x="' + p.x + '" y="' + p.y + '" width="' + nodeW + '" height="' + nodeH + '" rx="7" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + sw + '"/>';
    svg += '<text x="' + (p.x + 12) + '" y="' + (p.y + 23) + '" font-size="12" font-weight="700" fill="#181c20">' + (i + 1) + '. ' + esc(shortTitle) + '</text>';
    svg += '<text x="' + (p.x + 12) + '" y="' + (p.y + 42) + '" font-size="11.5" fill="#4e565e">by ' + esc(d.agent_id) + '</text>';
    svg += '<text x="' + (p.x + 12) + '" y="' + (p.y + 60) + '" font-size="11" font-family="ui-monospace,monospace" font-weight="600" fill="' + stroke + '">' + esc(d.status) + (d.confidence != null ? ', conf ' + d.confidence.toFixed(2) : '') + '</text>';
    svg += '</g>';
  });

  svg += '</svg>';
  stage.innerHTML = svg;
  stage.querySelectorAll("[data-dec-id]").forEach((g) => {
    g.addEventListener("click", () => selectDecision(g.getAttribute("data-dec-id")));
  });
}

function renderDecisionTable() {
  const tbody = document.getElementById("decision-rows");
  tbody.innerHTML = state.replay.decisions.map((d, i) => {
    const cls = "clickable" + (d.id === state.selectedDecisionId ? " selected" : "");
    const bCls = d.status === "superseded" ? "badge-superseded" : "badge-open";
    return '<tr class="' + cls + '" data-row-dec="' + esc(d.id) + '">' +
      '<td class="mono">' + (i + 1) + '</td>' +
      '<td><strong>' + esc(d.title) + '</strong><div style="font-size:12px;color:var(--ink-soft);">' + esc(d.chosen) + '</div></td>' +
      '<td class="mono">' + esc(d.agent_id) + '</td>' +
      '<td><span class="badge ' + bCls + '">' + esc(d.status) + '</span></td>' +
      '<td class="mono">' + (d.confidence != null ? d.confidence.toFixed(2) : "—") + '</td>' +
      '</tr>';
  }).join("");
  tbody.querySelectorAll("[data-row-dec]").forEach((tr) => {
    tr.addEventListener("click", () => selectDecision(tr.getAttribute("data-row-dec")));
  });
}

async function selectDecision(id) {
  state.selectedDecisionId = id;
  renderDecisionGraph();
  renderDecisionTable();
  const panel = document.getElementById("why-panel");
  panel.innerHTML = '<div style="color:var(--ink-soft);">Loading trace...</div>';
  const w = await getJson("/api/why?id=" + encodeURIComponent(id));
  const d = w.decision;
  const bCls = d.status === "superseded" ? "badge-superseded" : "badge-open";

  let html = '<h3 class="detail-title">' + esc(d.title) + '</h3>' +
    '<div class="detail-meta">' +
    '<span class="badge ' + bCls + '">' + esc(d.status) + '</span>' +
    '<span>Agent <code class="mono">' + esc(d.agent_id) + '</code></span>' +
    '<span>Confidence <strong class="mono">' + (d.confidence != null ? d.confidence.toFixed(2) : "—") + '</strong></span>' +
    '</div>' +
    '<div class="field-label">Question</div><div class="prose-box">' + esc(d.question) + '</div>' +
    '<div class="field-label">Chosen approach</div><div class="prose-box"><strong>' + esc(d.chosen) + '</strong></div>' +
    '<div class="field-label">Rationale</div><div class="prose-box">' + esc(d.rationale) + '</div>' +
    '<div class="field-label">Options weighed (' + w.options.length + ')</div>';

  w.options.forEach((o) => {
    const chosen = o.was_chosen;
    const icon = chosen
      ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#2a2722" stroke-width="2.4" style="flex-shrink:0;margin-top:2px;"><path d="M20 6 9 17l-5-5"/></svg>'
      : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#6c747c" stroke-width="2.2" style="flex-shrink:0;margin-top:2px;"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    html += '<div class="opt-row ' + (chosen ? "chosen" : "rejected") + '">' + icon +
      '<div><div class="opt-label" style="font-weight:600;">' + esc(o.label) + '</div>' +
      (o.pros ? '<div class="opt-note">Pros: ' + esc(o.pros) + '</div>' : '') +
      (o.cons ? '<div class="opt-note">Cons: ' + esc(o.cons) + '</div>' : '') +
      '</div></div>';
  });

  html += '<div class="field-label">Linked Meko evidence (' + w.evidence.length + ')</div>';
  if (!w.evidence.length) {
    html += '<div style="font-size:12.5px;color:var(--ink-faint);">No external Meko evidence pointers attached.</div>';
  } else {
    w.evidence.forEach((e) => {
      html += '<div class="evidence-row"><span class="badge badge-info" style="margin-right:6px;">' + esc(e.itemKind) + '</span>' +
        '<strong>' + esc(e.item ? e.item.title : e.mekoItemId) + '</strong>' +
        (e.note ? '<div style="font-size:12px;color:var(--ink-soft);margin-top:2px;">' + esc(e.note) + '</div>' : '') +
        '</div>';
    });
  }

  if (w.incoming.length || w.outgoing.length) {
    html += '<div class="field-label">Graph edges</div>';
    w.incoming.forEach((e) => {
      html += '<div class="edge-row"><span class="mono">' + esc(e.relation) + '</span> from <strong>' + esc(e.decision.title) + '</strong></div>';
    });
    w.outgoing.forEach((e) => {
      html += '<div class="edge-row"><span class="mono">' + esc(e.relation) + '</span> targets <strong>' + esc(e.decision.title) + '</strong></div>';
    });
  }

  panel.innerHTML = html;
}

// --- GUI Screen-Transition Graph & Inspector --------------------------------
function renderGuiGraph() {
  const stage = document.getElementById("gui-graph-stage");
  const { screens, transitions } = state.gui;
  if (!screens.length) {
    stage.innerHTML = '<div style="padding:24px;color:var(--ink-soft);">No GUI screens remembered in this datapack yet.</div>';
    return;
  }
  const nodeW = 230, nodeH = 78, gapX = 160, padX = 44, padY = 64;
  const totalW = Math.max(680, padX * 2 + screens.length * nodeW + Math.max(0, screens.length - 1) * gapX);
  const totalH = 235;
  const pos = new Map();
  screens.forEach((s, i) => {
    const x = padX + i * (nodeW + gapX);
    const y = padY;
    pos.set(s.screenId, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 });
  });

  let svg = '<svg viewBox="0 0 ' + totalW + ' ' + totalH + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="GUI screen transition graph">';
  svg += '<defs>' +
    '<marker id="arr-gui" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#2a2722"/></marker>' +
    '<marker id="arr-loop" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#3e3b36"/></marker>' +
    '</defs>';

  transitions.forEach((t, idx) => {
    const a = pos.get(t.fromScreenId);
    const b = pos.get(t.toScreenId);
    if (!a || !b) return;
    const forward = b.cx >= a.cx;
    const color = t.isLoopEdge ? "#3e3b36" : "#2a2722";
    const marker = t.isLoopEdge ? "url(#arr-loop)" : "url(#arr-gui)";
    const dash = t.isLoopEdge ? ' stroke-dasharray="5 3"' : "";
    const x1 = forward ? a.x + nodeW : a.x;
    const x2 = forward ? b.x : b.x + nodeW;
    const y1 = forward ? a.cy - 14 : a.cy + 14;
    const y2 = forward ? b.cy - 14 : b.cy + 14;
    const ctrlY = forward ? a.y - 34 - idx * 6 : a.y + nodeH + 46 + idx * 6;
    const midX = (x1 + x2) / 2;
    const lblY = forward ? ctrlY + 12 : ctrlY - 6;

    svg += '<path d="M ' + x1 + ' ' + y1 + ' Q ' + midX + ' ' + ctrlY + ' ' + x2 + ' ' + y2 + '" fill="none" stroke="' + color + '" stroke-width="2"' + dash + ' marker-end="' + marker + '"/>';
    const labelText = t.action + (t.isLoopEdge ? " (loop)" : "");
    const boxW = Math.max(118, labelText.length * 6.8 + 16);
    svg += '<rect x="' + (midX - boxW / 2) + '" y="' + (lblY - 14) + '" width="' + boxW + '" height="20" rx="4" fill="' + (t.isLoopEdge ? "#f0efe9" : "#fafaf8") + '" stroke="' + (t.isLoopEdge ? "#3e3b36" : "#2a2722") + '"/>';
    svg += '<text x="' + midX + '" y="' + lblY + '" text-anchor="middle" font-size="11" font-family="ui-monospace,monospace" font-weight="600" fill="' + color + '">' + esc(labelText) + '</text>';
  });

  screens.forEach((s) => {
    const p = pos.get(s.screenId);
    const isSel = s.screenId === state.selectedScreenId;
    const fill = isSel ? "#f0efe9" : "#fafaf8";
    const stroke = isSel ? "#2a2722" : "#4e565e";
    svg += '<g class="graph-node" data-scr-id="' + esc(s.screenId) + '">';
    svg += '<rect x="' + p.x + '" y="' + p.y + '" width="' + nodeW + '" height="' + nodeH + '" rx="7" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + (isSel ? 2.4 : 1.5) + '"/>';
    svg += '<text x="' + (p.x + 12) + '" y="' + (p.y + 24) + '" font-size="13.5" font-weight="700" fill="#181c20">' + esc(s.label || "Untitled screen") + '</text>';
    svg += '<text x="' + (p.x + 12) + '" y="' + (p.y + 44) + '" font-size="11" font-family="ui-monospace,monospace" fill="#2a2722">' + esc(s.screenId) + '</text>';
    const ctrlLbl = s.controlKeys.length === 1 ? "control" : "controls";
    const affLbl = s.affordances.length === 1 ? "affordance" : "affordances";
    svg += '<text x="' + (p.x + 12) + '" y="' + (p.y + 63) + '" font-size="11.5" fill="#4e565e">' + s.controlKeys.length + ' ' + ctrlLbl + ', ' + s.affordances.length + ' ' + affLbl + ', ~' + s.skeletonTokens + ' tok</text>';
    svg += '</g>';
  });

  svg += '</svg>';
  stage.innerHTML = svg;
  stage.querySelectorAll("[data-scr-id]").forEach((g) => {
    g.addEventListener("click", () => selectScreen(g.getAttribute("data-scr-id")));
  });
}

function renderLoops() {
  const box = document.getElementById("loop-panel");
  const { loopWarnings, coldAgent } = state.gui;
  let html = "";
  if (!loopWarnings.length) {
    html += '<div style="font-size:13px;color:var(--ink-soft);margin-bottom:12px;">No exploration loops recorded in this datapack.</div>';
  } else {
    loopWarnings.forEach((w) => {
      html += '<div class="alert-box">' +
        '<div class="alert-head">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/></svg>' +
        'Step ' + w.step + ' (' + esc(w.agent) + '): ' + (w.repeatedEdge ? 'Repeated transition oscillation' : 'Screen revisit cycle') +
        '</div>' +
        '<div class="alert-body">' + esc(w.warning) + '</div>' +
        '<div class="mono" style="margin-top:6px;color:var(--ink-soft);">Cycle: ' + esc(w.cycle.join(" -> ")) + ' | action: ' + esc(w.action) + '</div>' +
        '</div>';
    });
  }

  if (coldAgent && coldAgent.screensRecognised > 0) {
    html += '<div class="alert-box ok-box">' +
      '<div class="alert-head">' +
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>' +
      'Cold agent (' + esc(coldAgent.agent) + ') avoided the loop with 0 screenshots' +
      '</div>' +
      '<div class="alert-body">Recognised <strong>' + coldAgent.screensRecognised + '</strong> screens from Meko skeleton memory (' + coldAgent.screenshotsTaken + ' screenshots taken).' +
      (coldAgent.loopAvoided
        ? ' Planned ahead from stored transitions and stopped before repeating <code class="mono">' + esc(coldAgent.avoidedAction) + '</code> back to <code class="mono">' + esc(coldAgent.avoidedTarget) + '</code>.'
        : '') +
      '</div></div>';
  }
  box.innerHTML = html;
}

function selectScreen(screenId) {
  state.selectedScreenId = screenId;
  renderGuiGraph();
  const s = state.gui.screens.find((x) => x.screenId === screenId);
  const box = document.getElementById("screen-inspector");
  if (!s) { box.innerHTML = "Screen not found."; return; }

  let html = '<h3 class="detail-title">' + esc(s.label || s.screenId) + '</h3>' +
    '<div class="detail-meta">' +
    '<span class="badge badge-info mono">' + esc(s.screenId) + '</span>' +
    '<span>Captured by <code class="mono">' + esc(s.capturedBy) + '</code></span>' +
    '<span>Skeleton <strong class="mono">~' + s.skeletonTokens + ' tokens</strong></span>' +
    '</div>';

  html += '<div class="field-label">Learned affordances (' + s.affordances.length + ')</div>';
  if (!s.affordances.length) {
    html += '<div style="font-size:12.5px;color:var(--ink-soft);">No control outcomes recorded yet.</div>';
  } else {
    html += '<table class="list-table" style="border:1px solid var(--border);border-radius:6px;overflow:hidden;">' +
      '<thead><tr><th>Control key</th><th>Learned outcome</th><th>Leads to</th><th>Observed by</th></tr></thead><tbody>' +
      s.affordances.map((a) =>
        '<tr><td class="mono">' + esc(a.controlKey) + '</td>' +
        '<td>' + esc(a.outcome) + '</td>' +
        '<td class="mono">' + esc(a.resultingScreenId || "—") + '</td>' +
        '<td class="mono">' + esc(a.observedBy) + '</td></tr>'
      ).join("") +
      '</tbody></table>';
  }

  html += '<div class="field-label">Structural skeleton digest (replaces 1080p screenshot)</div>';
  html += '<pre class="digest">' + esc(s.digest) + '</pre>';
  box.innerHTML = html;
}

// --- Token Impact Panel (live scripts/impact.ts + scripts/impact-gui.ts) ----
function renderImpact() {
  const imp = state.impact;
  if (!imp) return;
  document.getElementById("impact-meta").textContent =
    "Live JSON executed at " + new Date(imp.generatedAt).toLocaleTimeString() + " from scripts/impact.ts and scripts/impact-gui.ts";

  const g = imp.guiImpact;
  const gBody = document.getElementById("impact-gui-body");
  if (g) {
    const before = g.modelled_screenshot_baseline.screenshot_tokens_avoided;
    const after = g.measured_exact.total_skeleton_plus_affordance_tokens;
    const pct = g.savings.reduction_pct;
    const afterW = Math.max(3, Math.round((after / before) * 100));
    document.getElementById("gui-pct-badge").textContent = "-" + pct + "% tokens";

    let html = '<div class="bar-group">' +
      '<div class="bar-label-row"><span><strong>Before</strong> — Vision agent screenshots (' + g.measured_exact.screens_visited_by_cold_agent + ' × ' + fmt(g.modelled_screenshot_baseline.screenshot_tokens_each) + ' tok) <span class="badge badge-neutral">Modelled</span></span><strong class="mono">' + fmt(before) + ' tok</strong></div>' +
      '<div class="bar-track"><div class="bar-fill bar-before" style="width:100%;">' + fmt(before) + ' tokens</div></div>' +
      '</div>' +
      '<div class="bar-group">' +
      '<div class="bar-label-row"><span><strong>After</strong> — Mnemex skeleton + affordance recall <span class="badge badge-open">Measured exact</span></span><strong class="mono">' + fmt(after) + ' tok</strong></div>' +
      '<div class="bar-track"><div class="bar-fill bar-after" style="width:' + afterW + '%;"></div></div>' +
      '</div>' +
      '<div class="field-label">Per-screen measured breakdown</div>' +
      '<table class="list-table" style="border:1px solid var(--border);">' +
      '<thead><tr><th>Screen</th><th>Skeleton</th><th>Affordances</th><th>Total read</th><th>Avoided</th></tr></thead><tbody>' +
      g.measured_exact.per_screen.map((s) =>
        '<tr><td><strong>' + esc(s.label || s.screenId) + '</strong> <span class="mono" style="color:var(--ink-faint);">' + esc(s.screenId) + '</span></td>' +
        '<td class="mono">' + fmt(s.skeleton_tokens) + '</td>' +
        '<td class="mono">' + fmt(s.affordance_tokens) + '</td>' +
        '<td class="mono"><strong>' + fmt(s.skeleton_tokens + s.affordance_tokens) + '</strong></td>' +
        '<td class="mono">' + fmt(g.modelled_screenshot_baseline.screenshot_tokens_each) + '</td></tr>'
      ).join("") +
      '</tbody></table>' +
      '<div class="footnote"><strong>Net saved:</strong> ' + fmt(g.savings.vision_tokens_saved) + ' tokens (' + pct + '%). Basis: ' + esc(g.modelled_screenshot_baseline.basis) + '</div>';
    gBody.innerHTML = html;
  } else {
    gBody.innerHTML = '<div class="alert-box"><div class="alert-head">impact-gui.ts unavailable</div><div class="alert-body">' + esc(imp.errors.join("; ")) + '</div></div>';
  }

  const c = imp.decisionImpact;
  const cBody = document.getElementById("impact-dec-body");
  if (c) {
    const before = c.modelled_rederivation.rederive_tokens_per_coldstart_mid;
    const payload = c.measured_exact.recall_payload_tokens;
    const distilled = c.measured_exact.distilled_decision_tokens;
    const pct = c.savings.reduction_pct_mid;
    const payW = Math.max(4, Math.round((payload / before) * 100));
    const disW = Math.max(2, Math.round((distilled / before) * 100));
    document.getElementById("dec-pct-badge").textContent = "-" + pct + "% tokens";

    let html = '<div class="bar-group">' +
      '<div class="bar-label-row"><span><strong>Before</strong> — Cold worker re-deriving raw source (' + fmt(c.modelled_rederivation.rederive_tokens_per_coldstart_range[0]) + '–' + fmt(c.modelled_rederivation.rederive_tokens_per_coldstart_range[1]) + ' range) <span class="badge badge-neutral">Modelled</span></span><strong class="mono">' + fmt(before) + ' tok</strong></div>' +
      '<div class="bar-track"><div class="bar-fill bar-before" style="width:100%;">' + fmt(before) + ' tokens</div></div>' +
      '</div>' +
      '<div class="bar-group">' +
      '<div class="bar-label-row"><span><strong>After</strong> — Full top-' + c.measured_exact.recall_hits + ' Meko recall payload <span class="badge badge-open">Measured exact</span></span><strong class="mono">' + fmt(payload) + ' tok</strong></div>' +
      '<div class="bar-track"><div class="bar-fill bar-after" style="width:' + payW + '%;"></div></div>' +
      '</div>' +
      '<div class="bar-group">' +
      '<div class="bar-label-row"><span><strong>Distilled</strong> — Single why() decision summary <span class="badge badge-open">Measured exact</span></span><strong class="mono">' + fmt(distilled) + ' tok</strong></div>' +
      '<div class="bar-track"><div class="bar-fill bar-distilled" style="width:' + disW + '%;"></div></div>' +
      '</div>' +
      '<table class="list-table" style="border:1px solid var(--border);margin-top:12px;">' +
      '<thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody>' +
      '<tr><td>Tokens saved per cold start (midpoint)</td><td class="mono"><strong>' + fmt(c.savings.tokens_saved_per_coldstart_mid) + '</strong></td></tr>' +
      '<tr><td>Estimated daily savings (' + c.savings.assumed_coldstarts_per_day + ' cold starts/day)</td><td class="mono">' + fmt(c.savings.est_tokens_saved_per_day) + '</td></tr>' +
      '<tr><td>Estimated monthly savings (30 days)</td><td class="mono"><strong>' + fmt(c.savings.est_tokens_saved_per_month) + '</strong></td></tr>' +
      '</tbody></table>' +
      '<div class="footnote"><strong>Anchors:</strong> ' + esc(c.modelled_rederivation.anchors) + '</div>';
    cBody.innerHTML = html;
  } else {
    cBody.innerHTML = '<div class="alert-box"><div class="alert-head">impact.ts unavailable</div><div class="alert-body">' + esc(imp.errors.join("; ")) + '</div></div>';
  }
}

document.getElementById("refresh-impact").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    state.impact = await getJson("/api/impact?refresh=1");
    renderImpact();
    updateKpis();
  } finally {
    btn.disabled = false;
  }
});

function updateKpis() {
  if (state.replay) {
    const decs = state.replay.decisions;
    const sup = decs.filter((d) => d.status === "superseded").length;
    document.getElementById("dp").textContent = state.replay.datapack;
    document.getElementById("mode").textContent = state.replay.mekoMode;
    document.getElementById("mode-dot").classList.toggle("local", state.replay.mekoMode === "local");
    document.getElementById("kpi-decisions").textContent = decs.length + " nodes";
    const edgeCount = state.replay.edges.length;
    document.getElementById("kpi-decisions-sub").textContent = edgeCount + (edgeCount === 1 ? " edge, " : " edges, ") + sup + " superseded";
    document.getElementById("cnt-decisions").textContent = String(decs.length);
  }
  if (state.gui) {
    const totalAff = state.gui.screens.reduce((n, s) => n + s.affordances.length, 0);
    document.getElementById("kpi-gui").textContent = state.gui.screens.length + " screens";
    document.getElementById("kpi-gui-sub").textContent = totalAff + " affordances, " + state.gui.transitions.length + " transitions";
    document.getElementById("cnt-gui").textContent = String(state.gui.screens.length);
    document.getElementById("kpi-loops").textContent = String(state.gui.loopWarnings.length);
    document.getElementById("kpi-loops-sub").textContent = state.gui.coldAgent.loopAvoided
      ? "Cold agent stopped with 0 screenshots"
      : "Monitored via LoopDetector";
  }
  if (state.impact) {
    const gPct = state.impact.guiImpact?.savings?.reduction_pct;
    const dPct = state.impact.decisionImpact?.savings?.reduction_pct_mid;
    document.getElementById("kpi-tokens").textContent =
      (gPct != null ? gPct + "%" : "—") + (dPct != null ? " / " + dPct + "%" : "");
    document.getElementById("kpi-tokens-sub").textContent = "GUI vision / code decision reduction";
  }
}

async function boot() {
  const [replay, guiData, impact] = await Promise.all([
    getJson("/api/replay"),
    getJson("/api/gui"),
    getJson("/api/impact"),
  ]);
  state.replay = replay;
  state.gui = guiData;
  state.impact = impact;
  updateKpis();

  if (replay.decisions.length) {
    await selectDecision(replay.decisions[replay.decisions.length - 1].id);
  } else {
    renderDecisionGraph();
    renderDecisionTable();
  }

  renderLoops();
  if (guiData.screens.length) {
    selectScreen(guiData.screens[0].screenId);
  } else {
    renderGuiGraph();
  }
  renderImpact();
}

boot().catch((e) => {
  document.getElementById("why-panel").textContent = "Failed to load dashboard data: " + e.message;
});
</script>
</body>
</html>`;

async function main() {
  await ensureSchema();

  const existing = await mnemex.replayDecisions(DATAPACK);
  if (existing.decisions.length === 0) {
    await seedScenario(mnemex, meko, DATAPACK);
    console.error("[mnemex] seeded decision scenario into empty datapack");
  }
  await seedGuiIntoDatapack();

  // Warm the live impact cache in background so first page load is instant.
  void loadImpact(false);

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
      if (url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(PAGE);
      } else if (url.pathname === "/api/replay") {
        const r = await mnemex.replayDecisions(DATAPACK);
        json(res, 200, { ...r, mekoMode: mnemex.mekoMode });
      } else if (url.pathname === "/api/why") {
        const id = url.searchParams.get("id")?.trim();
        if (!id) {
          json(res, 400, { error: "missing id query parameter" });
        } else if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
          json(res, 404, { error: "not found" });
        } else {
          const trace = await mnemex.why(id);
          trace ? json(res, 200, trace) : json(res, 404, { error: "not found" });
        }
      } else if (url.pathname === "/api/recall") {
        const hits = await mnemex.recall(String(url.searchParams.get("q") ?? ""), { limit: 8 });
        json(res, 200, { hits });
      } else if (url.pathname === "/api/gui") {
        const payload = await buildGuiPayload();
        json(res, 200, payload);
      } else if (url.pathname === "/api/impact") {
        const refresh = url.searchParams.get("refresh") === "1";
        const bundle = await loadImpact(refresh);
        json(res, 200, bundle);
      } else {
        json(res, 404, { error: "not found" });
      }
    } catch (e) {
      json(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  });

  server.listen(PORT, () =>
    console.error(`[mnemex] dashboard on http://localhost:${PORT}  (datapack=${DATAPACK})`),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
