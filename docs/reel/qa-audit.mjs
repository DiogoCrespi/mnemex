import { chromium } from "playwright";
const base = "http://localhost:8787";
const dir = "/tmp/claude-0/reel/audit";
import fs from "fs"; fs.mkdirSync(dir, { recursive: true });
const b = await chromium.launch();

async function shot(name, w, h, fn) {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  await p.goto(base, { waitUntil: "networkidle" });
  await p.waitForTimeout(2200);
  if (fn) { await fn(p); await p.waitForTimeout(900); }
  await p.screenshot({ path: `${dir}/${name}.png`, fullPage: false });
  await p.close();
  console.log("shot", name);
}

// decisions + why open
await shot("dec", 1600, 1150, async (p) => {
  const rows = p.locator("#decision-rows tr"); const n = await rows.count();
  for (let i = 0; i < n; i++) if ((await rows.nth(i).innerText()).toLowerCase().includes("supersed")) { await rows.nth(i).click(); break; }
});
// GUI tab
await shot("gui", 1600, 1150, async (p) => { await p.locator('.tab[data-tab="gui"]').click(); });
// Impact tab
await shot("impact", 1600, 1150, async (p) => { await p.locator('.tab[data-tab="impact"]').click(); });
// narrow / responsive
await shot("narrow", 860, 1150, null);

await b.close();
console.log("DONE");
