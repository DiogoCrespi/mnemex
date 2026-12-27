// PT-BR subtitles for the concatenated video: title(3s) + dashboard + terminal + outro(3s).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const dir = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(dir, "out");

const DASH = JSON.parse(fs.readFileSync(path.join(out, "cues.json"), "utf8"));
const TITLE = 3.0;
const DASH_DUR = DASH.total;
const TERM_DUR = +process.argv[2] || 24.07;
const dashStart = TITLE;
const termStart = TITLE + DASH_DUR;

// PT-BR translation of the dashboard cues, in order
const PT = [
  "Mnemex — o datapack Meko compartilhado, ao vivo num só painel.",
  "Duas decisões, registradas por dois agentes diferentes.",
  "Clique numa decisão — why() reconstrói todo o raciocínio.",
  "A opção rejeitada, riscada — com a evidência Meko que pesou.",
  "Uma aresta tipada mostra a decisão que a substituiu.",
  "A decisão seguinte, construída sobre a primeira — recuperada, não re-derivada.",
  "Recall cross-domain — uma busca Meko sobre todo o datapack.",
  "A memória de telas do agente de navegador — reconhecida sem screenshots.",
  "Impacto medido: ~94% menos tokens de recall, 97,2% menos tokens de visão.",
  "Um datapack governado. Dois agentes. Uma memória auditável do porquê.",
];

const cues = [];
DASH.cues.forEach((c, i) => cues.push({ t: dashStart + c.start, text: PT[i] || c.text }));
cues.push({ t: termStart + 1.0, text: "O engine MCP real — uma decisão registrada no Meko, ao vivo via MCP (remoto)." });
cues.push({ t: termStart + 6.2, text: "Um agente frio recupera da memória compartilhada — sem re-derivar." });

cues.sort((a, b) => a.t - b.t);
const END = termStart + TERM_DUR;
const fmt = s => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60),
        ms = Math.round((s - Math.floor(s)) * 1000);
  return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:${String(sec).padStart(2,"0")},${String(ms).padStart(3,"0")}`;
};
let srt = "";
cues.forEach((c, i) => {
  const start = c.t, end = Math.min(i + 1 < cues.length ? cues[i + 1].t - 0.05 : END, END);
  if (end <= start) return;
  srt += `${i + 1}\n${fmt(start)} --> ${fmt(end)}\n${c.text}\n\n`;
});
fs.writeFileSync(path.join(out, "subtitles-pt.srt"), srt);
console.log("SRT_PT_OK cues=" + cues.length);
