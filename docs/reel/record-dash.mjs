// Records a screencast of the REAL Mnemex dashboard with a human-like animated
// cursor: eased glide to each target, click ripple, smooth scroll, jittered typing.
// Emits dash.webm + cues.json (caption timings synced to the video). Run from repo root.
import { chromium } from "playwright";
import { fileURLToPath } from "url";
import path from "path";
import fs from "fs";

const dir = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(dir, "out");
fs.mkdirSync(outDir, { recursive: true });
const URL = process.env.DASH_URL || "http://localhost:8787";

const browser = await chromium.launch({ args: ["--force-color-profile=srgb", "--hide-scrollbars"] });
const ctx = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  deviceScaleFactor: 1,
  recordVideo: { dir: outDir, size: { width: 1920, height: 1080 } },
});
const page = await ctx.newPage();

const cues = [];
let t0 = 0;
const now = () => (Date.now() - t0) / 1000;
const cue = (text) => cues.push({ start: +now().toFixed(2), text });
const hold = (ms) => page.waitForTimeout(ms);

await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForSelector("#decision-rows tr", { timeout: 15000 });

// ---- inject a visible, human-looking cursor + click ripple ----
await page.evaluate(() => {
  const c = document.createElement("div");
  c.id = "__vcursor";
  c.innerHTML =
    '<svg width="24" height="32" viewBox="0 0 24 32">' +
    '<path d="M3 2 L3 24 L9 18.5 L13.2 28 L16.4 26.6 L12.3 17.5 L20 17.5 Z" ' +
    'fill="#141414" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  Object.assign(c.style, {
    position: "fixed", left: "0", top: "0", zIndex: "2147483647",
    pointerEvents: "none", transform: "translate(960px,150px)",
    transition: "transform .07s linear",
    filter: "drop-shadow(0 2px 3px rgba(0,0,0,.4))",
  });
  document.body.appendChild(c);

  const ring = document.createElement("div");
  ring.id = "__vring";
  Object.assign(ring.style, {
    position: "fixed", left: "0", top: "0", width: "16px", height: "16px",
    borderRadius: "50%", border: "2px solid rgba(20,20,20,.85)",
    zIndex: "2147483646", pointerEvents: "none",
    transform: "translate(-100px,-100px)", opacity: "0",
  });
  document.body.appendChild(ring);

  window.addEventListener("mousemove", (e) => {
    c.style.transform = "translate(" + e.clientX + "px," + e.clientY + "px)";
  }, true);
  window.addEventListener("mousedown", (e) => {
    const x = e.clientX - 8, y = e.clientY - 8;
    ring.style.transition = "none";
    ring.style.transform = "translate(" + x + "px," + y + "px) scale(.5)";
    ring.style.opacity = "1";
    requestAnimationFrame(() => {
      ring.style.transition = "transform .45s ease-out, opacity .45s ease-out";
      ring.style.transform = "translate(" + x + "px," + y + "px) scale(2.6)";
      ring.style.opacity = "0";
    });
  }, true);
});

// ---- human cursor helpers ----
let cx = 960, cy = 150;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function glide(x, y) {
  const dist = Math.hypot(x - cx, y - cy);
  const steps = Math.max(16, Math.min(46, Math.round(dist / 16)));
  const sx = cx, sy = cy;
  // slight arc so the path isn't a dead-straight robot line
  const bow = (Math.random() - 0.5) * Math.min(90, dist * 0.18);
  const nx0 = -(y - sy), ny0 = (x - sx), nlen = Math.hypot(nx0, ny0) || 1;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; // easeInOutCubic
    const arc = Math.sin(t * Math.PI) * bow;
    const px = sx + (x - sx) * e + (nx0 / nlen) * arc;
    const py = sy + (y - sy) * e + (ny0 / nlen) * arc;
    await page.mouse.move(px, py);
    await sleep(15 + Math.random() * 12);
  }
  await page.mouse.move(x, y);
  cx = x; cy = y;
  await sleep(90 + Math.random() * 120); // settle, like a human aiming
}

async function centerOf(locator, capHeight = 44) {
  const b = await locator.boundingBox();
  if (!b) return null;
  return { x: b.x + b.width / 2, y: b.y + Math.min(b.height / 2, capHeight) };
}

async function clickLoc(locator, capHeight = 44) {
  const c = await centerOf(locator, capHeight);
  if (!c) { await locator.click(); return; }
  await glide(c.x, c.y);
  await page.mouse.down();
  await sleep(70);
  await page.mouse.up();
  await sleep(140);
}

async function typeHuman(text) {
  for (const ch of text) {
    await page.keyboard.type(ch);
    await sleep(ch === " " ? 70 + Math.random() * 60 : 45 + Math.random() * 70);
  }
}

t0 = Date.now(); // video-time zero ≈ first painted interaction
await hold(500);

// 1. Overview
cue("Mnemex — the shared Meko datapack, live on one dashboard.");
await hold(3000);
cue("Two decisions, recorded by two different agents.");
await hold(2600);

// 2. Open the superseded decision -> why()
const rows = page.locator("#decision-rows tr");
const n = await rows.count();
let supIdx = 0;
for (let i = 0; i < n; i++) {
  const t = (await rows.nth(i).innerText()).toLowerCase();
  if (t.includes("supersed")) { supIdx = i; break; }
}
await clickLoc(rows.nth(supIdx), 24);
await page.waitForSelector("#why-panel .detail-title", { timeout: 8000 });
cue("Click a decision — why() reconstructs the full rationale.");
await hold(3400);

const rej = page.locator("#why-panel .opt-row.rejected").first();
if (await rej.count()) { const c = await centerOf(rej, 30); if (c) await glide(c.x, c.y); }
cue("The rejected option, struck through — with the Meko evidence it weighed.");
await hold(3800);
cue("A typed graph edge shows the decision that superseded it.");
await hold(3200);

// 3. Open the other (open) decision
let openIdx = supIdx === 0 ? Math.min(1, n - 1) : 0;
await clickLoc(rows.nth(openIdx), 24);
cue("The follow-up decision that built on the first — recalled, not re-derived.");
await hold(3200);

// 4. Cross-domain recall
const q = page.locator("#recall-q");
await clickLoc(q, 14);
await typeHuman("where do we store shared memory?");
await hold(300);
await page.keyboard.press("Enter");
await page.waitForSelector("#recall-hits .recall-hit, #recall-drawer.open", { timeout: 8000 }).catch(() => {});
cue("Cross-domain recall — one Meko context_search over the whole datapack.");
await hold(4000);

// 5. GUI tab — browser-agent screen memory
await clickLoc(page.locator('.tab[data-tab="gui"]'), 20);
await hold(500);
cue("The browser agent's screen memory — recognised with no screenshots.");
await hold(2500);

// 6. Impact tab — measured savings
await clickLoc(page.locator('.tab[data-tab="impact"]'), 20);
await hold(500);
cue("Measured impact: ~94% fewer recall tokens, 97.2% fewer vision tokens.");
await hold(3200);

cue("One governed datapack. Two agents. An auditable memory of why.");
await hold(3000);

const total = now();
// camera scenes: full frame while the cursor first moves, then ONE quick zoom
// into the working area (covers all the clicks), held static, then zoom back out.
const scenes = [
  { t: 0, z: 1.0, x: 960, y: 540 },
  { t: +(((cues[1] && cues[1].start) || 3) + 1.3).toFixed(2), z: 1.15, x: 960, y: 560 },
  { t: +(((cues[9] && cues[9].start) || (total - 3))).toFixed(2), z: 1.0, x: 960, y: 540 },
];
const video = page.video();
await ctx.close();
const webm = await video.path();
await browser.close();
fs.writeFileSync(path.join(outDir, "cues.json"), JSON.stringify({ total, cues, scenes }, null, 2));
console.log("DASH_WEBM=" + webm);
console.log("TOTAL=" + total.toFixed(1));
console.log("CUES=" + cues.length);
