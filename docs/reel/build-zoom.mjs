// Scene-based camera for the dashboard screencast: the frame stays STATIC and
// does NOT follow the cursor. It holds full-frame while the mouse first moves,
// then does one quick (~0.5s) eased zoom into the working area that covers all
// the clicks, holds it, and zooms back out at the end.
// Reads out/cues.json {scenes:[{t,z,x,y}]} + newest out/page@*.webm -> out/dash.mp4
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(dir, "out");
const { scenes } = JSON.parse(fs.readFileSync(path.join(outDir, "cues.json"), "utf8"));
if (!scenes || scenes.length < 2) { console.error("no scenes"); process.exit(1); }

const D = 0.5;            // quick transition duration (seconds)
const T = "(on/30)";      // time in seconds (input normalised to 30fps first)

// step-hold with a quick eased transition at each scene start
function stepHold(key) {
  let expr = `${scenes[0][key]}`;
  for (let i = 1; i < scenes.length; i++) {
    const prev = scenes[i - 1][key], cur = scenes[i][key], t = scenes[i].t;
    const p = `clip((${T}-${t})/${D},0,1)`;
    const s = `(${p})*(${p})*(3-2*(${p}))`;
    const val = `(${prev}+(${(cur - prev).toFixed(3)})*${s})`;
    expr = `if(gte(${T},${t}),${val},${expr})`;
  }
  return expr;
}

const Z = stepHold("z");
const CX = stepHold("x");
const CY = stepHold("y");
const X = `clip((${CX})-(iw/zoom)/2,0,iw-iw/zoom)`;
const Y = `clip((${CY})-(ih/zoom)/2,0,ih-ih/zoom)`;

const vf =
  `fps=30,zoompan=z='${Z}':x='${X}':y='${Y}':d=1:s=1920x1080:fps=30,setsar=1`;

const webm = fs.readdirSync(outDir).filter((f) => f.startsWith("page@") && f.endsWith(".webm"))
  .map((f) => ({ f, m: fs.statSync(path.join(outDir, f)).mtimeMs }))
  .sort((a, b) => b.m - a.m)[0].f;

console.log("source:", webm, "| scenes:", JSON.stringify(scenes));
execFileSync("ffmpeg", [
  "-y", "-i", path.join(outDir, webm),
  "-vf", vf,
  "-c:v", "libx264", "-crf", "20", "-preset", "medium", "-pix_fmt", "yuv420p", "-an",
  path.join(outDir, "dash.mp4"),
], { stdio: ["ignore", "ignore", "inherit"] });
console.log("ZOOM_OK -> out/dash.mp4");
