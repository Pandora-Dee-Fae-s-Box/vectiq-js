// Rust modules/market/piston.rs, Python marketplace `piston` (engineer-man/piston-bot, MIT): `!run python` and a
// code block runs it on a Piston server and answers with the output. Edit your message and the answer updates;
// delete it and the answer goes too. Everything is in memory; nothing is stored.
import { embed } from "../../../utils/embeds.js";
import { MAX_SOURCE, RunError, addBoilerplate, formatOutput, parse } from "./parse.js";

const ID = "piston";
let moduleBot = null; // the dashboard's panel call has no bot argument; setup remembers it
const DEFAULT_URL = "https://emkc.org/api/v2/piston";
const WHITELIST_HINT = "Piston's public server only runs code for whitelisted bots since February 2026. An owner can " +
  "run their own Piston (one Docker command, see the module page) and set its address under Run code → Piston server, " +
  "or put a whitelisted key in .env.";
const MAX_OUTPUT_CHARS = 1800;
const LANGUAGES_TTL = 6 * 3600_000;
const log = (...a) => console.log(new Date().toISOString(), "piston", ...a);
const field = (key, label, type, help = "", { options = [], min = null, max = null, restart = false } = {}) =>
  ({ path: `${ID}.${key}`, label, type, help, options, restart, min, max });

export const DEFAULTS = {
  piston_url: DEFAULT_URL, api_key_env: "PISTON_API_KEY", channels: [], allow_dms: true, edit_to_rerun: true,
  runs_per_minute: 6, max_lines: 30, run_timeout_ms: 3000, compile_timeout_ms: 10000, request_timeout: 30,
};

/** The module's dashboard listing: name, label, help, group, slot and its settings. */
export function meta() {
  return {
    name: ID, label: "Run code", group: "Utility", slot: ID,
    help: "!run code in 80+ languages right in chat, on a Piston server. Edit your message to run it again.",
    fields: [
      field("piston_url", "Piston server", "text", "Your own Piston, like http://localhost:2000/api/v2/piston. The public one needs a whitelisted key."),
      field("api_key_env", "Key variable in .env", "text", "Only needed for a server that asks for a key"),
      field("channels", "Only in these channels", "list", "Channel names or ids. Empty means everywhere."),
      field("allow_dms", "Also in DMs", "bool"),
      field("edit_to_rerun", "Edit a message to run it again", "bool"),
      field("runs_per_minute", "Runs per person per minute", "int", "", { min: 0, max: 120 }),
      field("max_lines", "Lines of output shown", "int", "", { min: 5, max: 80 }),
      field("run_timeout_ms", "Run time limit (ms)", "int", "", { min: 500, max: 60000 }),
      field("compile_timeout_ms", "Compile time limit (ms)", "int", "", { min: 1000, max: 60000 }),
      field("request_timeout", "Seconds to wait for the server", "int", "", { min: 5, max: 300 }),
    ],
  };
}

const versionKey = (v) => String(v ?? "0").split(/[.\-+]/).map((p) => (/^\d+$/.test(p) ? Number(p) : 0));
const newerVersion = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
};

export class Piston {
  constructor(bot) {
    this.bot = bot;
    this.languages = new Map(); // alias -> language
    this.versions = new Map(); // language -> newest version
    this.loadedAt = 0;
    this.last = new Map(); // user -> { input, chat, output }
    this.recent = new Map(); // user -> [ms]
    this.runs = 0;
    this.lastError = "";
  }

  get cfg() {
    return { ...DEFAULTS, ...(this.bot.config.get(ID, {}) ?? {}) };
  }
  num(key, dflt) {
    const n = Number(this.cfg[key]);
    return Number.isFinite(n) ? n : dflt;
  }
  get prefix() {
    return this.bot.config.prefix;
  }
  get url() {
    return String(this.cfg.piston_url || DEFAULT_URL).replace(/\/+$/, "");
  }

  /** Who may use it here: DMs, communities the bot serves, and the configured channels. */
  allowed(message) {
    const guild = message?.guild ?? null;
    if (!guild) return !!this.cfg.allow_dms;
    if (!this.bot.serves(guild)) return false;
    const wanted = (this.cfg.channels ?? []).map((c) => String(c).toLowerCase()).filter((c) => c.trim());
    if (!wanted.length) return true;
    const name = String(message.channel?.name ?? "").toLowerCase();
    const cid = String(message.channel?.id ?? "").toLowerCase();
    return wanted.some((w) => w === cid || name.includes(w));
  }

  /** A request to Piston. Throws RunError with a message for people. */
  async call(path, body) {
    const headers = { "User-Agent": "vectiq-piston", "Content-Type": "application/json" };
    const env = String(this.cfg.api_key_env || "PISTON_API_KEY");
    const key = process.env[env] ?? "";
    if (key) headers.Authorization = key;
    let r;
    try {
      r = await (this.bot.fetch ?? fetch)(this.url + path, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(Math.max(1, this.num("request_timeout", 30)) * 1000),
      });
    } catch (e) {
      this.lastError = String(e?.message ?? e);
      throw new RunError("I couldn't reach the code runner. An owner can check Run code → Piston server.");
    }
    const text = await r.text().catch(() => "");
    if (r.status >= 400) {
      let msg = "";
      try {
        msg = String(JSON.parse(text)?.message ?? "");
      } catch { /* not JSON */ }
      this.lastError = `HTTP ${r.status}: ${msg}`;
      if (msg.toLowerCase().includes("whitelist")) throw new RunError(WHITELIST_HINT);
      throw new RunError(`The code runner said no (HTTP ${r.status})${msg ? `: ${msg.slice(0, 200)}` : ""}.`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new RunError("The code runner sent something I can't read.");
    }
  }

  async loadLanguages(force = false) {
    if (this.languages.size && !force && this.loadedAt && Date.now() - this.loadedAt < LANGUAGES_TTL) return;
    const runtimes = await this.call("/runtimes");
    const langs = new Map();
    const vers = new Map();
    for (const rt of Array.isArray(runtimes) ? runtimes : []) {
      const lang = String(rt?.language ?? "");
      if (!lang) continue;
      const v = String(rt?.version ?? "");
      if (!vers.has(lang) || newerVersion(versionKey(v), versionKey(vers.get(lang)))) vers.set(lang, v);
      langs.set(lang, lang);
      for (const alias of rt?.aliases ?? []) if (alias) langs.set(String(alias), lang);
    }
    this.languages = langs;
    this.versions = vers;
    this.loadedAt = Date.now();
  }

  /** Seconds to wait, or 0. */
  limited(user) {
    const per = this.num("runs_per_minute", 6);
    const now = Date.now();
    const recent = (this.recent.get(user) ?? []).filter((t) => now - t < 60_000);
    if (per > 0 && recent.length >= per) {
      this.recent.set(user, recent);
      return 60 - (now - recent[0]) / 1000;
    }
    recent.push(now);
    this.recent.set(user, recent);
    return 0;
  }

  /** Run what `text` describes; the answer as an embed. Throws RunError. */
  async execute(text, attachment = null) {
    const job = parse(text, attachment);
    await this.loadLanguages();
    const language = this.languages.get(job.language);
    if (!language) {
      const head = [...job.language].slice(0, 2).join("");
      const close = [...this.languages.keys()].filter((a) => a.startsWith(head)).sort().slice(0, 6);
      const hint = close.length ? ` Did you mean ${close.map((c) => `\`${c}\``).join(", ")}?` : "";
      throw new RunError(`I don't know **${[...job.language].slice(0, 40).join("")}**.${hint} \`${this.prefix}langs\` lists them all.`);
    }
    const version = this.versions.get(language) ?? "";
    const body = {
      language, version, files: [{ content: addBoilerplate(language, job.source) }], args: job.args, stdin: job.stdin,
      run_timeout: Math.trunc(this.num("run_timeout_ms", 3000)), compile_timeout: Math.trunc(this.num("compile_timeout_ms", 10000)),
    };
    const started = performance.now();
    const result = await this.call("/execute", body);
    const took = (performance.now() - started) / 1000;
    this.runs += 1;
    const [kind, output] = formatOutput(result, Math.max(1, Math.trunc(this.num("max_lines", 30))), MAX_OUTPUT_CHARS);
    const run = result?.run ?? {};
    const title = kind === "stderr" ? `⚠️ ${language} ${version} · errors`
      : kind === "compile" ? `⚠️ ${language} ${version} · didn't compile`
        : `▶️ ${language} ${version}`;
    const description = output ? `\`\`\`${job.outputSyntax}\n${output}\n\`\`\`` : "*Ran without any output.*";
    const status = run.signal ? `killed (${run.signal})` : run.code !== null && run.code !== undefined ? `exit ${run.code}` : "no exit code";
    return embed(title, description, { footer: `Run code · ${status} · ${took.toFixed(2)}s · edit your message to run it again` });
  }

  /** Text after !run, and a source file when one is attached. */
  async sourceFrom(message) {
    const text = String(message?.content ?? "").replace(/^\s*\S+run\b/, "");
    const files = message?.attachments ? [...message.attachments.values()] : [];
    if (files.length) {
      const a = files[0];
      if (Number(a.size ?? 0) > MAX_SOURCE) throw new RunError("That file is too big (the limit is 64 KB).");
      const name = String(a.name ?? a.filename ?? "");
      let body;
      try {
        body = new TextDecoder("utf-8", { fatal: true }).decode(await a.read());
      } catch {
        throw new RunError("That file isn't text.");
      }
      return [text, [name, body]];
    }
    if (!text.includes("```") && message?.reference?.messageId) {
      const target = message.channel?.messages?.fetch
        ? await message.channel.messages.fetch(message.reference.messageId).catch(() => null)
        : null;
      if (target?.content?.includes("```")) {
        const lang = text.trim().split("\n")[0];
        const block = target.content.slice(target.content.indexOf("```"));
        return [`${lang}\n${block}`, null];
      }
    }
    return [text, null];
  }

  howto() {
    const p = this.prefix;
    return embed("▶️ Run code",
      `Write \`${p}run\` and the language, then your code in a code block:\n${p}run python\n\\\`\\\`\\\`\nprint('hello')\n\\\`\\\`\\\`\n` +
      "Lines between the command and the block are command-line arguments (one per line); lines after the block are " +
      `standard input. You can also attach a source file, or reply \`${p}run\` to a message that has a code block.`,
      { footer: `Run code · ${p}langs lists the languages · edit to rerun · ${p}rundel removes your last answer` });
  }

  /** The embed or text to answer a message with. */
  async answer(message) {
    let text, attachment;
    try {
      [text, attachment] = await this.sourceFrom(message);
    } catch (e) {
      if (e instanceof RunError) return `❌ ${e.message}`;
      throw e;
    }
    if (!text.trim() && attachment === null) return this.howto();
    const wait = this.limited(String(message.author?.id ?? ""));
    if (wait > 0) return `⏳ That's a lot of runs. Try again in ${Math.trunc(wait) + 1}s.`;
    try {
      return await this.execute(text, attachment);
    } catch (e) {
      if (e instanceof RunError) return `❌ ${e.message}`;
      throw e;
    }
  }

  /** An edited !run message runs again and its answer is updated in place. */
  async onEdit(after) {
    if (!this.cfg.edit_to_rerun || after?.author?.bot) return;
    const user = String(after.author?.id ?? "");
    const entry = this.last.get(user);
    if (!entry || entry.input !== String(after.id) || !this.allowed(after)) return;
    const body = String(after.content ?? "").trimStart();
    const p = this.prefix;
    if (!body.startsWith(p)) return;
    const rest = body.slice(p.length);
    if (!/^run(?![\p{L}\p{N}])/u.test(rest)) return;
    const out = await this.answer(after);
    const payload = typeof out === "string" ? { content: out } : { embeds: [out] };
    try {
      await entry.output.edit(payload);
    } catch (e) {
      log("couldn't edit the answer:", e?.message);
      const sent = typeof out === "string" ? await after.reply(out) : await after.reply({ embeds: [out] });
      entry.output = sent;
    }
  }

  /** Deleting the !run message deletes its answer too. */
  async onDelete(message) {
    const id = String(message?.id ?? "");
    for (const [user, entry] of [...this.last]) {
      if (entry.input !== id) continue;
      this.last.delete(user);
      await entry.output?.delete?.().catch(() => {});
    }
  }

  dashboardPanel() {
    const items = [
      { label: "Piston server", value: this.url },
      { label: "Languages", value: this.versions.size || "not loaded yet" },
      { label: "Runs since start", value: this.runs },
    ];
    const sections = [{ type: "status", items }];
    if (this.lastError) sections.push({ type: "text", text: `Last problem: ${this.lastError}` });
    if (this.url === DEFAULT_URL) sections.push({ type: "text", text: WHITELIST_HINT });
    return { title: "Run code", refresh: 30, sections };
  }
}

export const pistonOf = (bot) => (bot.piston ??= new Piston(bot));

/** ctx.send with an embed or plain text, the way the Python cog replies. */
const say = (ctx, out) => (typeof out === "string" ? ctx.send(out) : ctx.send({ embed: out }));

export default {
  name: ID,
  ...meta(),
  fields: meta().fields,
  dashboardPage: { label: "Run code", icon: "▶️", scope: "bot", owner_only: true },
  dashboardPanel(guild) {
    void guild;
    return moduleBot ? pistonOf(moduleBot).dashboardPanel() : { title: "Run code", refresh: 30, sections: [] };
  },
  events: {},
  setup(bot, state) {
    moduleBot = bot;
    const piston = pistonOf(bot);
    state.onUpdate = (_before, after) => void piston.onEdit(after).catch((e) => log("edit handler failed:", e?.message));
    state.onDelete = (message) => void piston.onDelete(message).catch((e) => log("delete handler failed:", e?.message));
    bot.client?.on?.("messageUpdate", state.onUpdate);
    bot.client?.on?.("messageDelete", state.onDelete);
  },
  teardown(bot, state) {
    if (state.onUpdate) bot.client?.removeListener?.("messageUpdate", state.onUpdate);
    if (state.onDelete) bot.client?.removeListener?.("messageDelete", state.onDelete);
  },
  commands: [
    {
      name: "run", help: "Run code: !run <language> then a code block", args: ["code:rest?"],
      async run(ctx) {
        const piston = pistonOf(ctx.bot);
        if (!piston.allowed(ctx.message)) return;
        const out = await piston.answer(ctx.message);
        const sent = await say(ctx, out);
        if (sent) piston.last.set(String(ctx.author.id), { input: String(ctx.message.id), chat: String(ctx.channel.id), output: sent });
      },
    },
    {
      name: "langs", aliases: ["languages"], help: "Languages !run knows",
      async run(ctx) {
        const piston = pistonOf(ctx.bot);
        if (!piston.allowed(ctx.message)) return;
        try {
          await piston.loadLanguages();
        } catch (e) {
          if (e instanceof RunError) return ctx.send(`❌ ${e.message}`);
          throw e;
        }
        const names = [...piston.versions.keys()].sort();
        const description = names.join(", ").slice(0, 3900);
        await ctx.send({ embed: embed(`▶️ ${names.length} languages`, description, { footer: `Run code · aliases work too, like py, js, ts, c++ · ${piston.prefix}run <language>` }) });
      },
    },
    {
      name: "rundel", aliases: ["del"], help: "Delete your last !run answer",
      async run(ctx) {
        const piston = pistonOf(ctx.bot);
        if (!piston.allowed(ctx.message)) return;
        const entry = piston.last.get(String(ctx.author.id));
        if (!entry) return ctx.send("❌ Nothing of yours to delete.");
        piston.last.delete(String(ctx.author.id));
        try {
          await entry.output.delete();
          await ctx.message.react?.("✅");
        } catch {
          await ctx.send("❌ I couldn't delete it.");
        }
      },
    },
  ],
};
