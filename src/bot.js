// The bot: a vector-sdk-js Client plus config, database, stores and switchable modules. Mirrors app.py.
import { EventEmitter } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "vector-sdk-js";
import { BUILTINS, GROUPS } from "./registry.js";
import { Stores } from "./stores/index.js";
import { CheckFailure, CommandError, Context, checkCommand, parseArgs, signature } from "./commands.js";
import { embed, nameOf } from "./utils/embeds.js";
import { Library } from "./jsonmods/market.js";
import { build as buildJson } from "./jsonmods/runtime.js";

const log = (...a) => console.log(new Date().toISOString(), "vectiq", ...a);

export class Vectiq extends EventEmitter {
  /** @param {import("./config.js").Config} config @param {import("./db/database.js").Database} db */
  constructor(config, db, { client } = {}) {
    super();
    this.config = config;
    this.db = db;
    this.stores = new Stores(db);
    this.config.applyOverrides(this.stores.overrides.all());
    this.client = client ?? new Client({ dataDir: config.dataDir, webhookBaseUrl: config.get("webhooks.server.base_url") || undefined });
    this.registry = [...BUILTINS.map((m) => ({ ...m, source: "built-in", builtin: true }))];
    this.loaded = new Map(); // name -> { def, commands: Map }
    this.problems = {}; // name -> why it is on but not running
    this.checks = []; // async (ctx) => void; throw CheckFailure to stop a command (discord.py's bot checks)
    this.pluginProblems = {}; // folder -> why it couldn't load
    this.library = new Library(config.dataDir);
    for (const m of this.library.all()) this.registerJson(m);
    this.client.on("messageCreate", (m) => this.onMessage(m).catch((e) => log("message handler failed:", e)));
    for (const ev of ["guildMemberAdd", "guildMemberRemove", "messageReactionAdd", "messageReactionRemove", "interactionCreate", "guildCreate"]) {
      this.client.on(ev, (...a) => this.dispatchEvent(ev, ...a));
    }
    this.client.on("error", (e) => log("client error:", e?.message ?? e));
  }

  // ---- lifecycle -------------------------------------------------------------------------------------------------

  async start(nsec) {
    this.scanPlugins();
    const ready = new Promise((r) => this.client.once("clientReady", r));
    await this.client.login(nsec || undefined);
    await ready;
    log(`logged in as ${this.client.user.id}`);
    for (const url of (process.env.VECTIQ_INVITE_URLS ?? "").split(/[\s,]+/).filter(Boolean)) {
      await this.client._native().call("join", { invite_url: url }, null).catch((e) => log(`couldn't join ${url}: ${e.message}`));
    }
    return this.applySettings();
  }

  async stop() {
    for (const name of [...this.loaded.keys()]) await this.unloadModule(name);
    await this.client.destroy();
  }

  // ---- modules ---------------------------------------------------------------------------------------------------

  module(name) {
    return this.registry.find((m) => m.name === name) ?? null;
  }
  slotOf(m) {
    return m.provides || m.name;
  }
  sameSlot(name) {
    const m = this.module(name);
    return m ? this.registry.filter((x) => x.name !== name && this.slotOf(x) === this.slotOf(m)) : [];
  }
  isOn(name) {
    const m = this.module(name);
    return !!m && (m.always || this.config.enabled(name));
  }

  /** A JSON module from the marketplace or a file: data only (commands, autoresponders, timers). */
  registerJson(module) {
    const entry = { name: module.id, label: module.name ?? module.id, group: module.group ?? "Community", help: module.summary ?? "", default: false, provides: module.provides ?? "", ported: true, json: module, version: module.release ?? "", author: module.author ?? "", source: `marketplace (${this.library.source(module.id)?.source ?? "file"})`, builtin: false };
    const at = this.registry.findIndex((m) => m.name === module.id);
    if (at >= 0) this.registry[at] = entry;
    else this.registry.push(entry);
    return entry;
  }

  /** Folder plugins: modules/<name>/index.js (an ES module) next to config.yaml or in the data folder. */
  scanPlugins() {
    const found = [];
    for (const dir of [join(dirname(this.config.path), "modules"), join(this.config.dataDir, "modules")]) {
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        const file = join(dir, name, "index.js");
        if (!existsSync(file) || this.module(name)) continue;
        this.registry.push({ name, label: name, group: "Community", help: "", default: false, provides: "", ported: true, file, source: `folder ${join(dir, name)}`, builtin: false });
        found.push(name);
      }
    }
    return found;
  }

  async importModule(m, fresh = false) {
    const url = m.file ? pathToFileURL(m.file).href : new URL(`./modules/${m.path ?? `${m.name}.js`}`, import.meta.url).href;
    const mod = await import(fresh ? `${url}?v=${Date.now()}` : url);
    const def = mod.default ?? mod.MODULE;
    if (!def?.commands && !def?.events && !def?.setup) throw new Error("it doesn't export a module (export default { commands, events, setup })");
    if (!m.builtin) Object.assign(m, { label: def.label ?? m.label, group: def.group ?? m.group, help: def.help ?? "", provides: def.provides ?? "", version: def.version ?? "", author: def.author ?? "" });
    return def;
  }

  async loadModule(name, fresh = false) {
    const m = this.module(name);
    if (!m.ported) throw new Error("it isn't in vectiq-js yet (see PORTING.md); the Python and Rust bots have it");
    const def = m.json ? buildJson(this, m.json) : await this.importModule(m, fresh);
    const commands = new Map();
    for (const c of def.commands ?? []) for (const key of [c.name, ...(c.aliases ?? [])]) commands.set(key, c);
    const entry = { def, commands, state: {} };
    this.loaded.set(name, entry);
    await def.setup?.(this, entry.state);
    log(`module ${name} on`);
  }

  async unloadModule(name) {
    const entry = this.loaded.get(name);
    if (!entry) return;
    this.loaded.delete(name);
    await entry.def.teardown?.(this, entry.state);
    log(`module ${name} off`);
  }

  async reloadModule(name) {
    await this.unloadModule(name);
    await this.loadModule(name, true);
  }

  /** Load what should be on and unload what shouldn't. Returns {loaded, unloaded, problems}. */
  async applySettings() {
    const r = { loaded: [], unloaded: [], problems: [] };
    for (const m of this.registry) {
      const want = this.isOn(m.name);
      if (want && !this.loaded.has(m.name)) {
        try {
          await this.loadModule(m.name);
          delete this.problems[m.name];
          r.loaded.push(m.name);
        } catch (e) {
          this.problems[m.name] = e.message;
          r.problems.push(m.name);
        }
      } else if (!want) {
        delete this.problems[m.name];
        if (this.loaded.has(m.name)) {
          await this.unloadModule(m.name);
          r.unloaded.push(m.name);
        }
      }
    }
    return r;
  }

  /** Switch a module from a command, kept like a dashboard change. Switching one on swaps out its slot rivals. */
  async setModule(name, on, by) {
    const changes = { [name]: on };
    if (on) for (const x of this.sameSlot(name)) if (this.config.enabled(x.name)) changes[x.name] = false;
    const merged = { ...this.config.overrides };
    for (const [mod, value] of Object.entries(changes)) {
      const path = `modules.${mod}`;
      if (value === !!this.config.fromFile(path, false)) {
        delete merged[path];
        this.stores.overrides.clear(path);
      } else {
        merged[path] = value;
        this.stores.overrides.set(path, value, by);
      }
    }
    this.config.applyOverrides(merged);
    return this.applySettings();
  }

  // ---- events and commands -----------------------------------------------------------------------------------------

  async dispatchEvent(event, ...args) {
    for (const [name, { def, state }] of this.loaded) {
      const fn = def.events?.[event];
      if (!fn) continue;
      try {
        await fn(this, ...args, state);
      } catch (e) {
        log(`${name} ${event} listener failed:`, e?.message ?? e);
      }
    }
  }

  /** Every command of the modules that are on: [qualifiedName, module]. */
  walkCommands() {
    const out = [];
    for (const [module, { def }] of this.loaded) {
      for (const c of def.commands ?? []) {
        out.push([c.name, module]);
        for (const s of c.subcommands ?? []) out.push([`${c.name} ${s.name}`, module]);
      }
    }
    return out;
  }

  findCommand(word) {
    for (const [module, { commands, def }] of this.loaded) {
      const c = commands.get(word);
      if (c) return { cmd: c, module, def };
    }
    return null;
  }

  async onMessage(message) {
    if (message.author?.id === this.client.user?.id) return;
    await this.dispatchEvent("messageCreate", message);
    if (message.author?.bot) return;
    const prefix = this.config.prefix;
    const content = message.content ?? "";
    if (!content.startsWith(prefix)) return;
    if (message.guild && !this.serves(message.guild)) return;
    const body = content.slice(prefix.length);
    const word = /^\S+/.exec(body)?.[0]?.toLowerCase();
    if (!word) return;
    let rest = body.slice(word.length).trimStart();
    const found = this.findCommand(word) ?? (word === "help" ? { cmd: HELP, def: {} } : null);
    if (!found) return;
    let { cmd } = found;
    const ctx = new Context(this, message, prefix, word);
    try {
      await found.def.check?.(ctx);
      if (cmd.subcommands) {
        const sub = /^\S+/.exec(rest)?.[0]?.toLowerCase();
        const child = sub && cmd.subcommands.find((s) => s.name === sub || s.aliases?.includes(sub));
        if (child) {
          checkCommand(ctx, cmd);
          cmd = { ...child, qualifiedName: `${cmd.name} ${child.name}`, root: cmd.name };
          rest = rest.slice(sub.length).trimStart();
        }
      }
      ctx.command = cmd;
      ctx.module = found.module ? this.module(found.module) : null;
      checkCommand(ctx, cmd);
      for (const check of this.checks) await check(ctx);
      const values = await parseArgs(ctx, cmd, rest);
      await cmd.run(ctx, ...values);
    } catch (e) {
      await this.onCommandError(ctx, e);
    }
  }

  /** The same replies as app.py's on_command_error. */
  async onCommandError(ctx, error) {
    if (error instanceof CheckFailure) return ctx.send(`❌ ${error.message || "You can not do that."}`).catch(() => {});
    if (error instanceof CommandError) {
      const cmd = ctx.command;
      const usage = `${ctx.prefix}${cmd?.qualifiedName ?? cmd?.name ?? ctx.invokedWith} ${cmd ? signature(cmd) : ""}`.trim();
      return ctx.send(`❌ ${error.message}\nUsage: \`${usage}\``).catch(() => {});
    }
    log(`command ${ctx.command?.name ?? ctx.invokedWith} failed:`, error);
    return ctx.send("❌ Something went wrong. It has been logged.").catch(() => {});
  }

  // ---- helpers modules share (app.py) ------------------------------------------------------------------------------

  isOwner(user) {
    return this.config.owners.includes(String(user?.id ?? user));
  }
  /** Is this community in scope (`communities` in config.yaml; empty = all)? */
  serves(guild) {
    const wanted = (this.config.get("communities", []) ?? []).map((c) => String(c).toLowerCase());
    if (!wanted.length || !guild) return true;
    return wanted.includes(String(guild.id).toLowerCase()) || wanted.includes(String(guild.name ?? "").toLowerCase());
  }
  findChannel(guild, ref) {
    const r = String(ref ?? "").trim().replace(/^#/, "");
    if (!r || !guild) return null;
    for (const ch of guild.channels.cache.values()) if (ch.id === r || ch.name?.toLowerCase() === r.toLowerCase()) return ch;
    return null;
  }
  findRole(guild, ref) {
    const r = String(ref ?? "").trim().replace(/^@/, "");
    for (const role of guild.roles.cache.values()) if (role.id === r || role.name?.toLowerCase() === r.toLowerCase()) return role;
    return null;
  }
  async ensureRole(guild, name) {
    return this.findRole(guild, name) ?? guild.roles.create({ name });
  }
  async findMember(guild, raw) {
    if (!guild) return null;
    const id = /^<@!?([^>]+)>$/.exec(raw)?.[1] ?? raw;
    const cached = guild.members.resolve(id);
    if (cached) return cached;
    const lower = raw.toLowerCase();
    for (const m of guild.members.cache.values()) if (m.displayName?.toLowerCase() === lower || m.user?.username?.toLowerCase() === lower) return m;
    if (id.startsWith("npub1")) return guild.members.fetch(id).catch(() => null);
    return null;
  }
  /** Announce something that happened (webhook hooks subscribe to `kind` in the Python bot). */
  emitEvent(guild, kind, title, text = "") {
    this.emit("vectiq_event", guild, kind, title, text);
  }
  async logTo(guild, ref, title, text = "") {
    const ch = this.findChannel(guild, ref);
    if (ch) await ch.send({ embeds: [embed(title, text)] }).catch((e) => log("log channel send failed:", e.message));
  }
}

/** help [command]: every command of every module that is on, or one command's usage. */
const HELP = {
  name: "help",
  help: "Show this message",
  args: ["command:rest?"],
  async run(ctx, what) {
    const bot = ctx.bot;
    if (what) {
      const f = bot.findCommand(what.toLowerCase().split(/\s+/)[0]);
      if (!f) return ctx.send(`No command called "${what}" found.`);
      const c = f.cmd;
      const subs = c.subcommands ? "\n\n" + c.subcommands.map((s) => `\`${ctx.prefix}${c.name} ${s.name} ${signature(s)}\`: ${s.help ?? ""}`).join("\n") : "";
      return ctx.send({ embed: embed(`${ctx.prefix}${c.name} ${signature(c)}`.trim(), (c.help ?? "") + (c.aliases?.length ? `\n\nAliases: ${c.aliases.join(", ")}` : "") + subs) });
    }
    const parts = [];
    for (const g of GROUPS) {
      for (const m of bot.registry.filter((x) => x.group === g && bot.loaded.has(x.name))) {
        const cmds = [...new Set(bot.loaded.get(m.name).commands.values())].map((c) => `\`${c.name}\``);
        if (cmds.length) parts.push(`**${m.label}**\n${cmds.join(" ")}`);
      }
    }
    return ctx.send({ embed: embed("Help", parts.join("\n\n"), { footer: `Type ${ctx.prefix}help command for more info on a command.` }) });
  },
};

export { nameOf };
