// Builds subtitles.srt for the concatenated video: title(3s) + dashboard + terminal + outro(3s).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const dir = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(dir, "out");

const DASH = JSON.parse(fs.readFileSync(path.join(out, "cues.json"), "utf8"));
const TITLE = 3.0;
const DASH_DUR = DASH.total;            // ~43.3
const TERM_DUR = +process.argv[2] || 24.07;
const dashStart = TITLE;
const termStart = TITLE + DASH_DUR;

const cues = [];
// dashboard cues (offset by title)
DASH.cues.forEach(c => cues.push({ t: dashStart + c.start, text: c.text }));
// terminal cues (manual, relative to termStart)
cues.push({ t: termStart + 1.0, text: "The real MCP engine — a decision recorded into Meko, live over MCP (remote)." });
cues.push({ t: termStart + 6.2, text: "A cold agent recalls it from the shared datapack — no re-derivation." });

cues.sort((a, b) => a.t - b.t);
const END = termStart + TERM_DUR; // captions stop before the outro card
const fmt = s => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60),
        ms = Math.round((s - Math.floor(s)) * 1000);
  return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:${String(sec).padStart(2,"0")},${String(ms).padStart(3,"0")}`;
};
let srt = "";
cues.forEach((c, i) => {
  const start = c.t;
  const end = Math.min(i + 1 < cues.length ? cues[i + 1].t - 0.05 : END, END);
  if (end <= start) return;
  srt += `${i + 1}\n${fmt(start)} --> ${fmt(end)}\n${c.text}\n\n`;
});
fs.writeFileSync(path.join(out, "subtitles.srt"), srt);
console.log("SRT_OK cues=" + cues.length + " termStart=" + termStart.toFixed(1) + " end=" + END.toFixed(1));
