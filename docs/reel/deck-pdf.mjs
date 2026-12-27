// Renders deck.html -> docs/mnemex-pitch.pdf (16:9, 1280x720 per slide) via headless Chromium.
import { chromium } from "playwright";
import { fileURLToPath } from "url";
import path from "path";

const dir = path.dirname(fileURLToPath(import.meta.url));
const deck = "file://" + path.join(dir, "deck.html");
const out = path.join(dir, "..", "mnemex-pitch.pdf");

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(deck, { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(600);
await page.pdf({
  path: out,
  width: "1280px",
  height: "720px",
  printBackground: true,
  margin: { top: 0, right: 0, bottom: 0, left: 0 },
});
await browser.close();
console.log("PDF_OK=" + out);
