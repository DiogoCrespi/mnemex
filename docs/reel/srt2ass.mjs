// Convert an SRT to an ASS with real 1920x1080 script resolution so caption
// placement is exact (top-centre, clear of the cursor). Usage: node srt2ass.mjs in.srt out.ass
import fs from "fs";
const [, , inPath, outPath] = process.argv;
const srt = fs.readFileSync(inPath, "utf8").replace(/\r/g, "");

const toAss = (t) => {
  // "HH:MM:SS,mmm" -> "H:MM:SS.cc"
  const m = t.match(/(\d+):(\d+):(\d+),(\d+)/);
  const h = +m[1], mi = m[2], s = m[3], cc = String(Math.round(+m[4] / 10)).padStart(2, "0");
  return `${h}:${mi}:${s}.${cc}`;
};

const blocks = srt.trim().split(/\n\n+/);
const dialogue = [];
for (const b of blocks) {
  const lines = b.split("\n");
  const timeLine = lines.find((l) => l.includes("-->"));
  if (!timeLine) continue;
  const [a, bb] = timeLine.split("-->").map((x) => x.trim());
  const text = lines.slice(lines.indexOf(timeLine) + 1).join("\\N").trim();
  if (!text) continue;
  dialogue.push(`Dialogue: 0,${toAss(a)},${toAss(bb)},Top,,0,0,0,,{\\fad(160,160)}${text}`);
}

const ass = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Top,DejaVu Sans,38,&H00F8FAFA,&H00F8FAFA,&H0022272A,&H0022272A,1,0,0,0,100,100,0,0,3,10,0,8,80,80,40,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${dialogue.join("\n")}
`;
fs.writeFileSync(outPath, ass);
console.log("ASS_OK", outPath, "lines=" + dialogue.length);
