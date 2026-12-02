// Q text (the Q.js-style notation from quantum-web-lab) to and from MicroQiskit circuits, plus the console
// language, ported from the module's qtext.py.
//
//   H-X#0-RZ(pi/2)-M          rows are qubits, steps separated by - or spaces,
//   I-X#1-I-------M           X#0 X#1 is a CNOT (the last # is the target)
import { QuantumCircuit, ROT, num as parseAngle, angleText } from "./microqiskit.js";

export const SYMS = { I: "id", H: "h", X: "x", Y: "y", Z: "z", S: "s", SD: "sdg", T: "t", TD: "tdg", SX: "sx", SXD: "sxdg", RX: "rx", RY: "ry", RZ: "rz", P: "p", M: "measure", SWAP: "swap" };
const CTRL = { X: ["cx", "ccx"], Z: ["cz", "ccz"], Y: ["cy"], H: ["ch"], P: ["cp"] };
const TOKEN = /^([A-Za-z]+)(?:\(([^)]*)\))?(?:#(\d+))?$/;

export const INFO = {
  id: "Does nothing.", h: "Hadamard: makes a fair blend of 0 and 1.", x: "X: flips 0 and 1 (a NOT).",
  y: "Y: a flip with a twist of phase.", z: "Z: flips the sign of the 1 part (phase).",
  s: "S: a quarter turn of phase (90 degrees).", sdg: "S dagger: undoes S.",
  t: "T: an eighth turn of phase (45 degrees).", tdg: "T dagger: undoes T.",
  sx: "Square root of X: half a flip.", sxdg: "Undoes SX.", rx: "Rotate around X by an angle.",
  ry: "Rotate around Y by an angle.", rz: "Rotate around Z by an angle (turns phase).",
  p: "Phase gate: turns the phase of 1 by an angle.", cx: "CNOT: flips the target when the control is 1.",
  cy: "Controlled Y.", cz: "Controlled Z: flips the sign when both are 1.", ch: "Controlled H.",
  cp: "Controlled phase.", ccx: "Toffoli: flips the target when both controls are 1.",
  ccz: "Controlled-controlled Z.", swap: "Swaps two qubits.",
  measure: "Measure: read the qubit as a plain 0 or 1.",
};

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

export function fmtAngle(a) {
  if (Math.abs(a) < 1e-12) return "0";
  const sign = a < 0 ? "-" : "";
  const x = Math.abs(a) / Math.PI;
  for (let m = 1; m <= 12; m++) {
    const k = Math.round(x * m);
    if (k > 0 && k <= 4 * m && Math.abs(x * m - k) < 1e-9) {
      const g = gcd(k, m);
      const kk = k / g, mm = m / g;
      return sign + (kk === 1 ? "pi" : `${kk}*pi`) + (mm === 1 ? "" : `/${mm}`);
    }
  }
  return sign + String(Math.round(Math.abs(a) * 1e6) / 1e6);
}

export function splitRow(row) {
  const out = [];
  let cur = "", depth = 0;
  for (const ch of String(row)) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth === 0 && (ch === "-" || /\s/.test(ch))) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

export function fromText(text) {
  let rows = String(text).split(/\r?\n/).map((r) => splitRow(r.replace(/\/\/.*$/, "").trim())).filter((r) => r.length);
  if (!rows.length) rows = [["I"]];
  const width = Math.max(...rows.map((r) => r.length));
  const hasM = rows.some((r) => r.some((t) => t.toUpperCase() === "M"));
  const qc = new QuantumCircuit(rows.length, hasM ? rows.length : 0);
  for (let col = 0; col < width; col++) {
    const groups = new Map();
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (col >= row.length) continue;
      const tok = row[col];
      const m = TOKEN.exec(tok);
      if (!m) throw new RangeError(`I do not understand "${tok}" (row ${r + 1}, step ${col + 1})`);
      const sym = m[1].toUpperCase();
      const g = SYMS[sym];
      if (!g) throw new RangeError(`I do not know the gate "${m[1]}" (row ${r + 1}, step ${col + 1})`);
      const args = m[2] !== undefined ? m[2].split(",").map(parseAngle) : [];
      if (m[3] !== undefined) {
        const key = `${sym}(${m[2] ?? ""})`;
        if (!groups.has(key)) groups.set(key, { sym, p: args, items: [] });
        groups.get(key).items.push([Number.parseInt(m[3], 10), r]);
        continue;
      }
      if (g === "id") continue;
      if (g === "measure") qc.measure(r, r);
      else if (ROT.includes(g)) {
        if (args.length !== 1) throw new RangeError(`${m[1]} needs an angle, like ${m[1]}(pi/2) (row ${r + 1})`);
        qc[g](args[0], r);
      } else {
        if (args.length) throw new RangeError(`${m[1]} takes no angle (row ${r + 1})`);
        qc[g](r);
      }
    }
    for (const gr of groups.values()) {
      const qs = gr.items.sort((a, b) => a[0] - b[0]).map(([, r]) => r);
      if (gr.sym === "SWAP") {
        if (qs.length !== 2) throw new RangeError(`SWAP#0 and SWAP#1 must be used together (step ${col + 1})`);
        qc.swap(...qs);
        continue;
      }
      const names = CTRL[gr.sym];
      if (!names) throw new RangeError(`${gr.sym} cannot be linked with #`);
      if (qs.length < 2 || qs.length - 2 >= names.length) throw new RangeError(`${gr.sym}#0 needs a partner like ${gr.sym}#1 in the same step (step ${col + 1})`);
      const name = names[qs.length - 2];
      if (name === "cp") qc.cp(gr.p.length ? gr.p[0] : 0, ...qs);
      else qc[name](...qs);
    }
    qc.barrier();
  }
  qc.data = qc.data.filter((op) => op[0] !== "barrier");
  return qc;
}

export function qubitsOf(op) {
  const name = op[0];
  if (name === "barrier") return [];
  if (name === "measure") return [op[1]];
  if (ROT.includes(name)) return [op[2]];
  if (name === "cp") return [op[2], op[3]];
  return op.slice(1);
}

/** [step, op] for every gate, as early as it fits; a barrier starts a new step. */
export function layout(qc) {
  let free = new Array(qc.num_qubits).fill(0);
  const out = [];
  for (const op of qc.data) {
    const qs = qubitsOf(op);
    if (!qs.length) {
      const top = free.length ? Math.max(...free) : 0;
      free = new Array(qc.num_qubits).fill(top);
      continue;
    }
    const lo = Math.min(...qs), hi = Math.max(...qs);
    const col = Math.max(...free.slice(lo, hi + 1));
    for (let q = lo; q <= hi; q++) free[q] = col + 1;
    out.push([col, op]);
  }
  return out;
}

export function toText(qc) {
  const placed = layout(qc);
  const width = Math.max(...placed.map(([c]) => c), -1) + 1;
  const grid = Array.from({ length: qc.num_qubits }, () => new Array(Math.max(1, width)).fill("I"));
  const back = Object.fromEntries(Object.entries(SYMS).map(([k, v]) => [v, k]));
  for (const [col, op] of placed) {
    const name = op[0];
    const qs = qubitsOf(op);
    if (name === "measure") grid[op[1]][col] = "M";
    else if (ROT.includes(name)) grid[op[2]][col] = `${name.toUpperCase()}(${fmtAngle(op[1])})`;
    else if (name === "swap") qs.forEach((q, i) => (grid[q][col] = `SWAP#${i}`));
    else if (["cx", "cy", "cz", "ch", "cp", "ccx", "ccz"].includes(name)) {
      const base = { cx: "X", ccx: "X", cy: "Y", cz: "Z", ccz: "Z", ch: "H", cp: "P" }[name];
      const par = name === "cp" ? `(${fmtAngle(op[1])})` : "";
      qs.forEach((q, i) => (grid[q][col] = `${base}${par}#${i}`));
    } else grid[qs[0]][col] = back[name] ?? name.toUpperCase();
  }
  return grid.map((r) => r.join("-")).join("\n");
}

/** MicroQiskit code that builds the same circuit. */
export function toPython(qc) {
  const body = [];
  let usesPi = false;
  for (const op of qc.data) {
    const name = op[0];
    if (name === "barrier") { body.push("qc.barrier()"); continue; }
    if (name === "measure") { body.push(`qc.measure(${op[1]}, ${op[2]})`); continue; }
    if (name === "id") continue;
    if (ROT.includes(name) || name === "cp") {
      const a = fmtAngle(op[1]);
      usesPi ||= a.includes("pi");
      body.push(`qc.${name}(${a}, ${op.slice(2).join(", ")})`);
    } else body.push(`qc.${name}(${op.slice(1).join(", ")})`);
  }
  const head = ["from microqiskit import QuantumCircuit, simulate"];
  if (usesPi) head.push("from math import pi");
  const size = `${qc.num_qubits}${qc.num_clbits ? `, ${qc.num_clbits}` : ""}`;
  return [...head, "", `qc = QuantumCircuit(${size})`, ...body, "", "print(simulate(qc, 1000, 'counts'))"].join("\n");
}

// -- the console: one command per line, like the lab's Q Console ---------------------------------
const GATE_WORDS = new Set(["i", "id", "h", "x", "y", "z", "s", "sdg", "t", "tdg", "sx", "sxdg", "rx", "ry", "rz", "p", "cx", "cnot", "cy", "cz", "ch", "cp", "ccx", "toffoli", "ccz", "swap", "measure", "m"]);

export function looksLikeConsole(text) {
  const lines = String(text).split(/[;\n]/).map((ln) => ln.trim()).filter((ln) => ln && !ln.startsWith("//"));
  return !!lines.length && lines.every((ln) => GATE_WORDS.has(ln.split(/\s+/)[0].toLowerCase()) || ["qubits", "barrier"].includes(ln.split(/\s+/)[0].toLowerCase()));
}

/** Apply console lines like `h 0`, `cx 0 1`, `rz pi/2 0`, `measure` to a saved circuit. */
export function applyConsole(qcOps, n, text) {
  const ops = qcOps.map((o) => [...o]);
  for (const raw of String(text).split(/[;\n]/)) {
    const line = raw.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    const parts = line.replace(/,/g, " ").split(/\s+/);
    const word = { cnot: "cx", toffoli: "ccx", i: "id", m: "measure" }[parts[0].toLowerCase()] ?? parts[0].toLowerCase();
    const args = parts.slice(1);
    if (word === "qubits") {
      if (!args.length || !/^\d+$/.test(args[0])) throw new RangeError("Use `qubits 3`.");
      n = Number.parseInt(args[0], 10);
      continue;
    }
    if (word === "barrier") { ops.push(["barrier"]); continue; }
    if (!(word in INFO)) throw new RangeError(`I don't know "${line}". Try \`h 0\`, \`cx 0 1\`, \`rz pi/2 0\` or \`measure\`.`);
    if (word === "measure" && !args.length) { ops.push(["measure_all"]); continue; }
    let angle = null, qs;
    if (ROT.includes(word) || word === "cp") {
      if (!args.length) throw new RangeError(`\`${word}\` needs an angle first, like \`${word} pi/2 0\`.`);
      angle = parseAngle(args[0]);
      qs = args.slice(1);
    } else qs = args;
    if (!qs.length || !qs.every((q) => /^\d+$/.test(q))) throw new RangeError(`\`${line}\`: say which qubit(s), like \`${word} 0\`.`);
    const need = { cx: 2, cy: 2, cz: 2, ch: 2, cp: 2, swap: 2, ccx: 3, ccz: 3 }[word] ?? 1;
    if (qs.length !== need) throw new RangeError(`\`${word}\` needs ${need} qubit${need > 1 ? "s" : ""}.`);
    const ints = qs.map(Number);
    n = Math.max(n, Math.max(...ints) + 1);
    ops.push([word, angle, ...ints]);
  }
  return [ops, n];
}

export function build(ops, n) {
  const hasM = ops.some((o) => o[0] === "measure" || o[0] === "measure_all");
  const qc = new QuantumCircuit(n, hasM ? n : 0);
  for (const o of ops) {
    const name = o[0];
    if (name === "barrier") qc.barrier();
    else if (name === "measure_all") { for (let q = 0; q < n; q++) qc.measure(q, q); }
    else if (name === "measure") qc.measure(o[2], o[2]);
    else if (ROT.includes(name) || name === "cp") qc[name](o[1], ...o.slice(2));
    else qc[name](...o.slice(2));
  }
  return qc;
}

export { angleText };
