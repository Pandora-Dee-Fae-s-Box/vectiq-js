// Pictures of circuits and their results for phones, in the Quantum Web Lab look with a cyberpunk edge: the
// circuit with a chance-of-1 dial on every wire, a "Chances" chart and a neon Bloch sphere per qubit.
// The Python module draws this with PIL; here it is one SVG rasterised with sharp. Portrait, 1080 x 1440.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fmtAngle, layout, qubitsOf } from "./qtext.js";

export const W = 540, H = 720, PAD = 14;
const BG = "#0c0814", PANEL = "#1b1429", LINE = "#3a2d55";
const TEXT = "#f1ebff", MUTED = "#a99dc7", FAINT = "#786c96";
const ACC = "#b26bff", PINK = "#ff5cb8", CYAN = "#00f0ff", BLUE = "#6bb6ff", WIRE = "#5a4a80";
const GATE_COLORS = {
  h: "#e06aa8", x: "#6bb6ff", y: "#6bb6ff", z: "#6bb6ff", s: "#8fd3ff", sdg: "#8fd3ff", t: "#8fd3ff",
  tdg: "#8fd3ff", p: "#8fd3ff", rz: "#b26bff", rx: "#b26bff", ry: "#b26bff", sx: "#b26bff", sxdg: "#b26bff",
  id: "#8a7fa8", swap: "#d9acff", measure: "#6b5d8c",
};
const LABEL = { id: "I", h: "H", x: "X", y: "Y", z: "Z", s: "S", sdg: "S†", t: "T", tdg: "T†", sx: "√X", sxdg: "√X†", rx: "RX", ry: "RY", rz: "RZ", p: "P" };
const CTRL_BASE = { cx: "x", ccx: "x", cy: "y", cz: "z", ccz: "z", ch: "h", cp: "p" };
const FONT_FILES = ["IBMPlexSans-Regular.ttf", "IBMPlexSans-SemiBold.ttf", "IBMPlexMono-Regular.ttf", "IBMPlexMono-SemiBold.ttf"];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" })[c]);
const mono = (size, weight = 400) => ({ family: "IBM Plex Mono, monospace", size, weight });
const sans = (size, weight = 400) => ({ family: "IBM Plex Sans, sans-serif", size, weight });
const textWidth = (s, f) => String(s).length * f.size * (f.family.startsWith("IBM Plex Mono") ? 0.6 : 0.54);

function text(x, y, s, f, fill, anchor = "start") {
  return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="${f.family}" font-size="${f.size}" font-weight="${f.weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`;
}

/** Tell fontconfig where the downloaded IBM Plex files are, once, before sharp loads. */
export function prepareFonts(fontDir) {
  const config = join(fontDir, "fonts.conf");
  const cache = join(fontDir, "cache");
  mkdirSync(cache, { recursive: true });
  writeFileSync(config, `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig><dir>${esc(fontDir)}</dir><cachedir>${esc(cache)}</cachedir></fontconfig>\n`);
  if (!process.env.FONTCONFIG_FILE) process.env.FONTCONFIG_FILE = config;
  for (const name of FONT_FILES) if (!existsSync(join(fontDir, name))) return false;
  return true;
}

let sharpModule = null;
async function sharp() {
  if (!sharpModule) {
    try {
      sharpModule = (await import("sharp")).default;
    } catch {
      throw new Error("the picture renderer (sharp) isn't installed");
    }
  }
  return sharpModule;
}

// -- the circuit ---------------------------------------------------------------------------------------
function gateText(op) {
  const name = op[0];
  if (["rx", "ry", "rz", "p"].includes(name)) return [LABEL[name], fmtAngle(op[1]).replace("pi", "π")];
  if (name === "cp") return ["P", fmtAngle(op[1]).replace("pi", "π")];
  const base = CTRL_BASE[name] ?? name;
  return [LABEL[base] ?? base.toUpperCase(), ""];
}

/** Like qtext.layout, but a measurement's line runs down to c: gates can't sit below it in that step. */
function pictureLayout(qc) {
  const n = qc.num_qubits;
  let free = new Array(n).fill(0), gates = new Array(n).fill(0);
  const out = [];
  for (const op of qc.data) {
    const qs = qubitsOf(op);
    if (!qs.length) {
      free = new Array(n).fill(Math.max(0, ...free));
      gates = [...free];
      continue;
    }
    let col;
    if (op[0] === "measure") {
      const q = qs[0];
      col = Math.max(free[q], ...gates.slice(q + 1));
      free[q] = col + 1;
    } else {
      const lo = Math.min(...qs), hi = Math.max(...qs);
      col = Math.max(...free.slice(lo, hi + 1));
      for (let k = lo; k <= hi; k++) free[k] = gates[k] = col + 1;
    }
    out.push([col, op]);
  }
  return out;
}

function drawCircuit(qc, box, p1) {
  const [x0, y0, x1, y1] = box;
  const placed = pictureLayout(qc);
  const n = qc.num_qubits;
  const hasC = qc.data.some((op) => op[0] === "measure");
  const cols = Math.max(-1, ...placed.map(([c]) => c)) + 1;
  const left = x0 + 52, right = x1 - 46;
  let fGate = sans(16, 600), fAngle = mono(10);
  const widths = new Array(Math.max(cols, 1)).fill(44);
  for (const [c, op] of placed) {
    const [sym, ang] = gateText(op);
    widths[c] = Math.max(widths[c], Math.max(textWidth(sym, fGate), textWidth(ang, fAngle)) + 18);
  }
  const scale = Math.min(1, (right - left - 10) / Math.max(1, widths.reduce((a, b) => a + b, 0)));
  const scaled = widths.map((w) => w * scale);
  const row = (y1 - y0 - (hasC ? 24 : 0)) / Math.max(n, 1);
  let boxH = Math.min(40 * Math.max(scale, 0.7), row * 0.78);
  if (boxH < 30) { fGate = sans(Math.max(9, (16 * boxH) / 40), 600); fAngle = mono(Math.max(7, (10 * boxH) / 40)); }
  const ys = Array.from({ length: n }, (_, q) => y0 + row * q + row / 2);
  const cy = y1 - 18;
  const xs = [];
  let x = left + 6;
  for (const w of scaled) { xs.push(x + w / 2); x += w; }
  let svg = "";
  for (let q = 0; q < n; q++) {
    const y = ys[q];
    svg += text(x0 + 12, y + 4, `q[${q}]`, mono(row > 30 ? 13 : Math.max(8, row * 0.42)), MUTED);
    svg += `<line x1="${left}" y1="${y}" x2="${right}" y2="${y}" stroke="${WIRE}" stroke-width="1.6"/>`;
    const r = Math.min(14, row * 0.32), dx = right + 22;
    svg += `<circle cx="${dx}" cy="${y}" r="${r}" fill="none" stroke="${MUTED}" stroke-width="1.3"/>`;
    if (p1[q] > 0.004) {
      const a0 = -Math.PI / 2, a1 = a0 + 2 * Math.PI * p1[q];
      const large = p1[q] > 0.5 ? 1 : 0;
      svg += `<path d="M ${dx} ${y} L ${dx + (r - 1) * Math.cos(a0)} ${y + (r - 1) * Math.sin(a0)} A ${r - 1} ${r - 1} 0 ${large} 1 ${dx + (r - 1) * Math.cos(a1)} ${y + (r - 1) * Math.sin(a1)} Z" fill="${ACC}"/>`;
    }
  }
  if (hasC) {
    svg += text(x0 + 14, cy + 4, "c", mono(11), MUTED);
    svg += `<line x1="${left}" y1="${cy - 2}" x2="${right}" y2="${cy - 2}" stroke="${LINE}" stroke-width="1"/>`;
    svg += `<line x1="${left}" y1="${cy + 2}" x2="${right}" y2="${cy + 2}" stroke="${LINE}" stroke-width="1"/>`;
  }
  const tile = (xc, y, name, sym, ang) => {
    const color = GATE_COLORS[name] ?? BLUE;
    const w = Math.max(boxH, Math.max(textWidth(sym, fGate), textWidth(ang, fAngle)) + 14);
    const h = boxH;
    let out = `<rect x="${xc - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" rx="8" fill="${color}"/>`;
    if (ang) {
      out += text(xc, y - 1, sym, fGate, "#1a0a2a", "middle");
      out += text(xc, y + 11, ang, fAngle, "#1a0a2a", "middle");
    } else out += text(xc, y + fGate.size * 0.35, sym, fGate, "#1a0a2a", "middle");
    return out;
  };
  for (const [c, op] of placed) {
    const xc = xs[c], name = op[0], qs = qubitsOf(op);
    if (name === "measure") {
      const y = ys[op[1]];
      svg += `<line x1="${xc - 1.5}" y1="${y + boxH / 2}" x2="${xc - 1.5}" y2="${cy - 5}" stroke="${LINE}" stroke-width="1"/>`;
      svg += `<line x1="${xc + 1.5}" y1="${y + boxH / 2}" x2="${xc + 1.5}" y2="${cy - 5}" stroke="${LINE}" stroke-width="1"/>`;
      svg += `<path d="M ${xc - 5} ${cy - 7} L ${xc + 5} ${cy - 7} L ${xc} ${cy - 1} Z" fill="${MUTED}"/>`;
      svg += `<rect x="${xc - boxH / 2}" y="${y - boxH / 2}" width="${boxH}" height="${boxH}" rx="8" fill="#6b5d8c"/>`;
      svg += `<path d="M ${xc - 8} ${y + 6} A 9 9 0 0 1 ${xc + 6} ${y - 2}" fill="none" stroke="#fff" stroke-width="1.8"/>`;
      svg += `<line x1="${xc}" y1="${y + 6}" x2="${xc + 7}" y2="${y - 6}" stroke="#fff" stroke-width="1.8"/>`;
      continue;
    }
    if (name === "swap") {
      const a = ys[qs[0]], b = ys[qs[1]];
      svg += `<line x1="${xc}" y1="${a}" x2="${xc}" y2="${b}" stroke="${GATE_COLORS.swap}" stroke-width="2"/>`;
      for (const y of [a, b]) {
        svg += `<line x1="${xc - 7}" y1="${y - 7}" x2="${xc + 7}" y2="${y + 7}" stroke="${GATE_COLORS.swap}" stroke-width="3"/>`;
        svg += `<line x1="${xc - 7}" y1="${y + 7}" x2="${xc + 7}" y2="${y - 7}" stroke="${GATE_COLORS.swap}" stroke-width="3"/>`;
      }
      continue;
    }
    if (name in CTRL_BASE) {
      const base = CTRL_BASE[name];
      const ctrls = qs.slice(0, -1), target = qs[qs.length - 1];
      const lo = Math.min(...qs.map((q) => ys[q])), hi = Math.max(...qs.map((q) => ys[q]));
      svg += `<line x1="${xc}" y1="${lo}" x2="${xc}" y2="${hi}" stroke="${CYAN}" stroke-width="2"/>`;
      for (const q of [...ctrls, ...(base === "z" ? [target] : [])]) {
        svg += `<circle cx="${xc}" cy="${ys[q]}" r="6" fill="${CYAN}"/>`;
      }
      if (base === "x") {
        const y = ys[target], r = 14;
        svg += `<circle cx="${xc}" cy="${y}" r="${r}" fill="${PANEL}" stroke="${CYAN}" stroke-width="2.4"/>`;
        svg += `<line x1="${xc - 8}" y1="${y}" x2="${xc + 8}" y2="${y}" stroke="${CYAN}" stroke-width="2.4"/>`;
        svg += `<line x1="${xc}" y1="${y - 8}" x2="${xc}" y2="${y + 8}" stroke="${CYAN}" stroke-width="2.4"/>`;
      } else if (base !== "z") {
        const [sym, ang] = gateText(op);
        svg += tile(xc, ys[target], base, sym, ang);
      }
      continue;
    }
    const [sym, ang] = gateText(op);
    svg += tile(xc, ys[qs[0]], name, sym, ang);
  }
  return svg;
}

// -- chances -------------------------------------------------------------------------------------------
function drawChart(box, dist, most = 16) {
  const [x0, y0, x1, y1] = box;
  const total = [...dist.values()].reduce((a, b) => a + b, 0) || 1;
  let items = [...dist.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  let more = 0;
  if (items.length > most) {
    items = [...dist.entries()].sort((a, b) => b[1] - a[1]).slice(0, most).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    more = dist.size - most;
  }
  const innerL = x0 + 16, innerR = x1 - 16;
  const count = Math.max(1, items.length);
  const slot = (innerR - innerL) / count;
  const barW = Math.min(42, slot * 0.62);
  const top = y0 + 56, base = y1 - (more ? 46 : 32);
  const nbits = items.length ? items[0][0].length : 1;
  const fLab = mono(Math.min(14, Math.max(7, (slot / Math.max(nbits, 1)) * 1.55)));
  const fPct = mono(Math.min(14, Math.max(7, slot * 0.3)), 600);
  const peak = Math.max(1e-9, ...items.map(([, v]) => v / total));
  let svg = "";
  items.forEach(([k, v], i) => {
    const p = v / total;
    const xc = innerL + slot * (i + 0.5);
    const h = Math.max(2, ((base - top - 18) * p) / peak);
    if (p > 0.001) svg += `<rect x="${xc - barW / 2}" y="${base - h}" width="${barW}" height="${h}" rx="5" fill="url(#bar)"/>`;
    svg += text(xc, base - h - 6, p >= 0.0995 || p === 0 ? `${Math.round(p * 100)}%` : `${(p * 100).toFixed(1)}%`, fPct, TEXT, "middle");
    svg += text(xc, base + 14, k, fLab, MUTED, "middle");
  });
  svg += `<line x1="${innerL}" y1="${base}" x2="${innerR}" y2="${base}" stroke="${LINE}" stroke-width="1"/>`;
  if (more) svg += text(innerL, y1 - 24, `+ ${more} more outcomes (the ${most} most likely are shown)`, sans(10.5), FAINT);
  return svg;
}

// -- Bloch spheres -------------------------------------------------------------------------------------
export function blochVectors(state, n) {
  const out = [];
  for (let q = 0; q < n; q++) {
    const bit = 1 << q;
    let p0 = 0, p1 = 0, rho = [0, 0];
    for (let i = 0; i < state.length; i++) {
      const a = state[i];
      if (i & bit) p1 += a[0] * a[0] + a[1] * a[1];
      else {
        p0 += a[0] * a[0] + a[1] * a[1];
        const conj = [state[i | bit][0], -state[i | bit][1]];
        rho = [rho[0] + a[0] * conj[0] - a[1] * conj[1], rho[1] + a[0] * conj[1] + a[1] * conj[0]];
      }
    }
    out.push([2 * rho[0], -2 * rho[1], p0 - p1]);
  }
  return out;
}

const AZ = (35 * Math.PI) / 180, EL = (18 * Math.PI) / 180;
function project([x, y, z], cx, cy, r) {
  const sx = y * Math.cos(AZ) - x * Math.sin(AZ);
  const depth = x * Math.cos(AZ) + y * Math.sin(AZ);
  const sy = -z * Math.cos(EL) + depth * Math.sin(EL);
  return [cx + r * sx, cy + r * sy, depth];
}

function drawBloch([cx, cy], r, v, label) {
  const length = Math.hypot(...v);
  const base = project([0, 0, 0], cx, cy, r);
  const arc = (fn, front, back, width) => {
    const pts = [];
    for (let i = 0; i <= 120; i++) pts.push(project(fn((i * Math.PI) / 60), cx, cy, r));
    let out = "";
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      out += `<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}" stroke="${(a[2] + b[2]) / 2 >= 0 ? front : back}" stroke-width="${width}"/>`;
    }
    return out;
  };
  let svg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#ball)" stroke="${ACC}" stroke-opacity="0.55" stroke-width="1.2"/>`;
  svg += arc((t) => [Math.cos(t), Math.sin(t), 0], "#00c8dc", "#284650", 1.4);
  svg += arc((t) => [0, Math.sin(t), Math.cos(t)], "#785ab4", "#3c2d5f", 0.9);
  for (const [vec, name] of [[[1, 0, 0], "x"], [[0, 1, 0], "y"], [[0, 0, 1], "|0⟩"], [[0, 0, -1], "|1⟩"]]) {
    const a = project([0, 0, 0], cx, cy, r), b = project(vec, cx, cy, r);
    svg += `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#5a4a80" stroke-width="0.8"/>`;
    const [lx, ly] = project(vec.map((c) => c * 1.2), cx, cy, r);
    svg += text(lx, ly + 3, name.replace("⟩", ">"), mono(10), name.includes("|") ? MUTED : FAINT, "middle");
  }
  if (length > 0.02) {
    const tip = project(v, cx, cy, r);
    svg += `<line x1="${base[0]}" y1="${base[1]}" x2="${tip[0]}" y2="${tip[1]}" stroke="${PINK}" stroke-width="3"/>`;
    svg += `<circle cx="${tip[0]}" cy="${tip[1]}" r="5.5" fill="#ffebf8" stroke="${PINK}" stroke-width="1.6"/>`;
  }
  svg += `<circle cx="${base[0]}" cy="${base[1]}" r="2.5" fill="${MUTED}"/>`;
  const theta = length > 1e-6 ? (Math.acos(Math.max(-1, Math.min(1, v[2] / length))) * 180) / Math.PI : 0;
  const phi = Math.hypot(v[0], v[1]) > 1e-6 ? ((Math.atan2(v[1], v[0]) * 180) / Math.PI + 360) % 360 : 0;
  svg += text(cx, cy + r * 1.25 + 16, label, sans(15, 600), TEXT, "middle");
  const stats = length > 0.98 ? `θ ${theta.toFixed(0)}°  φ ${phi.toFixed(0)}°` : length < 0.02 ? "entangled" : `partly · ${length.toFixed(2)}`;
  svg += text(cx, cy + r * 1.25 + 34, stats, sans(11.5), FAINT, "middle");
  return svg;
}

// -- the card ------------------------------------------------------------------------------------------
function panel(x0, y0, x1, y1, title, note) {
  let svg = `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" rx="14" fill="${PANEL}" stroke="${LINE}" stroke-width="1"/>`;
  svg += `<path d="M ${x0 + 4} ${y0 + 4 + 14} L ${x0 + 4} ${y0 + 4} L ${x0 + 4 + 14} ${y0 + 4}" fill="none" stroke="${CYAN}" stroke-width="2"/>`;
  svg += `<path d="M ${x1 - 4} ${y1 - 4 - 14} L ${x1 - 4} ${y1 - 4} L ${x1 - 4 - 14} ${y1 - 4}" fill="none" stroke="${PINK}" stroke-width="2"/>`;
  if (title) {
    svg += text(x0 + 16, y0 + 24, title, sans(17, 600), TEXT);
    if (note) svg += text(x0 + 16 + textWidth(title, sans(17, 600)) + 10, y0 + 24, note, mono(12), FAINT);
  }
  return svg;
}

function pOne(state, n) {
  return Array.from({ length: n }, (_, q) => state.reduce((sum, a, i) => sum + ((i >> q) & 1 ? a[0] * a[0] + a[1] * a[1] : 0), 0));
}

/** The 1080 x 1440 PNG for a circuit. `fontDir` holds the IBM Plex files (see prepareFonts). */
export async function card({ qc, dist, state, title, chartTitle, maxSpheres = 4, footer = "", fontDir = null }) {
  const n = qc.num_qubits;
  const gates = qc.data.filter((op) => op[0] !== "barrier" && op[0] !== "measure").length;
  const depth = Math.max(-1, ...layout(qc).map(([c]) => c)) + 1;
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W * 2}" height="${H * 2}" viewBox="0 0 ${W} ${H}">`;
  svg += `<defs><linearGradient id="bar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PINK}"/><stop offset="1" stop-color="${ACC}"/></linearGradient>`;
  svg += `<radialGradient id="ball" cx="0.35" cy="0.3" r="0.85"><stop offset="0" stop-color="#4a2f73"/><stop offset="0.65" stop-color="#231536"/><stop offset="1" stop-color="#b26bff"/></radialGradient>`;
  svg += `<filter id="glow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="4"/></filter></defs>`;
  svg += `<rect width="${W}" height="${H}" fill="${BG}"/>`;
  for (let y = 0; y < H; y += 4) svg += `<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="#120c1e" stroke-width="0.5"/>`;
  let tSize = 26;
  while (textWidth(title, sans(tSize, 600)) > W - 2 * PAD && tSize > 14) tSize -= 2;
  svg += text(PAD + 2, 30, title, sans(tSize, 600), TEXT);
  svg += text(PAD + 2, 54, `${n} QUBIT${n === 1 ? "" : "S"} // ${gates} GATE${gates === 1 ? "" : "S"} // DEPTH ${depth}`, mono(12), CYAN);
  svg += `<line x1="${PAD}" y1="68" x2="${W - PAD}" y2="68" stroke="${PINK}" stroke-width="1.5" opacity="0.9"/>`;
  svg += `<line x1="${W * 0.55}" y1="68" x2="${W - PAD}" y2="68" stroke="${CYAN}" stroke-width="1.5"/>`;

  svg += panel(PAD, 78, W - PAD, 290, "Circuit", "dial = chance of 1");
  svg += drawCircuit(qc, [PAD, 120, W - PAD, 280], pOne(state, n));
  svg += panel(PAD, 300, W - PAD, 494, "Chances", chartTitle);
  svg += drawChart([PAD, 300, W - PAD, 494], dist, n > 3 ? 8 : 16);

  const vecs = blochVectors(state, n).slice(0, Math.max(1, maxSpheres));
  svg += panel(PAD, 504, W - PAD, 706, "Bloch spheres", `before measurement${n > vecs.length ? ` · ${vecs.length} of ${n}` : ""}`);
  if (vecs.length) {
    const cell = (W - 2 * PAD - 16) / vecs.length;
    const r = Math.min(48, cell / 2 - 14, (706 - 504 - 44 - 52) / 2.5);
    const cy = 504 + 44 + r * 1.25;
    vecs.forEach((v, i) => (svg += drawBloch([PAD + 8 + cell * (i + 0.5), cy], r, v, `q[${i}]`)));
  }
  if (footer) svg += text(PAD + 2, H - 6, footer, mono(9.5), FAINT);
  svg += "</svg>";
  const s = await sharp();
  return s(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
}

export { FONT_FILES };
