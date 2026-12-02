// Run MicroQiskit snippets from chat without running Python: a small interpreter that only knows circuit code
// (assignments, for over range or a list, if, arithmetic, f-strings, print, MicroQiskit and a few math
// functions). Anything else is refused with a plain message. Steps, gates, loops and output are capped.
// Ported from the module's safepy.py.
import { QuantumCircuit, simulate as simulateCircuit, fromQasm as circuitFromQasm, ONE_QUBIT_GATES, ROTATION_GATES, CONTROLLED_GATES, GATE_ALIASES } from "./microqiskit.js";

export class SnippetError extends Error {}

const GATE_METHODS = new Set(["id", "h", "x", "y", "z", "s", "sdg", "t", "tdg", "sx", "sxdg", "rx", "ry", "rz", "p", "cx", "cy", "cz", "ch", "swap", "cp", "ccx", "ccz", "measure", "barrier", "measure_all", "draw", "qasm"]);
const ATTRS = new Set(["num_qubits", "num_clbits", "data"]);

// -- lexer -----------------------------------------------------------------------------------------
const OPS2 = ["**", "//", "<<", ">>", "<=", ">=", "==", "!="];
const OPS1 = "+-*/%()[]{},:.<>";

function lex(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "#") break;
    const fm = /^[fF][rR]?['"]|^[rR][fF]?['"]/.exec(src.slice(i));
    if (fm) { const [tok, next] = readString(src, i, true); out.push(tok); i = next; continue; }
    if (c === '"' || c === "'") { const [tok, next] = readString(src, i, false); out.push(tok); i = next; continue; }
    if (/\d/.test(c) || (c === "." && /\d/.test(src[i + 1] ?? ""))) {
      const m = /^\d*\.?\d+(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      out.push({ type: "num", value: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
      out.push({ type: "name", value: m[0] });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (OPS2.includes(two)) { out.push({ type: "op", value: two }); i += 2; continue; }
    if (OPS1.includes(c)) { out.push({ type: "op", value: c }); i++; continue; }
    throw new SnippetError(`I can't read "${c}" here.`);
  }
  return out;
}

function readString(src, start, isF) {
  let i = start;
  while (/[fFrRbBuU]/.test(src[i] ?? "")) i++;
  const quote = src[i];
  if (quote !== '"' && quote !== "'") throw new SnippetError("That string isn't closed.");
  const triple = src.slice(i, i + 3) === quote.repeat(3);
  i += triple ? 3 : 1;
  let raw = "";
  while (i < src.length) {
    if (triple ? src.slice(i, i + 3) === quote.repeat(3) : src[i] === quote) {
      i += triple ? 3 : 1;
      return [isF ? fstringToken(raw) : { type: "str", value: unescape(raw) }, i];
    }
    if (src[i] === "\\" && i + 1 < src.length) { raw += src[i] + src[i + 1]; i += 2; continue; }
    raw += src[i++];
  }
  throw new SnippetError("That string isn't closed.");
}

function unescape(s) {
  return s.replace(/\\(n|t|r|\\|'|"|0)/g, (_, c) => ({ n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"', 0: "\0" }[c]));
}

/** f"..." -> a list of literal strings and {expr, spec} holes. */
function fstringToken(raw) {
  const parts = [];
  let lit = "", i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (c === "{") {
      if (raw[i + 1] === "{") { lit += "{"; i += 2; continue; }
      if (lit) { parts.push({ lit }); lit = ""; }
      let depth = 1, j = i + 1, inner = "", quote = null;
      for (; j < raw.length; j++) {
        const d = raw[j];
        if (quote) { inner += d; if (d === quote && raw[j - 1] !== "\\") quote = null; continue; }
        if (d === '"' || d === "'") { quote = d; inner += d; continue; }
        if (d === "{") depth++;
        if (d === "}" && --depth === 0) break;
        inner += d;
      }
      if (depth !== 0) throw new SnippetError("That f-string has a { without a }.");
      let spec = "";
      let exprText = inner;
      let k = 0, q = null, d2 = 0;
      for (; k < inner.length; k++) {
        const ch = inner[k];
        if (q) { if (ch === q && inner[k - 1] !== "\\") q = null; continue; }
        if (ch === '"' || ch === "'") { q = ch; continue; }
        if ("([{".includes(ch)) d2++;
        if (")]}".includes(ch)) d2--;
        if (ch === ":" && d2 === 0) { exprText = inner.slice(0, k); spec = inner.slice(k + 1); break; }
      }
      if (exprText.includes("!")) throw new SnippetError("That f-string conversion isn't supported here.");
      parts.push({ expr: exprText.trim(), spec });
      i = j + 1;
      continue;
    }
    if (c === "}" && raw[i + 1] === "}") { lit += "}"; i += 2; continue; }
    lit += c;
    i++;
  }
  if (lit) parts.push({ lit });
  return { type: "fstr", parts };
}

// -- statement parser -------------------------------------------------------------------------------
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "#") return line.slice(0, i);
  }
  return line;
}

function splitLines(source) {
  const out = [];
  String(source).replace(/\r/g, "").split("\n").forEach((raw, idx) => {
    const text = stripComment(raw).replace(/\s+$/, "");
    if (!text.trim()) return;
    const indent = /^[ \t]*/.exec(text)[0].replace(/\t/g, "    ").length;
    out.push({ indent, text: text.trim(), no: idx + 1 });
  });
  return out;
}

const ASSIGN_OPS = ["**=", "//=", "+=", "-=", "*=", "/=", "%="];

/** Where a top-level "=" (or an augmented one) is, or -1. */
function findAssign(text) {
  let depth = 0, quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if ("([{".includes(c)) depth++;
    if (")]}".includes(c)) depth--;
    if (depth === 0) {
      for (const op of ASSIGN_OPS) if (text.startsWith(op, i)) return { at: i, op: op.slice(0, -1), len: op.length };
      if (text[i] === "=" && text[i + 1] !== "=" && !"<>!=".includes(text[i - 1])) return { at: i, op: "=", len: 1 };
    }
  }
  return null;
}

class Parser {
  constructor(source) {
    this.lines = splitLines(source);
    this.i = 0;
  }
  parse() {
    const body = this.block(0);
    if (this.i < this.lines.length) throw new SnippetError(`Python syntax error on line ${this.lines[this.i].no}: unexpected indent`);
    return body;
  }
  block(indent) {
    const out = [];
    while (this.i < this.lines.length && this.lines[this.i].indent === indent) {
      out.push(this.statement(this.lines[this.i++], indent));
    }
    return out;
  }
  suite(after, indent, no) {
    if (after.trim()) return [this.simple(after.trim(), no)];
    const next = this.lines[this.i];
    if (!next || next.indent <= indent) throw new SnippetError(`Python syntax error on line ${no}: expected an indented block`);
    return this.block(next.indent);
  }
  statement(line, indent) {
    const t = line.text;
    let m;
    if ((m = /^import\s+([A-Za-z_][\w.]*)(?:\s+as\s+\w+)?$/.exec(t)) || (m = /^from\s+([A-Za-z_][\w.]*)\s+import\s+.+$/.exec(t))) {
      return { type: "import", module: m[1], no: line.no };
    }
    if ((m = /^for\s+(.+?)\s+in\s+(.+):(.*)$/.exec(t))) {
      return { type: "for", target: m[1].trim(), iter: m[2].trim(), body: this.suite(m[3], indent, line.no), no: line.no };
    }
    if ((m = /^if\s+(.+):(.*)$/.exec(t))) {
      const node = { type: "if", test: m[1].trim(), body: this.suite(m[2], indent, line.no), orelse: [], no: line.no };
      this.chainElse(node, indent);
      return node;
    }
    if ((m = /^while\b/.exec(t))) {
      if (t.endsWith(":") && this.lines[this.i] && this.lines[this.i].indent > indent) this.i = this.skipBlock(this.i, indent);
      return { type: "unsupported", what: "While", no: line.no };
    }
    return this.simple(t, line.no);
  }
  /** Move past an indented block that follows an unsupported compound statement. */
  skipBlock(at, indent) {
    while (at < this.lines.length && this.lines[at].indent > indent) at++;
    return at;
  }
  chainElse(node, indent) {
    let m;
    while (this.i < this.lines.length && this.lines[this.i].indent === indent) {
      const line = this.lines[this.i];
      if ((m = /^elif\s+(.+):(.*)$/.exec(line.text))) {
        this.i++;
        const child = { type: "if", test: m[1].trim(), body: this.suite(m[2], indent, line.no), orelse: [], no: line.no };
        node.orelse = [child];
        node = child;
        continue;
      }
      if ((m = /^else:(.*)$/.exec(line.text))) {
        this.i++;
        node.orelse = this.suite(m[1], indent, line.no);
      }
      break;
    }
  }
  simple(t, no) {
    if (t === "pass") return { type: "pass", no };
    if (/^(return|break|continue|while|with|try|class|def|lambda|global|del|raise|assert|yield|match)\b/.test(t)) {
      return { type: "unsupported", what: t.split(/\s+/)[0], no };
    }
    const a = findAssign(t);
    if (a) {
      const left = t.slice(0, a.at).trim();
      const right = t.slice(a.at + a.len).trim();
      if (a.op === "=") return { type: "assign", targets: parseTargets(left), value: right, no };
      return { type: "augassign", target: left, op: a.op, value: right, no };
    }
    return { type: "expr", value: t, no };
  }
}

function parseTargets(text) {
  const t = text.trim().replace(/^\(|\)$/g, "");
  return t.split(",").map((s) => s.trim()).filter(Boolean);
}

// -- expression parser ------------------------------------------------------------------------------
class ExprParser {
  constructor(tokens, no) { this.tokens = tokens; this.i = 0; this.no = no; }
  peek() { return this.tokens[this.i]; }
  take() { return this.tokens[this.i++]; }
  isOp(v) { const t = this.peek(); return t && t.type === "op" && t.value === v; }
  isName(v) { const t = this.peek(); return t && t.type === "name" && t.value === v; }
  expect(v) {
    const t = this.take();
    if (!t || t.type !== "op" || t.value !== v) throw this.err(`expected ${v}`);
    return t;
  }
  err(what) { return new SnippetError(`Python syntax error on line ${this.no}: ${what}`); }
  parse() {
    const e = this.ifexp();
    if (this.i < this.tokens.length) throw this.err("unexpected extra text");
    return e;
  }
  ifexp() {
    const body = this.orExpr();
    if (this.isName("if")) {
      this.take();
      const test = this.orExpr();
      if (!this.isName("else")) throw this.err("expected else");
      this.take();
      return { type: "ifexp", test, body, orelse: this.ifexp() };
    }
    return body;
  }
  orExpr() {
    let left = this.andExpr();
    while (this.isName("or")) { this.take(); left = { type: "bool", op: "or", values: [left, this.andExpr()] }; }
    return left;
  }
  andExpr() {
    let left = this.notExpr();
    while (this.isName("and")) { this.take(); left = { type: "bool", op: "and", values: [left, this.notExpr()] }; }
    return left;
  }
  notExpr() {
    if (this.isName("not")) { this.take(); return { type: "unary", op: "not", value: this.notExpr() }; }
    return this.compare();
  }
  compare() {
    let left = this.add();
    const ops = [], rights = [];
    for (;;) {
      const t = this.peek();
      if (!t) break;
      if (t.type === "op" && ["==", "!=", "<", "<=", ">", ">="].includes(t.value)) { this.take(); ops.push(t.value); rights.push(this.add()); continue; }
      if (t.type === "name" && t.value === "in") { this.take(); ops.push("in"); rights.push(this.add()); continue; }
      if (t.type === "name" && t.value === "not" && this.tokens[this.i + 1]?.value === "in") { this.i += 2; ops.push("not in"); rights.push(this.add()); continue; }
      if (t.type === "name" && t.value === "is") {
        this.take();
        let op = "is";
        if (this.isName("not")) { this.take(); op = "is not"; }
        ops.push(op); rights.push(this.add()); continue;
      }
      break;
    }
    return ops.length ? { type: "compare", left, ops, rights } : left;
  }
  add() {
    let left = this.mul();
    while (this.isOp("+") || this.isOp("-")) { const op = this.take().value; left = { type: "bin", op, left, right: this.mul() }; }
    return left;
  }
  mul() {
    let left = this.unary();
    while (this.isOp("*") || this.isOp("/") || this.isOp("//") || this.isOp("%")) {
      const op = this.take().value;
      left = { type: "bin", op, left, right: this.unary() };
    }
    return left;
  }
  unary() {
    if (this.isOp("-") || this.isOp("+")) { const op = this.take().value; return { type: "unary", op, value: this.unary() }; }
    return this.power();
  }
  power() {
    const base = this.postfix();
    if (this.isOp("**")) { this.take(); return { type: "bin", op: "**", left: base, right: this.unary() }; }
    return base;
  }
  postfix() {
    let node = this.atom();
    for (;;) {
      if (this.isOp(".")) {
        this.take();
        const name = this.take();
        if (!name || name.type !== "name") throw this.err("expected a name after .");
        node = { type: "attr", obj: node, name: name.value };
      } else if (this.isOp("(")) {
        this.take();
        const args = [], kwargs = {};
        while (!this.isOp(")")) {
          if (this.peek()?.type === "name" && this.tokens[this.i + 1]?.value === "=") {
            const key = this.take().value;
            this.take();
            kwargs[key] = this.ifexp();
          } else args.push(this.ifexp());
          if (this.isOp(",")) this.take();
          else break;
        }
        this.expect(")");
        node = { type: "call", fn: node, args, kwargs };
      } else if (this.isOp("[")) {
        this.take();
        let lower = null, upper = null, step = null, index = null;
        if (!this.isOp(":")) index = this.ifexp();
        if (this.isOp(":")) {
          this.take();
          if (!this.isOp(":") && !this.isOp("]")) upper = this.ifexp();
          if (this.isOp(":")) { this.take(); if (!this.isOp("]")) step = this.ifexp(); }
          node = { type: "slice", obj: node, lower, upper, step };
        } else node = { type: "subscript", obj: node, index };
        this.expect("]");
      } else break;
    }
    return node;
  }
  atom() {
    const t = this.take();
    if (!t) throw this.err("unexpected end of expression");
    if (t.type === "num") return { type: "num", value: t.value };
    if (t.type === "str") return { type: "str", value: t.value };
    if (t.type === "fstr") return { type: "fstr", parts: t.parts };
    if (t.type === "name") return { type: "name", value: t.value };
    if (t.type === "op" && t.value === "(") {
      const items = [];
      while (!this.isOp(")")) { items.push(this.ifexp()); if (this.isOp(",")) this.take(); else break; }
      this.expect(")");
      if (items.length === 1) return items[0];
      return { type: "tuple", items };
    }
    if (t.type === "op" && t.value === "[") {
      const items = [];
      while (!this.isOp("]")) { items.push(this.ifexp()); if (this.isOp(",")) this.take(); else break; }
      this.expect("]");
      return { type: "list", items };
    }
    if (t.type === "op" && t.value === "{") {
      const pairs = [];
      while (!this.isOp("}")) {
        const k = this.ifexp();
        this.expect(":");
        pairs.push([k, this.ifexp()]);
        if (this.isOp(",")) this.take(); else break;
      }
      this.expect("}");
      return { type: "dict", pairs };
    }
    throw this.err(`unexpected ${t.value ?? t.type}`);
  }
}

function parseExpr(text, no) {
  return new ExprParser(lex(text), no).parse();
}

// -- values -------------------------------------------------------------------------------------------
const isMap = (v) => v instanceof Map;
export function pyTruthy(v) {
  if (v === null || v === undefined || v === false) return false;
  if (v === 0 || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (isMap(v)) return v.size > 0;
  return true;
}

export function pyStr(v) {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (typeof v === "string") return v;
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(v);
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(", ")}]`;
  if (isMap(v)) return `{${[...v].map(([k, x]) => `${pyRepr(k)}: ${pyRepr(x)}`).join(", ")}}`;
  if (v instanceof QuantumCircuit) return v.toString();
  return String(v);
}
function pyRepr(v) {
  if (typeof v === "string") return `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  return pyStr(v);
}

function defaultCmp(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = defaultCmp(a[i], b[i]);
      if (c) return c;
    }
    return a.length - b.length;
  }
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function fmtSpec(value, spec) {
  if (!spec) return pyStr(value);
  const m = /^(?:(.)?([<>=^]))?([+\- ])?(#)?(0)?(\d+)?(,)?(?:\.(\d+))?([bcdeEfFgGnosxX%])?$/.exec(spec);
  if (!m) throw new SnippetError(`That format is unsupported: ${spec}`);
  const [, fill, align, sign, , zero, width, comma, precision, type] = m;
  let out;
  if (type === "f" || type === "F") out = Number(value).toFixed(precision === undefined ? 6 : Number(precision));
  else if (type === "d") out = String(Math.trunc(Number(value)));
  else if (type === "s") out = String(value);
  else if (type === "%") out = (Number(value) * 100).toFixed(precision === undefined ? 6 : Number(precision)) + "%";
  else if (type === "e" || type === "E") out = Number(value).toExponential(precision === undefined ? 6 : Number(precision));
  else out = precision === undefined ? pyStr(value) : Number(value).toFixed(Number(precision));
  if (comma) {
    const [whole, frac] = out.split(".");
    out = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac !== undefined ? `.${frac}` : "");
  }
  if (sign === "+" && Number(value) >= 0 && type !== "s") out = `+${out}`;
  const w = Number(width || 0);
  if (out.length < w) {
    const pad = fill || (zero ? "0" : " ");
    const how = align || (zero ? "=" : ">");
    if (how === "<") out = out.padEnd(w, pad);
    else if (how === "^") {
      const left = Math.floor((w - out.length) / 2);
      out = pad.repeat(left) + out + pad.repeat(w - out.length - left);
    } else if (how === "=" && /^[+\- ]?\d/.test(out)) {
      const at = /^[+\- ]?/.exec(out)[0].length;
      out = out.slice(0, at) + pad.repeat(w - out.length) + out.slice(at);
    } else out = out.padStart(w, pad);
  }
  return out;
}

// -- the interpreter ----------------------------------------------------------------------------------
export class Runner {
  constructor({ maxQubits = 12, maxGates = 500, maxSteps = 20000, maxOutput = 3000 } = {}) {
    Object.assign(this, { maxQubits, maxGates, maxSteps, maxOutput });
    this.steps = 0;
    this.sims = 0;
    this.out = [];
    this.circuits = [];
    this.env = new Map();
    this.funcs = new Map();
    this.consts = new Map([["pi", Math.PI], ["tau", Math.PI * 2], ["e", Math.E], ["True", true], ["False", false], ["None", null]]);
    this.installFunctions();
  }
  installFunctions() {
    const f = this.funcs;
    f.set("QuantumCircuit", (n, c = 0) => this.makeCircuit(n, c));
    f.set("simulate", (qc, shots = 1024, get = "counts", seed = null) => this.simulate(qc, shots, get, seed));
    f.set("from_qasm", (text) => this.fromQasm(text));
    f.set("print", (...a) => this.print(...a));
    f.set("range", (...a) => this.range(...a));
    f.set("len", (v) => (isMap(v) ? v.size : typeof v === "string" || Array.isArray(v) ? v.length : (() => { throw new SnippetError("len() wants a list, string or dict."); })()));
    f.set("abs", (v) => Math.abs(v));
    f.set("round", (v, d = 0) => { const p = 10 ** d; return Math.round(v * p) / p; });
    f.set("min", (...a) => Math.min(...(a.length === 1 && Array.isArray(a[0]) ? a[0] : a)));
    f.set("max", (...a) => Math.max(...(a.length === 1 && Array.isArray(a[0]) ? a[0] : a)));
    f.set("int", (v) => Number.parseInt(v, v === true || v === false ? 10 : 10));
    f.set("float", (v) => Number(v));
    f.set("str", (v) => pyStr(v));
    f.set("bool", (v) => pyTruthy(v));
    f.set("sum", (a) => [...a].reduce((x, y) => x + y, 0));
    f.set("sorted", (a, opts = {}) => {
      const arr = [...(isMap(a) ? a.keys() : a)];
      arr.sort(defaultCmp);
      return opts && opts.reverse ? arr.reverse() : arr;
    });
    f.set("list", (a) => [...(isMap(a) ? a.keys() : a)]);
    f.set("dict", (a) => new Map(a ?? []));
    f.set("enumerate", (a) => [...a].map((v, i) => [i, v]));
    f.set("zip", (...a) => a[0].map((_, i) => a.map((x) => x[i])));
    for (const name of ["sqrt", "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "exp", "log", "radians", "degrees"]) f.set(name, (...a) => Math[name](...a));
  }
  makeCircuit(n, c = 0) {
    if (!Number.isInteger(n) || !Number.isInteger(c)) throw new SnippetError("QuantumCircuit takes whole numbers: QuantumCircuit(2, 2)");
    if (n > this.maxQubits) throw new SnippetError(`${n} qubits is too many here; the limit is ${this.maxQubits}.`);
    if (c > 64) throw new SnippetError("That's a lot of classical bits; 64 at most.");
    const qc = new QuantumCircuit(n, c);
    this.circuits.push(qc);
    return qc;
  }
  fromQasm(text) {
    const qc = circuitFromQasm(String(text));
    if (qc.num_qubits > this.maxQubits) throw new SnippetError(`${qc.num_qubits} qubits is too many here; the limit is ${this.maxQubits}.`);
    this.circuits.push(qc);
    return qc;
  }
  simulate(qc, shots = 1024, get = "counts", seed = null) {
    if (!(qc instanceof QuantumCircuit)) throw new SnippetError("simulate() needs a QuantumCircuit.");
    if (!Number.isInteger(shots) || shots < 1 || shots > 100000) throw new SnippetError("shots must be a whole number from 1 to 100000.");
    this.sims++;
    if (this.sims > 10) throw new SnippetError("simulate() can be called 10 times at most here.");
    if (get === "memory" && shots > 2000) throw new SnippetError("get='memory' is limited to 2000 shots here.");
    return simulateCircuit(qc, shots, get, seed);
  }
  print(...args) {
    let sep = " ", end = "\n";
    if (typeof args[args.length - 1] === "object" && args[args.length - 1]?.__kw) {
      const kw = args.pop().__kw;
      sep = kw.sep ?? sep;
      end = kw.end ?? end;
    }
    this.out.push(args.map(pyStr).join(sep) + end);
    if (this.out.join("").length > this.maxOutput) throw new SnippetError("That printed too much.");
  }
  range(...args) {
    const [start, stop, step] = args.length === 1 ? [0, args[0], 1] : args.length === 2 ? [args[0], args[1], 1] : args;
    if (step === 0) throw new SnippetError("range() step must not be zero");
    const out = [];
    for (let v = start; step > 0 ? v < stop : v > stop; v += step) {
      out.push(v);
      if (out.length > 2000) throw new SnippetError("Loops are limited to 2000 turns here.");
    }
    return out;
  }
  tick() {
    this.steps++;
    if (this.steps > this.maxSteps) throw new SnippetError("That ran too long.");
    const gates = this.circuits.reduce((n, c) => n + c.data.length, 0);
    if (gates > this.maxGates) throw new SnippetError(`That's more than ${this.maxGates} gates.`);
  }
  run(source) {
    let body;
    try {
      body = new Parser(String(source)).parse();
    } catch (e) {
      if (e instanceof SnippetError) throw e;
      throw new SnippetError(e.message);
    }
    try {
      this.execBlock(body);
    } catch (e) {
      if (e instanceof SnippetError) throw e;
      if (["RangeError", "TypeError", "SyntaxError"].includes(e?.name)) throw new SnippetError(e.message || e.name);
      throw e;
    }
    return this;
  }
  execBlock(body) { for (const st of body) this.exec(st); }
  exec(st) {
    this.tick();
    switch (st.type) {
      case "import":
        if (!["microqiskit", "math", "qiskit"].includes(st.module.split(".")[0])) throw new SnippetError(`Only microqiskit and math can be imported (line ${st.no}).`);
        return;
      case "expr": this.eval(parseExpr(st.value, st.no)); return;
      case "assign": {
        const value = this.eval(parseExpr(st.value, st.no));
        for (const t of st.targets) this.assign(t, value, st.no);
        return;
      }
      case "augassign": {
        if (!["+", "-", "*", "/", "//", "%", "**"].includes(st.op)) throw new SnippetError(`That operator isn't supported (line ${st.no}).`);
        const current = this.lookup(st.target, st.no);
        const value = this.binop(st.op, current, this.eval(parseExpr(st.value, st.no)), st.no);
        this.env.set(st.target, value);
        return;
      }
      case "for": {
        let items = this.eval(parseExpr(st.iter, st.no));
        if (isMap(items)) items = [...items.keys()];
        if (typeof items === "string") items = [...items];
        if (!Array.isArray(items)) throw new SnippetError(`for can loop over range(), a list or a string (line ${st.no}).`);
        let count = 0;
        for (const item of items) {
          if (count++ >= 2000) throw new SnippetError("Loops are limited to 2000 turns here.");
          this.assign(st.target, item, st.no);
          this.execBlock(st.body);
        }
        return;
      }
      case "if": this.execBlock(pyTruthy(this.eval(parseExpr(st.test, st.no))) ? st.body : st.orelse); return;
      case "pass": return;
      case "unsupported": throw new SnippetError(`${st.what} isn't supported here${st.no ? ` (line ${st.no})` : ""}. Circuits only need assignments, for, if, print and MicroQiskit calls.`);
      default: throw new SnippetError("That statement isn't supported here.");
    }
  }
  assign(target, value, no) {
    const names = parseTargets(target);
    if (names.length > 1) {
      const vals = Array.isArray(value) ? value : (() => { throw new SnippetError(`Can't unpack ${pyStr(value)} into ${names.length} names (line ${no}).`); })();
      if (vals.length !== names.length) throw new SnippetError(`Can't unpack ${vals.length} values into ${names.length} names (line ${no}).`);
      names.forEach((n, i) => this.assign(n, vals[i], no));
      return;
    }
    const name = names[0];
    if (this.funcs.has(name) || name === "pi") throw new SnippetError(`Please don't rename ${name} (line ${no}).`);
    this.env.set(name, value);
  }
  lookup(name, no) {
    if (this.env.has(name)) return this.env.get(name);
    if (this.consts.has(name)) return this.consts.get(name);
    if (this.funcs.has(name)) return this.funcs.get(name);
    throw new SnippetError(`${name} isn't defined${no ? ` (line ${no})` : ""}.`);
  }
  binop(op, a, b, no) {
    const line = no ? ` (line ${no})` : "";
    if (["/", "//", "%"].includes(op) && Number(b) === 0) throw new SnippetError("division by zero");
    if (op === "**" && typeof b === "number" && Math.abs(b) > 64) throw new SnippetError(`That power is too big${line}.`);
    if (op === "*" && (typeof a === "string" || Array.isArray(a) || typeof b === "string" || Array.isArray(b))) {
      const len = (x) => (typeof x === "string" || Array.isArray(x) ? x.length : x);
      if (len(a) * len(b) > 10000) throw new SnippetError(`That's too long${line}.`);
    }
    let out;
    switch (op) {
      case "+": out = a + b; break;
      case "-": out = a - b; break;
      case "*": out = typeof a === "string" ? a.repeat(b) : typeof b === "string" ? b.repeat(a) : Array.isArray(a) ? Array.from({ length: b }, () => a).flat() : a * b; break;
      case "/": out = a / b; break;
      case "//": out = Math.floor(a / b); break;
      case "%": out = ((a % b) + b) % b; break;
      case "**": out = a ** b; break;
      default: throw new SnippetError(`That operator isn't supported${line}.`);
    }
    if ((typeof out === "string" || Array.isArray(out)) && out.length > 10000) throw new SnippetError(`That's too long${line}.`);
    return out;
  }
  eval(n) {
    this.tick();
    const line = ` (line ${n.no ?? "?"})`;
    switch (n.type) {
      case "num": return n.value;
      case "str": return n.value;
      case "name": return this.lookup(n.value, n.no);
      case "fstr": return n.parts.map((p) => (p.lit !== undefined ? p.lit : fmtSpec(this.eval(parseExpr(p.expr, n.no)), p.spec))).join("");
      case "bin": return this.binop(n.op, this.eval(n.left), this.eval(n.right), n.no);
      case "unary": {
        const v = this.eval(n.value);
        if (n.op === "-") return -v;
        if (n.op === "+") return +v;
        return !pyTruthy(v);
      }
      case "bool": {
        const first = this.eval(n.values[0]);
        if (n.op === "and") return pyTruthy(first) ? this.eval(n.values[1]) : first;
        return pyTruthy(first) ? first : this.eval(n.values[1]);
      }
      case "compare": {
        let left = this.eval(n.left);
        for (let i = 0; i < n.ops.length; i++) {
          const right = this.eval(n.rights[i]);
          const op = n.ops[i];
          const ok = op === "==" ? pyStr(left) === pyStr(right)
            : op === "!=" ? pyStr(left) !== pyStr(right)
              : op === "in" ? (isMap(right) ? right.has(left) : Array.isArray(right) || typeof right === "string" ? right.includes(left) : false)
                : op === "not in" ? !(isMap(right) ? right.has(left) : (Array.isArray(right) || typeof right === "string") && right.includes(left))
                  : op === "is" ? left === right
                    : op === "is not" ? left !== right
                      : op === "<" ? left < right : op === "<=" ? left <= right : op === ">" ? left > right : left >= right;
          if (!ok) return false;
          left = right;
        }
        return true;
      }
      case "ifexp": return this.eval(pyTruthy(this.eval(n.test)) ? n.body : n.orelse);
      case "list": return n.items.map((x) => this.eval(x));
      case "tuple": return n.items.map((x) => this.eval(x));
      case "dict": return new Map(n.pairs.map(([k, v]) => [this.eval(k), this.eval(v)]));
      case "subscript": {
        const obj = this.eval(n.obj), key = this.eval(n.index);
        if (isMap(obj)) {
          if (!obj.has(key)) throw new SnippetError(`That key isn't in the dict${line}.`);
          return obj.get(key);
        }
        if (Array.isArray(obj) || typeof obj === "string") {
          const i = Number(key);
          if (!Number.isInteger(i) || i >= obj.length || i < -obj.length) throw new SnippetError(`That index is out of range${line}.`);
          return obj[i < 0 ? obj.length + i : i];
        }
        throw new SnippetError(`Only lists, dicts and strings can be indexed${line}.`);
      }
      case "slice": {
        const obj = this.eval(n.obj);
        const at = (x, d) => (x === null ? d : Number(this.eval(x)));
        if (isMap(obj)) throw new SnippetError(`A dict can't be sliced${line}.`);
        const len = obj.length;
        const step = at(n.step, 1);
        let lo = at(n.lower, step > 0 ? 0 : len - 1);
        let hi = at(n.upper, step > 0 ? len : -1);
        if (lo < 0) lo += len;
        if (hi < 0 && n.upper !== null) hi += len;
        const out = [];
        for (let i = lo; step > 0 ? i < hi : i > hi; i += step) out.push(obj[i]);
        return typeof obj === "string" ? out.join("") : out;
      }
      case "attr": {
        const obj = this.eval(n.obj);
        if (obj instanceof QuantumCircuit && ATTRS.has(n.name)) return obj[n.name];
        throw new SnippetError(`${n.name} isn't available here${line}.`);
      }
      case "call": return this.call(n, line);
      default: throw new SnippetError("That expression isn't supported here.");
    }
  }
  call(n, line) {
    const args = n.args.map((a) => this.eval(a));
    const kwargs = Object.fromEntries(Object.entries(n.kwargs).map(([k, v]) => [k, this.eval(v)]));
    if (n.fn.type === "name") {
      const fn = this.lookup(n.fn.value, n.no);
      if (typeof fn !== "function" || ![...this.funcs.values()].includes(fn)) throw new SnippetError(`${n.fn.value} can't be called${line}.`);
      if (n.fn.value === "print") return this.print(...args, { __kw: kwargs });
      if (n.fn.value === "simulate") return this.simulate(args[0], kwargs.shots ?? args[1] ?? 1024, kwargs.get ?? args[2] ?? "counts", kwargs.seed ?? args[3] ?? null);
      if (n.fn.value === "QuantumCircuit") return this.makeCircuit(kwargs.num_qubits ?? args[0], kwargs.num_clbits ?? args[1] ?? 0);
      if (n.fn.value === "sorted") return this.funcs.get("sorted")(args[0], { reverse: kwargs.reverse ?? false });
      if (Object.keys(kwargs).length) throw new SnippetError(`${n.fn.value} doesn't take those arguments${line}.`);
      return fn(...args);
    }
    if (n.fn.type === "attr") {
      const obj = this.eval(n.fn.obj);
      const name = n.fn.name;
      if (obj instanceof QuantumCircuit && GATE_METHODS.has(name)) {
        if (Object.keys(kwargs).length) throw new SnippetError(`${name}() doesn't take those arguments${line}.`);
        return obj[name](...args);
      }
      if (isMap(obj)) {
        if (name === "get") return obj.get(args[0], args.length > 1 ? args[1] : null);
        if (name === "items") return [...obj.entries()];
        if (name === "keys") return [...obj.keys()];
        if (name === "values") return [...obj.values()];
      }
      if (Array.isArray(obj)) {
        if (name === "append") { obj.push(args[0]); return null; }
        if (name === "index") return obj.indexOf(args[0]);
        if (name === "count") return obj.filter((x) => x === args[0]).length;
        if (name === "sort") { obj.sort(defaultCmp); if (kwargs.reverse) obj.reverse(); return null; }
      }
      if (typeof obj === "string") {
        if (name === "join") return [...args[0]].join(obj);
        if (name === "upper") return obj.toUpperCase();
        if (name === "lower") return obj.toLowerCase();
        if (name === "format") return obj.replace(/\{(\d*)\}/g, (_, i) => pyStr(args[i === "" ? 0 : Number(i)]));
        if (name === "replace") return obj.split(args[0]).join(args[1]);
        if (name === "split") return args[0] === undefined ? obj.split(/\s+/).filter(Boolean) : obj.split(args[0]);
        if (name === "strip") return obj.trim();
      }
      throw new SnippetError(`.${name}() isn't available here${line}.`);
    }
    throw new SnippetError(`That call isn't supported${line}.`);
  }
  /** The circuit to show: qc if there is one, else the last one made. */
  circuit() {
    const qc = this.env.get("qc");
    if (qc instanceof QuantumCircuit) return qc;
    return this.circuits.length ? this.circuits[this.circuits.length - 1] : null;
  }
  printed() { return this.out.join(""); }
}

export { GATE_METHODS, ONE_QUBIT_GATES, ROTATION_GATES, CONTROLLED_GATES, GATE_ALIASES };
