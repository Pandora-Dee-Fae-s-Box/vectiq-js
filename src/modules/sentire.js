// cogs/sentire.py: Vectiq runs the Sentire moderation bot (VectorPrivacy/Sentire) beside itself and manages it.
// It writes sentinel.toml from Vectiq's settings, starts and supervises the binary, invites it and gives it a role.
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { embed, fail, ok } from "../utils/embeds.js";
import { DEFAULTS, NSEC_ENV, build, deepMerge, problems, write } from "./sentire/config.js";
import { findBinary, home, identity } from "./sentire/install.js";
import { Sidecar } from "./sentire/process.js";
import { applyRole, inviteAndGrant, memberOf, permissions } from "./sentire/roles.js";

const log = (...a) => console.log("[sentire]", ...a);
let activeInstance = null; // the dashboard's panel call has no bot argument; setup remembers the instance

export function ago(seconds) {
  const s = Math.trunc(seconds);
  if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

const expand = (p) => (String(p).startsWith("~") ? join(homedir(), String(p).slice(1)) : String(p));

export class Sentire {
  constructor(bot) {
    this.bot = bot;
    this.sidecar = null;
    this.note = "starting…";
    this.building = false;
    this.notes = []; // what Vectiq did while Sentire wasn't running
  }

  get cfg() {
    return deepMerge(DEFAULTS, this.bot.config.get("sentire", {}) ?? {});
  }
  get dir() {
    return home(this.bot.config.dataDir);
  }

  /** Community ids for sentinel.toml: the configured ones, or every community Vectiq serves. */
  communities() {
    const wanted = (this.cfg.communities ?? []).map((x) => String(x).toLowerCase());
    const out = [];
    for (const g of this.bot.client.guilds.cache.values()) {
      if (!this.bot.serves(g)) continue;
      if (!wanted.length || wanted.includes(String(g.id).toLowerCase()) || wanted.includes(String(g.name).toLowerCase())) out.push(String(g.id));
    }
    return out.length ? out : ["*"];
  }

  modChannel() {
    const ref = this.cfg.mod_channel || this.bot.config.get("moderation.log_channel", "");
    if (!ref) return "";
    for (const g of this.bot.client.guilds.cache.values()) {
      const ch = this.bot.findChannel(g, ref);
      if (ch) return ch.name;
    }
    return String(ref);
  }

  configPath() {
    const own = this.cfg.config_file;
    return own ? resolve(expand(own)) : join(this.dir, "sentinel.toml");
  }

  writeConfig() {
    if (this.cfg.config_file) return false;
    return write(this.configPath(), build(this.cfg, { communities: this.communities(), modChannel: this.modChannel() }));
  }

  ready() {
    try {
      return !!this.bot.client?.isReady?.();
    } catch {
      return false;
    }
  }

  /** Start when the client is ready (or now, if it already is). Tests never become ready, so nothing spawns. */
  watch() {
    const boot = () => this.boot().catch((e) => log("boot failed:", e?.message ?? e));
    if (this.ready()) boot();
    else this.bot.client?.once?.("clientReady", boot);
    this.readyListener = boot;
  }

  async boot() {
    if (this.sidecar?.running) return;
    const binary = findBinary(this.cfg.binary, this.bot.config.dataDir);
    if (!binary) {
      this.note = "Sentire isn't installed yet. Run `vectiq --install-sentire` on the bot's computer, or download a Sentire binary and set `sentire.binary`.";
      log(this.note);
      return;
    }
    const bad = problems(this.cfg);
    if (bad.length) {
      this.note = bad.join("; ");
      log(`settings refused: ${this.note}`);
      return;
    }
    let nsec;
    try {
      nsec = identity(this.bot.config.dataDir);
    } catch (e) {
      this.note = `couldn't make Sentire's identity: ${e.message}`;
      log(this.note);
      return;
    }
    this.writeConfig();
    this.sidecar = new Sidecar(binary, this.configPath(), { [NSEC_ENV]: nsec, HOME: this.dir }, { keep: Number(this.cfg.log_lines) });
    this.sidecar.start();
    this.note = "";
  }

  status() {
    const sc = this.sidecar;
    const c = this.cfg;
    return {
      running: !!sc?.running, npub: sc?.npub ?? "", pid: sc?.running ? sc.proc?.pid ?? null : null,
      uptime: sc ? sc.uptime() : 0, restarts: sc?.restarts ?? 0, error: (sc?.lastError || "") || this.note,
      building: this.building, binary: findBinary(c.binary, this.bot.config.dataDir) ?? "",
      config: this.configPath(), ownConfig: !!c.config_file,
      armed: Object.entries(c.arm).filter(([, v]) => v).map(([k]) => k),
      communities: this.communities(), vision: !!c.vision.enabled, log: sc ? [...sc.lines] : [...this.notes],
    };
  }

  perms() {
    const arm = this.cfg.arm;
    return permissions(arm.delete || arm.warn, arm.kick || arm.raid, arm.ban || (arm.raid && this.cfg.raid.response === "ban"));
  }

  async invite(guild) {
    const sc = this.sidecar;
    if (!sc?.npub) throw new Error("Sentire isn't running yet, so I don't know its Vector ID");
    await inviteAndGrant(guild, sc.npub, this.cfg.name || "Sentire", this.perms());
    if (this.cfg.communities.length && !this.communities().includes(String(guild.id)) && this.writeConfig()) await sc.restart();
    return sc.npub;
  }

  async stop() {
    const sc = this.sidecar;
    this.sidecar = null;
    if (sc) await sc.stop();
  }
}

const sentireFor = (bot) => (bot.sentire ??= new Sentire(bot));

export default {
  name: "sentire",
  setup(bot, state) {
    const s = sentireFor(bot);
    state.instance = s;
    activeInstance = s;
    s.watch();
  },
  async teardown(bot, state) {
    const s = state.instance;
    if (s?.readyListener && bot.client?.off) bot.client.off("clientReady", s.readyListener);
    await s?.stop();
    delete bot.sentire;
    if (activeInstance === s) activeInstance = null;
  },
  events: {
    /** A new community Vectiq serves: with `communities` blank, sentinel.toml must learn about it. */
    async guildCreate(bot, guild) {
      const s = sentireFor(bot);
      if (s.sidecar && !s.cfg.communities.length && s.writeConfig()) await s.sidecar.restart();
    },
    /** Sentire joined: give it the role its armed actions need. */
    async guildMemberAdd(bot, member) {
      const s = sentireFor(bot);
      const npub = s.sidecar?.npub;
      if (!npub || String(member.id) !== npub || !bot.serves(member.guild)) return;
      await applyRole(member.guild, npub, s.cfg.name || "Sentire", s.perms()).catch((e) => log(`couldn't give it a role: ${e.message}`));
    },
  },
  // -- dashboard page (the general module panel) -------------------------------------------------
  dashboardPage: { label: "Sentire", icon: "⛨", scope: "community" },
  async dashboardPanel(guild) {
    const s = activeInstance;
    if (!s) return { title: "Sentire", refresh: 5, sections: [] };
    const st = s.status();
    const [state, tone] = st.running ? [`Running · ${ago(st.uptime)}`, "green"] : st.building ? ["Building…", "yellow"] : ["Not running", "red"];
    const here = !!guild && (st.communities.includes(String(guild.id)) || st.communities.includes("*"));
    const joined = !!(guild && st.npub && memberOf(guild, st.npub));
    const items = [
      { label: "Sentire", value: state, tone },
      { label: "In this community", value: joined ? "Joined" : "Not joined", tone: joined ? "green" : "yellow" },
      { label: "Watching here", value: here ? "Yes" : "No", tone: here ? "green" : "yellow" },
      { label: "Armed", value: st.armed.join(", ") || "Nothing: watches and reports", tone: st.armed.length ? "green" : "" },
      { label: "Pictures", value: st.vision ? "Vision model" : "Not checked" },
      { label: "Restarts", value: st.restarts },
    ];
    if (st.npub) items.push({ label: "Vector ID", value: st.npub, mono: true });
    const sections = [{ type: "status", items }];
    if (st.error) sections.push({ type: "text", tone: "warn", text: st.error });
    const actions = [];
    if (st.running && !joined) actions.push({ id: "invite", label: "Invite Sentire here", kind: "primary", confirm: "Vectiq invites Sentire into this community and gives it a role for what it's armed to do." });
    actions.push({ id: "restart", label: "Restart", owner: true });
    if (!st.building) actions.push({ id: "install", label: st.binary ? "Update Sentire" : "Install Sentire", owner: true, confirm: "Downloads Sentire's source and builds it with cargo. Takes a few minutes the first time." });
    sections.push({ type: "actions", items: actions });
    sections.push({ type: "text", title: "Settings", text: "Sentire's rules, ladder, raid response and vision model are under Settings → Sentire. Changes restart it with the new sentinel.toml." + (st.ownConfig ? `\nUsing your own file: ${st.config}` : "") });
    sections.push({ type: "log", title: "Sentire's log", lines: st.log.slice(-200) });
    return { title: "Sentire", subtitle: "The Sentire moderation bot, run and supervised by Vectiq.", refresh: 5, sections };
  },
  async dashboardAction(action, guild) {
    const s = activeInstance;
    if (!s) throw new Error("Sentire isn't running");
    if (action === "invite") {
      await s.invite(guild);
      return "Invited. I'll give it its role when it joins.";
    }
    if (action === "restart") {
      if (!s.sidecar) await s.boot();
      else {
        s.writeConfig();
        await s.sidecar.restart();
      }
      return "Restarting Sentire.";
    }
    if (action === "install") throw new Error("Building Sentire isn't in vectiq-js. Run `vectiq --install-sentire` with the Python bot, or download a Sentire binary and set `sentire.binary`.");
    throw new Error("unknown action");
  },
  commands: [
    {
      name: "sentire",
      help: "Is Sentire running, and what is it allowed to do?",
      guildOnly: true,
      perms: ["ManageGuild"],
      async run(ctx) {
        const s = sentireFor(ctx.bot).status();
        const state = s.running ? "🟢 running" : s.building ? "🛠️ building" : "🔴 not running";
        const lines = [`**State:** ${state}` + (s.running ? ` for ${ago(s.uptime)}` : "") + (s.restarts ? ` · ${s.restarts} restarts` : "")];
        if (s.npub) lines.push(`**Vector ID:** \`${s.npub}\``);
        lines.push(`**Armed:** ${s.armed.join(", ") || "nothing (it only watches and reports)"}`);
        lines.push(`**Pictures:** ${s.vision ? "checked by a vision model" : "not checked"}`);
        const here = s.communities.includes(String(ctx.guild.id)) || s.communities[0] === "*";
        lines.push(`**This community:** ${here ? "watched" : "not watched"}`);
        if (s.error) lines.push(`⚠️ ${s.error}`);
        lines.push("\n`sentire invite` · `sentire log` · `sentire restart` · settings on the dashboard");
        await ctx.send({ embed: embed("Sentire", lines.join("\n")) });
      },
      subcommands: [
        {
          name: "invite",
          help: "Invite Sentire into this community and give it a role for what it's armed to do.",
          async run(ctx) {
            const s = sentireFor(ctx.bot);
            let npub;
            try {
              npub = await s.invite(ctx.guild);
            } catch (e) {
              return ctx.send(fail(e.message));
            }
            await ctx.send(ok(`Invited Sentire (\`${npub.slice(0, 20)}…\`). When it joins I'll give it the **${s.cfg.name}** role. Check its permissions under community settings.`));
          },
        },
        {
          name: "log",
          aliases: ["logs"],
          help: "The last lines Sentire printed.",
          args: ["lines:int=15"],
          async run(ctx, lines) {
            const tail = sentireFor(ctx.bot).status().log.slice(-Math.max(1, Math.min(lines, 40)));
            await ctx.send("```\n" + (tail.join("\n") || "nothing yet").slice(-1800) + "\n```");
          },
        },
        {
          name: "restart",
          help: "Start Sentire again.",
          owner: true,
          async run(ctx) {
            const s = sentireFor(ctx.bot);
            if (!s.sidecar) await s.boot();
            else {
              s.writeConfig();
              await s.sidecar.restart();
            }
            await ctx.send(s.sidecar ? ok("Restarting Sentire.") : fail(s.note));
          },
        },
        {
          name: "install",
          aliases: ["update"],
          help: "Install or update Sentire's binary.",
          owner: true,
          async run(ctx) {
            await ctx.send(fail("Building Sentire isn't in vectiq-js. Run `vectiq --install-sentire` with the Python bot, or download a Sentire binary and set `sentire.binary`."));
          },
        },
      ],
    },
  ],
};
