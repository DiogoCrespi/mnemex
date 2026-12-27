// Renders reel.html to a WebM via Playwright's video recorder (deterministic, headless).
// Run from the mnemex repo so `playwright` resolves. Usage: node docs/reel/render.mjs
import { chromium } from "playwright";
import { fileURLToPath } from "url";
import path from "path";
import fs from "fs";

const dir = path.dirname(fileURLToPath(import.meta.url));
const reel = "file://" + path.join(dir, "reel.html");
const outDir = path.join(dir, "out");
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  args: ["--autoplay-policy=no-user-gesture-required", "--hide-scrollbars", "--force-color-profile=srgb"],
});
const ctx = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  deviceScaleFactor: 1,
  recordVideo: { dir: outDir, size: { width: 1920, height: 1080 } },
});
const page = await ctx.newPage();
await page.goto(reel, { waitUntil: "load" });
const total = await page.evaluate(() => window.__total || 185000);
console.log("reel total ms:", total, "— recording in real time…");
await page.waitForTimeout(total + 1400);
const video = page.video();
await ctx.close(); // flushes the webm to disk
const webm = await video.path();
await browser.close();
console.log("VIDEO_WEBM=" + webm);
