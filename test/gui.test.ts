/**
 * Tests for the GUI / Affordance + Screen-Transition memory layer.
 * Runs on embedded PGlite + the offline Meko fallback (no browser, no services).
 */
import "dotenv/config";
import { test, before } from "node:test";
import assert from "node:assert/strict";

delete process.env.DATABASE_URL;
process.env.MNEMEX_DB = "pglite";
delete process.env.MEKO_MCP_URL; // -> LocalMekoClient

const { ensureSchema } = await import("../src/db/init.js");
const { LocalMekoClient } = await import("../src/mcp/meko-client.js");
const { GuiMemory } = await import("../src/gui/gui-memory.js");
const { buildSkeleton, screenIdOf, identify, controlKey } = await import("../src/gui/skeleton.js");
const { learnAffordance, recallBeforeActing, partitionControls, formatAffordances } = await import(
  "../src/gui/affordance.js"
);
const { TransitionGraph, LoopDetector, recordAndCheck } = await import("../src/gui/transitions.js");
const { loadSnapshot } = await import("../src/gui/fixtures/snapshots.js");

type Node = import("../src/gui/skeleton.js").DomNode;

const DATAPACK = "test-gui";
const meko = new LocalMekoClient({ mcpUrl: "", apiKey: "", datapack: DATAPACK });
const gui = new GuiMemory(meko);

before(async () => {
  await ensureSchema();
});

// A small synthetic screen: nav + main with a button and a link.
function screen(headingName: string, bodyText: string): Node {
  return {
    role: "document",
    children: [
      { role: "navigation", name: "Main", children: [
        { role: "link", name: "Home" },
        { role: "link", name: "Docs" },
      ] },
      { role: "main", children: [
        { role: "heading", name: headingName },
        { role: "generic", name: bodyText }, // volatile content — must be ignored
        { role: "button", name: "Save" },
        { role: "link", name: "Get Started" },
      ] },
    ],
  };
}

test("skeleton + screen_id are deterministic and ignore volatile content", () => {
  const a = identify(screen("Welcome", "Build #4821 · just now"));
  const b = identify(screen("Welcome (totally different)", "Build #9999 · 2 days ago"));
  // Headings and generic text are volatile: changing them must NOT change the screen_id.
  assert.equal(a.screenId, b.screenId, "same structure + controls -> same screen_id");
  assert.match(a.screenId, /^scr_[0-9a-f]{16}$/);
  // digest is stable across repeated builds
  assert.equal(buildSkeleton(screen("x", "y")).digest, buildSkeleton(screen("x", "y")).digest);
});

test("changing a control changes the screen_id", () => {
  const base = screen("Welcome", "body");
  const changed = JSON.parse(JSON.stringify(base)) as Node;
  // rename the button: a control identity change => a different screen
  changed.children![1].children![2].name = "Delete";
  assert.notEqual(identify(base).screenId, identify(changed).screenId);
});

test("skeleton extracts control identities", () => {
  const { skeleton } = identify(screen("Welcome", "body"));
  const keys = skeleton.controls.map((c) => c.key).sort();
  assert.deepEqual(keys, ["button:save", "link:docs", "link:get started", "link:home"].sort());
});

test("affordance memory: record an outcome, recall it before acting", async () => {
  const { screenId, skeleton } = identify(screen("Welcome", "body"));
  await gui.rememberScreen({
    screenId, label: "Welcome", digest: skeleton.digest,
    controlKeys: skeleton.controls.map((c) => c.key), capturedBy: "agent-a",
  });
  const key = controlKey("button", "Save");
  await learnAffordance(gui, {
    screenId, control: { role: "button", name: "save", key },
    outcome: "persists the form and shows a toast", observedBy: "agent-a",
  });

  const recalled = await recallBeforeActing(gui, screenId, key);
  assert.ok(recalled, "affordance recalled");
  assert.match(recalled!.outcome, /persists the form/);

  // partitionControls separates known from unknown controls
  const recall = await gui.recallScreen(screenId);
  const { known, unknown } = partitionControls(skeleton.controls, recall.affordances);
  assert.equal(known.length, 1);
  assert.ok(unknown.some((c) => c.key === "link:get started"));

  // the formatted block is the compact TEXT an agent reads instead of a screenshot
  const text = formatAffordances(skeleton, recall.affordances);
  assert.match(text, /button "save": persists the form/);
  assert.match(text, /unknown/); // untried controls flagged
});

test("recallScreen is unknown for a never-seen screen", async () => {
  const unknownId = screenIdOf("nothing-like-this-was-ever-stored");
  const r = await gui.recallScreen(unknownId);
  assert.equal(r.known, false);
  assert.equal(r.affordances.length, 0);
});

test("transition graph records edges and recalls outgoing", async () => {
  const graph = new TransitionGraph();
  const detector = new LoopDetector("scr_home");
  await recordAndCheck(gui, graph, detector, { from: "scr_home", action: "link:get started", to: "scr_docs" }, "agent-a");
  assert.equal(graph.outgoing("scr_home").length, 1);

  const recall = await gui.recallScreen("scr_home");
  assert.ok(recall.outgoing.some((t) => t.toScreenId === "scr_docs" && t.action === "link:get started"));
});

test("loop detection flags a revisited screen and a repeated edge", () => {
  const d = new LoopDetector("A");
  assert.equal(d.step("B", "go").loop, false);
  const revisit = d.step("A", "back"); // A seen before -> loop
  assert.equal(revisit.loop, true);
  assert.deepEqual(revisit.cycle, ["A", "B", "A"]);

  const repeat = d.step("B", "go"); // same A-go->B edge as the first step -> repeated edge
  assert.equal(repeat.loop, true);
  assert.equal(repeat.repeatedEdge, true);
});

test("end-to-end over saved browser snapshots: recognise + recall without a browser", async () => {
  const home = identify(loadSnapshot("home"));
  const docs = identify(loadSnapshot("docs"));
  assert.notEqual(home.screenId, docs.screenId);

  await gui.rememberScreen({
    screenId: home.screenId, label: "Home", digest: home.skeleton.digest,
    controlKeys: home.skeleton.controls.map((c) => c.key), capturedBy: "agent-a",
  });
  const key = controlKey("link", "Get Started");
  await learnAffordance(gui, {
    screenId: home.screenId, control: { role: "link", name: "get started", key },
    outcome: 'navigates to "Getting Started"', resultingScreenId: docs.screenId, observedBy: "agent-a",
  });

  // cold recognition: from the skeleton alone we know the screen and its affordance
  const r = await gui.recallScreen(home.screenId);
  assert.equal(r.known, true);
  const af = r.affordances.find((a) => a.controlKey === key);
  assert.equal(af?.resultingScreenId, docs.screenId);
});
