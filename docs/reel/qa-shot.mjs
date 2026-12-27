import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:8787";
const out = process.argv[3] || "/tmp/claude-0/reel/henry.png";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
await p.goto(url, { waitUntil: "networkidle" });
await p.waitForTimeout(2500); // let webfonts settle
// open the why panel by clicking the superseded row for a richer shot
try {
  const rows = p.locator("#decision-rows tr");
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    if ((await rows.nth(i).innerText()).toLowerCase().includes("supersed")) { await rows.nth(i).click(); break; }
  }
  await p.waitForTimeout(800);
} catch {}
await p.screenshot({ path: out, fullPage: false });
await b.close();
console.log("SHOT=" + out);
