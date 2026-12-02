// MicroQiskit from lucky-edgelord/quantum-web-lab, ported from the module's microqiskit.py (MIT).
// A tiny Qiskit-style toolkit: circuits, a statevector simulator and the micro QASM subset the lab reads.
// Like Qiskit, qubit 0 is the RIGHT-most digit of a result such as "01" (little endian).
// Supported gates: id h x y z s sdg t tdg sx sxdg | rx ry rz p (angle first) | cx cy cz ch swap |
// cp (angle first) | ccx ccz | measure barrier.

export const ONE = ["id", "h", "x", "y", "z", "s", "sdg", "t", "tdg", "sx", "sxdg"];
export const ROT = ["rx", "ry", "rz", "p"];
const CTRL = { cx: ["x", 1], cy: ["y", 1], cz: ["z", 1], ch: ["h", 1], cp: ["p", 1], ccx: ["x", 2], ccz: ["z", 2] };
const NQ = { swap: 2, cx: 2, cy: 2, cz: 2, ch: 2, cp: 2, ccx: 3, ccz: 3 };
const SYM = { id: "I", h: "H", x: "X", y: "Y", z: "Z", s: "S", sdg: "SD", t: "T", tdg: "TD", sx: "SX", sxdg: "SXD", rx: "RX", ry: "RY", rz: "RZ", p: "P" };
const ALIAS = { id: "id", u1: "p", cu1: "cp", cnot: "cx", ccnot: "ccx", toffoli: "ccx", sdag: "sdg", tdag: "tdg" };

/** The most recent QuantumCircuit that was created (the lab reads it after your code runs). */
export let last = null;

// -- complex numbers as [re, im] -------------------------------------------------------------------
export const C = (re = 0, im = 0) => [re, im];
const cmul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cadd = (a, b) => [a[0] + b[0], a[1] + b[1]];
const cconj = (a) => [a[0], -a[1]];
const cabs2 = (a) => a[0] * a[0] + a[1] * a[1];
export const complex = { add: cadd, mul: cmul, conj: cconj, abs2: cabs2 };

/** pi/2 style text for an angle, like the lab's code panel. */
export function angleText(a) {
  if (Math.abs(a) < 1e-12) return "0";
  const sign = a < 0 ? "-" : "";
  const x = Math.abs(a) / Math.PI;
  for (let m = 1; m <= 12; m++) {
    const k = Math.round(x * m);
    if (k > 0 && k <= 4 * m && Math.abs(x * m - k) < 1e-9) {
      let g = k, h = m;
      while (h) [g, h] = [h, g % h];
      const kk = k / g, mm = m / g;
      return sign + (kk === 1 ? "pi" : `${kk}*pi`) + (mm === 1 ? "" : `/${mm}`);
    }
  }
  return sign + String(Math.round(Math.abs(a) * 1e6) / 1e6);
}

function matrix(name, t = 0) {
  const r = 0.7071067811865476;
  switch (name) {
    case "id": return [C(1), C(0), C(0), C(1)];
    case "h": return [C(r), C(r), C(r), C(-r)];
    case "x": return [C(0), C(1), C(1), C(0)];
    case "y": return [C(0), C(0, -1), C(0, 1), C(0)];
    case "z": return [C(1), C(0), C(0), C(-1)];
    case "s": return [C(1), C(0), C(0), C(0, 1)];
    case "sdg": return [C(1), C(0), C(0), C(0, -1)];
    case "t": return [C(1), C(0), C(0), C(r, r)];
    case "tdg": return [C(1), C(0), C(0), C(r, -r)];
    case "sx": return [C(0.5, 0.5), C(0.5, -0.5), C(0.5, -0.5), C(0.5, 0.5)];
    case "sxdg": return [C(0.5, -0.5), C(0.5, 0.5), C(0.5, 0.5), C(0.5, -0.5)];
    default: break;
  }
  const c = Math.cos(t / 2), s = Math.sin(t / 2);
  switch (name) {
    case "rx": return [C(c), C(0, -s), C(0, -s), C(c)];
    case "ry": return [C(c), C(-s), C(s), C(c)];
    case "rz": return [C(c, -s), C(0), C(0), C(c, s)];
    case "p": return [C(1), C(0), C(0), C(Math.cos(t), Math.sin(t))];
    default: throw new RangeError(`no gate called ${name}`);
  }
}

/** A circuit: ops are arrays like ["h",0], ["rx",theta,0], ["cx",c,t], ["measure",q,c], ["barrier"]. */
export class QuantumCircuit {
  constructor(numQubits, numClbits = 0) {
    if (!Number.isInteger(numQubits) || numQubits < 1) throw new RangeError("a circuit needs at least 1 qubit");
    this.num_qubits = numQubits;
    this.num_clbits = numClbits;
    this.data = [];
    last = this;
  }
  _check(...qs) {
    for (const q of qs) {
      if (!Number.isInteger(q) || q < 0 || q >= this.num_qubits) throw new RangeError(`qubit ${q} does not exist, this circuit has ${this.num_qubits}`);
    }
    if (new Set(qs).size !== qs.length) throw new RangeError("a gate cannot use the same qubit twice");
  }
  _one(name, q) { this._check(q); this.data.push([name, q]); }
  _rot(name, theta, q) { this._check(q); this.data.push([name, Math.trunc(theta) === theta ? theta : Number(theta), q]); }
  id(q) { this._one("id", q); }
  h(q) { this._one("h", q); }
  x(q) { this._one("x", q); }
  y(q) { this._one("y", q); }
  z(q) { this._one("z", q); }
  s(q) { this._one("s", q); }
  sdg(q) { this._one("sdg", q); }
  t(q) { this._one("t", q); }
  tdg(q) { this._one("tdg", q); }
  sx(q) { this._one("sx", q); }
  sxdg(q) { this._one("sxdg", q); }
  rx(theta, q) { this._rot("rx", theta, q); }
  ry(theta, q) { this._rot("ry", theta, q); }
  rz(theta, q) { this._rot("rz", theta, q); }
  p(theta, q) { this._rot("p", theta, q); }
  cx(c, t) { this._check(c, t); this.data.push(["cx", c, t]); }
  cy(c, t) { this._check(c, t); this.data.push(["cy", c, t]); }
  cz(c, t) { this._check(c, t); this.data.push(["cz", c, t]); }
  ch(c, t) { this._check(c, t); this.data.push(["ch", c, t]); }
  swap(a, b) { this._check(a, b); this.data.push(["swap", a, b]); }
  cp(theta, c, t) { this._check(c, t); this.data.push(["cp", Number(theta), c, t]); }
  ccx(a, b, t) { this._check(a, b, t); this.data.push(["ccx", a, b, t]); }
  ccz(a, b, t) { this._check(a, b, t); this.data.push(["ccz", a, b, t]); }
  measure(q, c) {
    this._check(q);
    if (!Number.isInteger(c) || c < 0 || c >= this.num_clbits) {
      throw new RangeError(`bit ${c} does not exist. Make the circuit with QuantumCircuit(${this.num_qubits}, ${Number.isInteger(c) ? Math.max(this.num_clbits, c + 1) : "bits"})`);
    }
    this.data.push(["measure", q, c]);
  }
  barrier() { this.data.push(["barrier"]); }
  measure_all() {
    this.num_clbits = Math.max(this.num_clbits, this.num_qubits);
    for (let q = 0; q < this.num_qubits; q++) this.data.push(["measure", q, q]);
  }
  qubitsOf(op) { return qubitsOf(op); }
  qasm() {
    const ms = this.data.filter((op) => op[0] === "measure");
    const nb = ms.length ? this.num_clbits : 0;
    const out = ["OPENQASM 3.0;", 'include "stdgates.inc";', `qubit[${this.num_qubits}] q;`];
    if (nb) out.push(`bit[${nb}] c;`);
    for (const op of this.data) {
      const name = op[0];
      if (name === "barrier") out.push("barrier q;");
      else if (name === "measure") out.push(`c[${op[2]}] = measure q[${op[1]}];`);
      else if (name === "id" || ONE.includes(name)) out.push(`${name} q[${op[1]}];`);
      else if (ROT.includes(name)) out.push(`${name}(${angleText(op[1])}) q[${op[2]}];`);
      else if (name === "cp") out.push(`cp(${angleText(op[1])}) q[${op[2]}], q[${op[3]}];`);
      else if (name === "ccz") {
        out.push(`h q[${op[3]}];`);
        out.push(`ccx q[${op[1]}], q[${op[2]}], q[${op[3]}];`);
        out.push(`h q[${op[3]}];`);
      } else out.push(`${name} ${op.slice(1).map((q) => `q[${q}]`).join(", ")};`);
    }
    return out.join("\n");
  }
  /** A text picture of the circuit (same look as the lab's ASCII tab). Qubit 0 is the top row. */
  draw(asciiOnly = false) {
    const n = this.num_qubits;
    const U = !asciiOnly;
    const [H, V, X, CT, SW] = U ? ["─", "│", "┼", "●", "×"] : ["-", "|", "+", "@", "x"];
    let free = new Array(n).fill(0);
    const cols = [];
    for (const op of this.data) {
      const qs = qubitsOf(op);
      if (!qs.length) { const top = Math.max(...free); free = new Array(n).fill(top); continue; }
      const lo = Math.min(...qs), hi = Math.max(...qs);
      const c = Math.max(...free.slice(lo, hi + 1));
      for (let q = lo; q <= hi; q++) free[q] = c + 1;
      while (cols.length <= c) cols.push([]);
      cols[c].push(op);
    }
    const rows = [];
    for (let q = 0; q < n; q++) rows.push(`q${q} |0${U ? "⟩" : ">"}${H}`);
    const headPad = " ".repeat(rows[0].length);
    const conns = new Array(Math.max(0, n - 1)).fill(headPad);
    let head = headPad;
    for (let ci = 0; ci < cols.length; ci++) {
      const cells = new Array(n).fill(null);
      const spans = new Set(), inside = new Set();
      for (const op of cols[ci]) {
        const name = op[0];
        const qs = qubitsOf(op);
        if (name === "measure") cells[op[1]] = "[M]";
        else if (name === "swap") { cells[op[1]] = SW; cells[op[2]] = SW; }
        else if (CTRL[name]) {
          const [base, nc] = CTRL[name];
          for (const q of qs.slice(0, nc)) cells[q] = CT;
          const t = qs[qs.length - 1];
          const par = name === "cp" ? `(${angleText(op[1])})` : "";
          cells[t] = base === "x" ? "(+)" : base === "z" ? CT : `[${SYM[base]}${par}]`;
        } else {
          const par = ROT.includes(name) ? `(${angleText(op[1])})` : "";
          cells[qs[0]] = `[${SYM[name]}${par}]`;
        }
        if (qs.length > 1) {
          for (let k = Math.min(...qs); k < Math.max(...qs); k++) spans.add(k);
          for (let k = Math.min(...qs) + 1; k < Math.max(...qs); k++) inside.add(k);
        }
      }
      let w = 5;
      for (const s of cells) if (s && s.length + 2 > w) w = s.length + 2;
      const mid = Math.floor(w / 2);
      for (let q = 0; q < n; q++) {
        const s = cells[q];
        if (s === null) rows[q] += inside.has(q) ? H.repeat(mid) + X + H.repeat(w - mid - 1) : H.repeat(w);
        else {
          const left = Math.floor((w - s.length) / 2);
          rows[q] += H.repeat(left) + s + H.repeat(w - s.length - left);
        }
      }
      for (let q = 0; q < n - 1; q++) conns[q] += spans.has(q) ? " ".repeat(mid) + V + " ".repeat(w - mid - 1) : " ".repeat(w);
      const lab = String(ci + 1);
      const lead = Math.max(0, mid - Math.floor(lab.length / 2));
      head += " ".repeat(lead) + lab + " ".repeat(Math.max(0, w - lead - lab.length));
    }
    const out = [head.replace(/\s+$/, "")];
    for (let q = 0; q < n; q++) {
      out.push(rows[q]);
      if (q < n - 1) out.push(conns[q].replace(/\s+$/, ""));
    }
    return out.join("\n");
  }
  toString() { return `<QuantumCircuit ${this.num_qubits} qubits, ${this.data.length} operations>`; }
}

export function qubitsOf(op) {
  const name = op[0];
  if (name === "barrier") return [];
  if (name === "measure") return [op[1]];
  if (ROT.includes(name)) return [op[2]];
  if (name === "cp") return [op[2], op[3]];
  return op.slice(1);
}

// -- simulator (qubit 0 is the lowest bit, like Qiskit) --------------------------------------------
function apply(re, im, q, m, cmask) {
  const bit = 1 << q;
  for (let i = 0; i < re.length; i++) {
    if ((i & bit) || (i & cmask) !== cmask) continue;
    const j = i | bit;
    const a = [re[i], im[i]], b = [re[j], im[j]];
    const na = cadd(cmul(m[0], a), cmul(m[1], b));
    const nb = cadd(cmul(m[2], a), cmul(m[3], b));
    re[i] = na[0]; im[i] = na[1]; re[j] = nb[0]; im[j] = nb[1];
  }
}

function runCircuit(qc) {
  const n = qc.num_qubits, N = 1 << n;
  const re = new Array(N).fill(0), im = new Array(N).fill(0);
  re[0] = 1;
  for (const op of qc.data) {
    const name = op[0];
    if (name === "barrier" || name === "measure") continue;
    if (name === "swap") {
      const a = 1 << op[1], b = 1 << op[2];
      for (let i = 0; i < N; i++) {
        if ((i & a) && !(i & b)) {
          const j = (i ^ a) | b;
          [re[i], re[j]] = [re[j], re[i]];
          [im[i], im[j]] = [im[j], im[i]];
        }
      }
    } else if (CTRL[name]) {
      const [base, nc] = CTRL[name];
      const theta = name === "cp" ? op[1] : 0;
      const qs = name === "cp" ? op.slice(2) : op.slice(1);
      let cmask = 0;
      for (const q of qs.slice(0, nc)) cmask |= 1 << q;
      apply(re, im, qs[qs.length - 1], matrix(base, theta), cmask);
    } else if (ROT.includes(name)) {
      apply(re, im, op[2], matrix(name, op[1]), 0);
    } else {
      apply(re, im, op[1], matrix(name), 0);
    }
  }
  return [re, im];
}

/** A result text for a basis index: classical bits c[m-1]..c[0], or every qubit q[n-1]..q[0]. */
function keyOf(index, qc, meas) {
  if (meas.length) {
    const bits = new Array(qc.num_clbits).fill(0);
    for (const [q, c] of meas) bits[c] = (index >> q) & 1;
    const out = [];
    for (let c = qc.num_clbits - 1; c >= 0; c--) out.push(bits[c]);
    return out.join("");
  }
  const out = [];
  for (let q = qc.num_qubits - 1; q >= 0; q--) out.push((index >> q) & 1);
  return out.join("");
}

/** Seeded PRNG (mulberry32), so a seed means the same run every time on this bot. */
export function rng(seed) {
  let a = (Number(seed) || 0) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Run a circuit. get = "counts" | "memory" | "statevector" | "probabilities". */
export function simulate(qc, shots = 1024, get = "counts", seed = null) {
  const [re, im] = runCircuit(qc);
  const N = re.length;
  const probs = new Array(N);
  for (let i = 0; i < N; i++) probs[i] = re[i] * re[i] + im[i] * im[i];
  const meas = qc.data.filter((op) => op[0] === "measure").map((op) => [op[1], op[2]]);
  if (get === "statevector") return re.map((r, i) => [r, im[i]]);
  if (get === "probabilities") {
    const out = new Map();
    for (let i = 0; i < N; i++) {
      if (probs[i] > 1e-12) {
        const k = keyOf(i, qc, meas);
        out.set(k, (out.get(k) ?? 0) + probs[i]);
      }
    }
    const sorted = [...out.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k, v]) => [k, Math.round(v * 1e10) / 1e10]);
    return new Map(sorted);
  }
  const random = rng(seed ?? Math.floor(Math.random() * 2 ** 32));
  const cum = [];
  let acc = 0;
  for (const p of probs) { acc += p; cum.push(acc); }
  const mem = [];
  for (let s = 0; s < shots; s++) {
    const x = random() * acc;
    let lo = 0, hi = N - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (cum[mid] < x) lo = mid + 1; else hi = mid;
    }
    mem.push(keyOf(lo, qc, meas));
  }
  if (get === "memory") return mem;
  if (get !== "counts") throw new RangeError("get must be 'counts', 'memory', 'statevector' or 'probabilities'");
  const counts = new Map();
  for (const k of mem) counts.set(k, (counts.get(k) ?? 0) + 1);
  return new Map([...counts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
}

// -- micro QASM: read the same OpenQASM subset the lab reads ---------------------------------------
export function num(text) {
  const s = String(text).replace(/\s+/g, "").toLowerCase().replace(/π/g, "pi");
  let pos = 0;
  const peek = () => (pos < s.length ? s[pos] : "");
  function factor() {
    const c = peek();
    if (c === "-") { pos++; return -factor(); }
    if (c === "(") {
      pos++;
      const v = expr();
      if (peek() !== ")") throw new RangeError(`missing ) in the angle ${s}`);
      pos++;
      return v;
    }
    if (s.slice(pos, pos + 2) === "pi") { pos += 2; return Math.PI; }
    const start = pos;
    while (pos < s.length && (/\d/.test(s[pos]) || ".e".includes(s[pos]) || (["+", "-"].includes(s[pos]) && pos > start && s[pos - 1] === "e"))) pos++;
    if (pos === start) throw new RangeError(`I could not read the angle ${s}`);
    let v = Number(s.slice(start, pos));
    if (s.slice(pos, pos + 3) === "deg") { pos += 3; v = (v * Math.PI) / 180; }
    return v;
  }
  function term() {
    let v = factor();
    while ((peek() === "*" || peek() === "/") && peek() !== "") {
      const o = peek();
      pos++;
      const r = factor();
      v = o === "*" ? v * r : v / r;
    }
    return v;
  }
  function expr() {
    let v = term();
    while ((peek() === "+" || peek() === "-") && peek() !== "") {
      const o = peek();
      pos++;
      const r = term();
      v = o === "+" ? v + r : v - r;
    }
    return v;
  }
  const out = expr();
  if (pos < s.length) throw new RangeError(`I could not read the angle ${s}`);
  return out;
}

function ref(tok, regs, what) {
  tok = String(tok).trim();
  if (tok.includes("[")) {
    const [name, rest] = tok.split("[", 2);
    const idx = Number.parseInt(rest.split("]")[0], 10);
    if (!(name in regs)) throw new RangeError(`there is no ${what} called ${name} (declare it first)`);
    const [off, size] = regs[name];
    if (idx >= size) throw new RangeError(`${tok} is out of range, ${name} has ${size}`);
    return [off + idx];
  }
  if (!(tok in regs)) throw new RangeError(`there is no ${what} called ${tok} (declare it first)`);
  const [off, size] = regs[tok];
  return Array.from({ length: size }, (_, i) => off + i);
}

/** Build a QuantumCircuit from OpenQASM 2 or 3 text (the same subset the lab reads). */
export function fromQasm(text) {
  const lines = [];
  let inBlock = false;
  for (let ln of String(text).split("\n")) {
    if (inBlock) {
      if (ln.includes("*/")) { inBlock = false; ln = ln.split("*/").slice(1).join("*/"); }
      else continue;
    }
    if (ln.includes("/*")) { ln = ln.split("/*")[0]; inBlock = true; }
    lines.push(ln.split("//")[0]);
  }
  const stmts = lines.join(" ").split(";").map((s) => s.trim()).filter(Boolean);
  const qregs = {}, cregs = {};
  let nq = 0, nc = 0;
  const ops = [];
  for (const s of stmts) {
    const low = s.toLowerCase();
    const word = low.split("(")[0].split(" ")[0].split("[")[0];
    if (word === "openqasm" || word === "include") continue;
    if (["qubit", "qreg", "bit", "creg"].includes(word)) {
      let rest = s.slice(word.length).trim(), name, size = 1;
      if (word === "qubit" || word === "bit") {
        if (rest.startsWith("[")) {
          size = Number.parseInt(rest.slice(1, rest.indexOf("]")), 10);
          rest = rest.slice(rest.indexOf("]") + 1).trim();
        }
        name = rest;
      } else {
        name = rest.split("[")[0].trim();
        size = Number.parseInt(rest.split("[")[1].split("]")[0], 10);
      }
      if (word === "qubit" || word === "qreg") { qregs[name] = [nq, size]; nq += size; }
      else { cregs[name] = [nc, size]; nc += size; }
      continue;
    }
    if (word === "barrier") { ops.push(["barrier"]); continue; }
    if (["gate", "def", "for", "while", "if", "reset", "opaque", "let", "const", "int", "float", "bool", "input", "output"].includes(word)) {
      throw new RangeError(`microQASM does not support "${word}" yet`);
    }
    if (word === "measure" || low.includes("= measure") || low.includes("=measure")) {
      let qs, cs;
      if (s.includes("->")) {
        const [a, b] = s.slice("measure".length).split("->");
        qs = ref(a, qregs, "qubit"); cs = ref(b, cregs, "bit");
      } else if (s.includes("=")) {
        const [b, a] = s.split("=");
        qs = ref(a.trim().slice("measure".length), qregs, "qubit"); cs = ref(b, cregs, "bit");
      } else {
        qs = ref(s.slice("measure".length), qregs, "qubit");
        cs = qs.map((_, i) => i);
      }
      qs.forEach((q, i) => ops.push(["measure", q, cs[i]]));
      continue;
    }
    let head = s.split(" ")[0];
    let rest = s.slice(head.length);
    let params = [];
    if (s.split(" ")[0].includes("(") || head.includes("(")) {
      const full = s.slice(0, s.indexOf(")") + 1);
      head = full.slice(0, full.indexOf("("));
      params = full.slice(full.indexOf("(") + 1, -1).split(",").filter((a) => a.trim()).map(num);
      rest = s.slice(s.indexOf(")") + 1);
    }
    const name = ALIAS[head.toLowerCase()] ?? head.toLowerCase();
    const args = rest.split(",").map((a) => ref(a, qregs, "qubit"));
    if (!ONE.includes(name) && !ROT.includes(name) && !(name in NQ)) throw new RangeError(`microQASM does not know the gate ${head}`);
    const longest = Math.max(...args.map((a) => a.length));
    for (let i = 0; i < longest; i++) {
      const qq = args.map((a) => (a.length === 1 ? a[0] : a[i]));
      if (ROT.includes(name)) ops.push([name, params[0], qq[0]]);
      else if (name === "cp") ops.push(["cp", params[0], qq[0], qq[1]]);
      else ops.push([name, ...qq]);
    }
  }
  if (!nq) throw new RangeError("no qubits declared. Start with: OPENQASM 3.0; then qubit[2] q;");
  const qc = new QuantumCircuit(nq, nc);
  qc.data = ops;
  return qc;
}

export { ONE as ONE_QUBIT_GATES, ROT as ROTATION_GATES, CTRL as CONTROLLED_GATES, ALIAS as GATE_ALIASES, SYM as GATE_SYMBOLS };
