// Quantum: circuits in chat, from lucky-edgelord/quantum-web-lab. !qc with a code block in micro QASM,
// MicroQiskit (Python), Q text (H-X#0) or console lines runs it and answers with an IBM Composer-style
// picture: the circuit, the probabilities and a Bloch sphere per qubit. !qc h 0 / !qc cx 0 1 / !qc run
// builds your own circuit step by step. !qc -> qasm converts. !qlab sends the whole lab as a mini app.
// Ported from the marketplace module's cog.py (MIT).
import { join, dirname } from "node:path";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { embed } from "../../../utils/embeds.js";
import { QuantumCircuit, simulate, fromQasm, angleText } from "./microqiskit.js";
import * as qtext from "./qtext.js";
import { Runner, SnippetError } from "./safepy.js";
import { card as renderCard, blochVectors, prepareFonts } from "./render.js";

const DEFAULT_ASSETS = "https://raw.githubusercontent.com/lucky-edgelord/vectiq-marketplace/main/modules/media/quantum/assets/";
const ASSET_FILES = ["IBMPlexSans-Regular.ttf", "IBMPlexSans-SemiBold.ttf", "IBMPlexMono-Regular.ttf", "IBMPlexMono-SemiBold.ttf", "quantum-web-lab.xdc"];
const FENCE = /```(?:([^\s`]+)\n|\n?)([\s\S]*?)```/;
const FORMATS = { qasm: "OpenQASM 3", qasm2: "OpenQASM 2", python: "MicroQiskit", q: "Q text", diagram: "ASCII diagram" };
const TARGET_ALIASES = { qasm3: "qasm", openqasm: "qasm", py: "python", qiskit: "python", microqiskit: "python", text: "q", qtext: "q", ascii: "diagram", draw: "diagram" };

export const DEFAULTS = { channels: [], allow_dms: true, output: "picture", shots: 1024, max_qubits: 12, max_gates: 500, max_spheres: 4, assets_url: "" };
export const SETTINGS = [
  { key: "channels", label: "Only in these channels", type: "list", help: "Channel names or ids. Empty means everywhere.", default: [] },
  { key: "allow_dms", label: "Also in DMs", type: "bool", default: true },
  { key: "output", label: "Answer with", type: "enum", help: "A picture, text in code blocks, or both. Anyone can add text or picture to the first line.", options: ["picture", "text", "both"], default: "picture" },
  { key: "shots", label: "Shots", type: "int", help: "How many times a measured circuit is run", min: 1, max: 100000, default: 1024 },
  { key: "max_qubits", label: "Most qubits", type: "int", min: 1, max: 14, default: 12 },
  { key: "max_gates", label: "Most gates", type: "int", min: 10, max: 5000, default: 500 },
  { key: "max_spheres", label: "Bloch spheres shown", type: "int", help: "Shown in one row; qubits past this get no sphere", min: 0, max: 6, default: 4 },
  { key: "assets_url", label: "Fonts and lab from", type: "text", help: "Leave empty for this marketplace, or a folder on the bot's computer", default: "" },
];

export class QuantumError extends Error {}

/** Each person's console circuit (ops and qubit count), in data/quantum/quantum.db. */
class Saved {
  constructor(path) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("CREATE TABLE IF NOT EXISTS circuits (key TEXT PRIMARY KEY, ops TEXT NOT NULL, n INTEGER NOT NULL, at REAL)");
  }
  get(key) {
    const r = this.db.prepare("SELECT ops, n FROM circuits WHERE key=?").get(key);
    return r ? [JSON.parse(r.ops), r.n] : [[], 1];
  }
  put(key, ops, n) {
    this.db.prepare("INSERT OR REPLACE INTO circuits VALUES (?,?,?,?)").run(key, JSON.stringify(ops), n, Date.now() / 1000);
  }
  close() { this.db.close(); }
}

let active = null;
const state = (bot) => {
  if (!bot.quantum) bot.quantum = new QuantumState(bot);
  active = bot.quantum;
  return bot.quantum;
};

class QuantumState {
  constructor(bot) {
    this.bot = bot;
    this.data = join(bot.config.dataDir, "quantum");
    this.saved = new Saved(join(this.data, "quantum.db"));
    this.assetsDir = null;
    this.runs = 0;
    this.lastError = "";
  }
  get cfg() { return { ...DEFAULTS, ...(this.bot.config.get("quantum", {}) ?? {}) }; }
  num(key) { const v = Number(this.cfg[key]); return Number.isFinite(v) ? v : DEFAULTS[key]; }
  get prefix() { return this.bot.config.prefix; }
  allowed(message) {
    const guild = message.guild;
    if (!guild) return !!this.cfg.allow_dms;
    if (!this.bot.serves(guild)) return false;
    const wanted = (this.cfg.channels ?? []).map((c) => String(c).toLowerCase()).filter((c) => c.trim());
    if (!wanted.length) return true;
    const name = String(message.channel?.name ?? "").toLowerCase();
    const id = String(message.channel?.id ?? "").toLowerCase();
    return wanted.some((w) => w === id || name.includes(w));
  }
  /** The IBM Plex fonts and the lab, downloaded once (or a folder on this computer). */
  async assets() {
    if (this.assetsDir) return this.assetsDir;
    const src = String(this.cfg.assets_url || DEFAULT_ASSETS);
    if (!src.startsWith("http")) { this.assetsDir = src; prepareFonts(src); return src; }
    const dest = join(this.data, "assets");
    mkdirSync(dest, { recursive: true });
    for (const name of ASSET_FILES) {
      const path = join(dest, name);
      if (existsSync(path)) continue;
      const r = await (this.bot.fetch ?? fetch)(src.replace(/\/+$/, "") + "/" + name, { headers: { "User-Agent": "vectiq-quantum" }, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`${r.status} for ${name}`);
      const bytes = Buffer.from(await r.arrayBuffer());
      if (bytes.length > 5_000_000) throw new Error(`${name} is too big`);
      writeFileSync(path, bytes);
    }
    this.assetsDir = dest;
    prepareFonts(dest);
    return dest;
  }
  /** shots=, seed=, and "-> format" from the first line. */
  options(head) {
    const opts = {};
    let target = null;
    const m = /->\s*(\w+)/.exec(head);
    if (m) {
      target = TARGET_ALIASES[m[1].toLowerCase()] ?? m[1].toLowerCase();
      if (!(target in FORMATS)) throw new QuantumError(`I can convert to ${Object.keys(FORMATS).join(", ")}.`);
    }
    for (const [, k, v] of head.matchAll(/(shots|seed)\s*=\s*(\d+)/g)) opts[k] = Number(v);
    for (const word of ["text", "both", "picture"]) if (new RegExp(`\\b${word}\\b`, "i").test(head)) opts.output = word;
    return [opts, target];
  }
  /** [circuit, format name, printed output]. Raises QuantumError. */
  circuitFrom(syntax, code) {
    syntax = String(syntax ?? "").toLowerCase();
    const text = String(code).trim();
    try {
      if (["qasm", "openqasm", "qasm3", "qasm2"].includes(syntax) || (!syntax && /OPENQASM|qubit\[|qreg /.test(text))) return [fromQasm(text), "micro QASM", ""];
      if (["py", "python", "qiskit", "microqiskit"].includes(syntax) || (!syntax && /QuantumCircuit|qc\./.test(text))) {
        const run = new Runner({ maxQubits: this.num("max_qubits"), maxGates: this.num("max_gates") }).run(text);
        const qc = run.circuit();
        if (!qc) throw new QuantumError("Your code didn't make a circuit. Start with `qc = QuantumCircuit(2, 2)`.");
        return [qc, "MicroQiskit", run.printed()];
      }
      if (["console", "qconsole"].includes(syntax) || (!syntax && qtext.looksLikeConsole(text))) {
        const [ops, n] = qtext.applyConsole([], 1, text);
        return [qtext.build(ops, n), "console", ""];
      }
      return [qtext.fromText(text), "Q text", ""];
    } catch (e) {
      if (e instanceof SnippetError) throw new QuantumError(e.message);
      if (e instanceof QuantumError) throw e;
      if (e instanceof RangeError || e instanceof TypeError) throw new QuantumError(e.message || e.name);
      throw e;
    }
  }
  convert(qc, target) {
    if (target === "qasm") return qc.qasm();
    if (target === "qasm2") return qasm2(qc.qasm());
    if (target === "python") return qtext.toPython(qc);
    if (target === "q") return qtext.toText(qc);
    return qc.draw();
  }
  checkSize(qc) {
    const limit = this.num("max_qubits");
    if (qc.num_qubits > limit) throw new QuantumError(`${qc.num_qubits} qubits is too many here; the limit is ${limit}.`);
    const gates = qc.data.filter((op) => op[0] !== "barrier").length;
    if (gates > this.num("max_gates")) throw new QuantumError(`That's ${gates} gates; the limit is ${this.num("max_gates")}.`);
  }
  /** [png, the distribution shown, was it measured]. */
  async picture(qc, shots, seed, title) {
    this.checkSize(qc);
    const measured = qc.data.some((op) => op[0] === "measure");
    const bare = new QuantumCircuit(qc.num_qubits);
    bare.data = qc.data.filter((op) => op[0] !== "measure");
    const vector = simulate(bare, 1024, "statevector");
    const dist = measured ? simulate(qc, shots, "counts", seed) : simulate(qc, 1024, "probabilities");
    const chart = measured ? `Measured · ${shots.toLocaleString("en-US")} shots${seed !== null && seed !== undefined ? ` · seed ${seed}` : ""}` : "Probabilities";
    const fontDir = await this.assets().catch((e) => { this.lastError = `assets: ${e.message}`; return null; });
    const png = await renderCard({ qc, dist, state: vector, title, chartTitle: chart, maxSpheres: this.num("max_spheres"), fontDir });
    return [png, dist, measured];
  }
  /** Send one answer in text, picture, or both. */
  async answer(ctx, qc, fmt, printed, opts, title, footerExtra = "") {
    const shots = Math.max(1, Math.min(100000, opts.shots ?? this.num("shots")));
    const seed = opts.seed ?? null;
    const mode = opts.output ?? String(this.cfg.output || "picture");
    if (mode === "text" || mode === "both") {
      try {
        this.checkSize(qc);
      } catch (e) {
        return ctx.send(`❌ ${e.message}`);
      }
      const body = textResults(qc, shots, seed);
      const out = String(printed).trim();
      const blocks = (out ? [["Output", out.slice(0, 1200)]] : []).concat(body);
      await ctx.send({ embed: plain(`⚛️ ${title}`, blocks, ["Quantum", fmt, "qubit 0 is the right-most digit", footerExtra].filter(Boolean).join(" · ")) });
      if (mode === "text") { this.runs++; return; }
      printed = "";
    }
    try {
      const [png, dist] = await this.picture(qc, shots, seed, title);
      this.runs++;
      const total = [...dist.values()].reduce((a, b) => a + b, 0) || 1;
      const top = [...dist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
      const summary = top.map(([k, v]) => `\`${k}\` ${((v / total) * 100).toFixed(1)}%`).join(" · ");
      const card = embed(`⚛️ ${title}`, summary, { footer: ["Quantum", fmt, "qubit 0 is the right-most digit", footerExtra].filter(Boolean).join(" · ") });
      card.image = { url: "attachment://quantum.png" };
      await ctx.send({ embeds: [card], files: [{ attachment: png, name: "quantum.png" }] });
      if (String(printed).trim()) await ctx.send({ embed: plain("🖨️ Your code printed", [["", String(printed).trim().slice(0, 1500)]], "Quantum") });
    } catch (e) {
      if (e instanceof QuantumError) return ctx.send(`❌ ${e.message}`);
      this.lastError = `${e?.name ?? "Error"}: ${e?.message ?? e}`;
      return ctx.send("❌ Something went wrong drawing that circuit.");
    }
  }
  async sendCode(ctx, qc, target) {
    const out = this.convert(qc, target);
    const lang = { qasm: "qasm", qasm2: "qasm", python: "python", q: "", diagram: "" }[target];
    await ctx.send({ embed: plain(`⚛️ ${FORMATS[target]}`, [["", out]], `Quantum · ${this.prefix}qc -> qasm | qasm2 | python | q | diagram`, lang) });
  }
  async console(ctx, text) {
    const key = `${ctx.guild?.id ?? "dm"}|${ctx.author.id}`;
    let [ops, n] = this.saved.get(key);
    const word = text.trim().split(/\s+/)[0].toLowerCase();
    const [opts, target] = this.options(text);
    if (target) return this.sendCode(ctx, qtext.build(ops, n), target);
    if (word === "reset" || word === "clear") {
      this.saved.put(key, [], 1);
      return ctx.send(`✅ Your circuit is empty again. Try \`${this.prefix}qc h 0\`.`);
    }
    if (word === "undo") {
      if (!ops.length) return ctx.send("❌ Nothing to undo.");
      ops = ops.slice(0, -1);
      this.saved.put(key, ops, n);
      return this.answer(ctx, qtext.build(ops, n), "your circuit", "", opts, "Your circuit", "undone");
    }
    if (word === "explain") {
      let gate = (text.split(/\s+/)[1] ?? "").toLowerCase();
      gate = { cnot: "cx", toffoli: "ccx", m: "measure", i: "id" }[gate] ?? gate;
      const info = qtext.INFO[gate];
      return ctx.send(info ? `ℹ️ **${gate}**: ${info}` : `❌ Gates: ${Object.keys(qtext.INFO).sort().join(", ")}`);
    }
    if (word === "help") return ctx.send({ embed: helpText(this) });
    if (["run", "show"].includes(word) || /^(run|show)?\s*((shots|seed)\s*=\s*\d+\s*)*$/.test(text.trim())) {
      if (!ops.length) return ctx.send(`❌ Your circuit is empty. Start with \`${this.prefix}qc h 0\`.`);
      return this.answer(ctx, qtext.build(ops, n), "your circuit", "", opts, "Your circuit");
    }
    let next;
    try {
      next = qtext.applyConsole(ops, n, text);
      const qc = qtext.build(next[0], next[1]);
      this.checkSize(qc);
      this.saved.put(key, next[0], next[1]);
      return this.answer(ctx, qc, "your circuit", "", opts, "Your circuit", `${this.prefix}qc undo · reset · -> qasm`);
    } catch (e) {
      if (e instanceof QuantumError || e instanceof RangeError) return ctx.send(`❌ ${e.message}`);
      throw e;
    }
  }
}

/** An embed whose description holds real code blocks (each fence on its own line, so Vector renders them). */
function plain(title, blocks, footer, lang = "") {
  const parts = [];
  for (const [label, body] of blocks) {
    if (label) parts.push(`**${label}**`);
    parts.push("```" + lang + "\n" + String(body).replace(/```/g, "`\u200b``") + "\n```");
  }
  return embed(title, parts.join("\n"), { footer });
}

/** The circuit as a diagram, the results as text bars, and each qubit's Bloch arrow. */
function textResults(qc, shots, seed) {
  const measured = qc.data.some((op) => op[0] === "measure");
  const bare = new QuantumCircuit(qc.num_qubits);
  bare.data = qc.data.filter((op) => op[0] !== "measure");
  const vector = simulate(bare, 1024, "statevector");
  const dist = measured ? simulate(qc, shots, "counts", seed) : simulate(qc, 1024, "probabilities");
  const label = measured ? `Measured, ${shots.toLocaleString("en-US")} shots${seed !== null && seed !== undefined ? `, seed ${seed}` : ""}` : "Probabilities";
  const total = [...dist.values()].reduce((a, b) => a + b, 0) || 1;
  const all = [...dist.entries()].sort((a, b) => b[1] - a[1]);
  const rows = all.slice(0, 16).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const bars = rows.map(([k, v]) => `${k}  ${"█".repeat(Math.round((v / total) * 16)).padEnd(16)} ${((v / total) * 100).toFixed(1).padStart(5)}%${measured ? `  (${v})` : ""}`).join("\n");
  const more = dist.size > rows.length ? `\n+ ${dist.size - rows.length} more` : "";
  const bl = blochVectors(vector, qc.num_qubits).slice(0, 12).map(([x, y, z], i) => {
    const length = Math.hypot(x, y, z);
    if (length < 0.02) return `q[${i}]  entangled, no arrow`;
    const th = (Math.acos(Math.max(-1, Math.min(1, z / length))) * 180) / Math.PI;
    const ph = Math.hypot(x, y) > 1e-6 ? ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360 : 0;
    const sx = `${x >= 0 ? "+" : ""}${x.toFixed(2)}`, sy = `${y >= 0 ? "+" : ""}${y.toFixed(2)}`, sz = `${z >= 0 ? "+" : ""}${z.toFixed(2)}`;
    return `q[${i}]  x ${sx}  y ${sy}  z ${sz}   θ ${th.toFixed(0).padStart(3)}°  φ ${ph.toFixed(0).padStart(3)}°${length > 0.98 ? "" : `  (length ${length.toFixed(2)})`}`;
  });
  return [["Circuit", qc.draw()], [label, bars + more], ["Bloch arrows (before measurement)", bl.join("\n")]];
}

/** OpenQASM 3 from MicroQiskit to OpenQASM 2. */
export function qasm2(text) {
  return String(text).split("\n").map((line) => {
    line = line.replace("OPENQASM 3.0;", "OPENQASM 2.0;").replace('include "stdgates.inc";', 'include "qelib1.inc";');
    let m = /^qubit\[(\d+)\] (\w+);/.exec(line);
    if (m) line = `qreg ${m[2]}[${m[1]}];`;
    m = /^bit\[(\d+)\] (\w+);/.exec(line);
    if (m) line = `creg ${m[2]}[${m[1]}];`;
    m = /^(\w+\[\d+\]) = measure (\w+\[\d+\]);/.exec(line);
    if (m) line = `measure ${m[2]} -> ${m[1]};`;
    line = line.replace(/^p\(/, "u1(").replace(/^cp\(/, "cu1(");
    return line;
  }).join("\n");
}

function helpText(q) {
  const p = q.prefix, b = "```";
  return embed("⚛️ Quantum circuits",
    `**Step by step:** \`${p}qc h 0\`, \`${p}qc cx 0 1\`, \`${p}qc measure\`, then \`${p}qc run\`. ` +
    `Also \`${p}qc undo\`, \`${p}qc reset\`, \`${p}qc explain h\`.\n\n` +
    `**A whole circuit:** \`${p}qc\` and a code block. Q text:\n` +
    `${b}\nH-X#0-M\nI-X#1-M\n${b}\n` +
    "micro QASM:\n" +
    `${b}qasm\nqubit[2] q;\nh q[0];\ncx q[0], q[1];\n${b}\n` +
    "MicroQiskit:\n" +
    `${b}python\nqc = QuantumCircuit(2, 2)\nqc.h(0)\nqc.cx(0, 1)\nqc.measure_all()\n${b}\n` +
    "**On the first line:** `shots=2000`, `seed=7`, `text` for results as text, " +
    "or `-> qasm`, `-> python`, `-> q`, `-> diagram` to convert.\n" +
    `\`${p}qlab\` opens the full Quantum Web Lab.`,
    { footer: `Quantum · up to ${q.num("max_qubits")} qubits · qubit 0 is the right-most digit, like Qiskit` });
}

function titleOf(code, fallback) {
  for (const line of String(code).trim().split("\n").slice(0, 3)) {
    const m = /^\s*(?:\/\/|#)\s*(.+)/.exec(line);
    if (m && !/^(include|!)/i.test(m[1])) return m[1].trim().slice(0, 60);
  }
  return fallback;
}

export function meta() {
  return { name: "quantum", label: "Quantum", group: "Education", help: "Quantum circuits in chat: Q text, micro QASM or MicroQiskit with IBM-style pictures and Bloch spheres" };
}

export const fields = SETTINGS.map((s) => ({
  path: `quantum.${s.key}`, label: s.label, type: s.type, help: s.help ?? "", options: s.options ?? [], restart: false,
  min: s.min ?? null, max: s.max ?? null,
}));

export default {
  name: "quantum",
  label: "Quantum",
  group: "Education",
  help: "Quantum circuits in chat: Q text, micro QASM or MicroQiskit with IBM-style pictures and Bloch spheres",
  provides: "",
  settings: DEFAULTS,
  fields,
  meta,
  setup(bot, moduleState) {
    bot.quantum = new QuantumState(bot);
    moduleState.quantum = bot.quantum;
    active = bot.quantum;
  },
  teardown(bot, moduleState) {
    moduleState.quantum?.saved.close();
    if (bot.quantum === moduleState.quantum) delete bot.quantum;
  },
  dashboardPage: { label: "Quantum", icon: "⚛️", scope: "bot", owner_only: true },
  dashboardPanel(guild) {
    void guild;
    return { title: "Quantum", refresh: 30, sections: [{ type: "status", items: [{ label: "Circuits run", value: active?.runs ?? 0 }, { label: "Max qubits", value: active?.num("max_qubits") ?? DEFAULTS.max_qubits }] }] };
  },
  commands: [
    {
      name: "qc",
      aliases: ["quantum"],
      help: "Quantum circuits: !qc with a code block, or !qc h 0 / cx 0 1 / run",
      args: ["text:rest?="],
      async run(ctx, text = "") {
        const q = state(ctx.bot);
        if (!q.allowed(ctx.message)) return ctx.send("❌ You are not allowed to use this command here.");
        text = String(text ?? "");
        if (!text.trim()) return ctx.send({ embed: helpText(q) });
        try {
          const head = text.split("\n", 1)[0];
          const m = FENCE.exec(text);
          if (m) {
            const [opts, target] = q.options(head.trimStart().startsWith("```") ? "" : head);
            const [qc, fmt, printed] = q.circuitFrom(m[1], m[2]);
            if (target) return q.sendCode(ctx, qc, target);
            return q.answer(ctx, qc, fmt, printed, opts, titleOf(m[2], "Quantum circuit"));
          }
          return await q.console(ctx, text);
        } catch (e) {
          if (e instanceof QuantumError) return ctx.send(`❌ ${e.message}`);
          throw e;
        }
      },
    },
    {
      name: "qlab",
      aliases: ["quantumlab"],
      help: "The Quantum Web Lab as a mini app",
      async run(ctx) {
        const q = state(ctx.bot);
        if (!q.allowed(ctx.message)) return ctx.send("❌ You are not allowed to use this command here.");
        let path;
        try {
          path = join(await q.assets(), "quantum-web-lab.xdc");
        } catch (e) {
          q.lastError = `assets: ${e.message}`;
          return ctx.send("❌ I couldn't get the lab. An owner can check the Quantum settings.");
        }
        if (!existsSync(path)) return ctx.send("❌ I couldn't get the lab. An owner can check the Quantum settings.");
        const e = embed("⚛️ Quantum Web Lab", "Tap to open: a composer with a Bloch sphere, code in MicroQiskit, micro QASM and Q text, a console and challenges. Works offline.", { footer: "Quantum · the lab runs on your phone, nothing is sent anywhere" });
        await ctx.send({ embeds: [e], files: [{ attachment: readFileSync(path), name: "quantum-web-lab.xdc" }] });
      },
    },
  ],
};

export { angleText };
