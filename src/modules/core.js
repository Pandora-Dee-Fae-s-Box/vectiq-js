// cogs/core.py: about, ping, modules and module switching, owner tools.
import { readFileSync } from "node:fs";
import { embed } from "../utils/embeds.js";
import { GROUPS } from "../registry.js";
import { ConfigError } from "../config.js";

const VERSION = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

function summary(r) {
  return (r.loaded.length ? ` Switched on: ${r.loaded.join(", ")}.` : "") + (r.unloaded.length ? ` Switched off: ${r.unloaded.join(", ")}.` : "") +
    (r.problems.length ? ` On but not running: ${r.problems.join(", ")} (see \`modules\`).` : "");
}

const NOT_HERE = "❌ The marketplace and package installs aren't in vectiq-js yet. Folder plugins work: put one in `modules/<name>/index.js` and run `module scan`.";

async function switchModule(ctx, name, on) {
  const bot = ctx.bot;
  const m = bot.module(name.toLowerCase());
  if (!m) return ctx.send(`❌ No module called \`${name}\`. See \`modules\`, or \`module scan\` for new plugins.`);
  if (m.always) return ctx.send(`❌ ${m.label} is always on.`);
  const replaced = on ? bot.sameSlot(m.name).filter((x) => bot.config.enabled(x.name)).map((x) => x.label) : [];
  const r = await bot.setModule(m.name, on, String(ctx.author.id));
  if (r.problems.includes(m.name)) return ctx.send(`⚠️ ${m.label} is on but didn't start: ${bot.problems[m.name]}`);
  const swap = replaced.length ? ` It replaces ${replaced.join(", ")}, which is now off.` : "";
  return ctx.send(`✅ ${m.label} is ${on ? "on" : "off"}.${swap}`);
}

export default {
  name: "core",
  commands: [
    {
      name: "about",
      help: "What this bot is.",
      async run(ctx) {
        const bot = ctx.bot;
        const on = bot.registry.filter((m) => !m.always && bot.config.enabled(m.name)).map((m) => m.name);
        await ctx.send({ embed: embed(`Vectiq ${VERSION}`, "Community management for Vector, on SQLite.", { fields: [
          ["Modules", on.join(", "), false], ["Communities", String(bot.client.guilds.cache.size), true], ["Prefix", bot.config.prefix, true]] }) });
      },
    },
    { name: "ping", help: "Check the bot is alive.", run: (ctx) => ctx.send("🏓 pong") },
    {
      name: "vectiq",
      help: "Owner tools.",
      owner: true,
      run: (ctx) => ctx.send("`vectiq reload` · `vectiq stats`"),
      subcommands: [
        {
          name: "reload",
          help: "Re-read config.yaml and switch modules on or off to match. No restart needed.",
          async run(ctx) {
            const bot = ctx.bot;
            const before = new Set(bot.registry.map((m) => m.name));
            try {
              bot.config.reload();
            } catch (e) {
              if (e instanceof ConfigError) return ctx.send(`❌ ${e.message}`);
              throw e;
            }
            bot.scanPlugins();
            const added = bot.registry.map((m) => m.name).filter((n) => !before.has(n));
            const r = await bot.applySettings();
            await ctx.send("✅ config.yaml reloaded." + summary(r) + (added.length ? ` New modules: ${added.join(", ")}.` : ""));
          },
        },
        {
          name: "stats",
          help: "Database size and row counts.",
          async run(ctx) {
            const db = ctx.bot.db;
            const fields = ["mod_cases", "levels", "wallets", "tickets", "giveaways", "game_stats"].map((t) => [t, String(db.scalar(`SELECT COUNT(*) FROM ${t}`, [], 0)), true]);
            await ctx.send({ embed: embed("Vectiq database", `schema v${db.version}`, { fields }) });
          },
        },
      ],
    },
    {
      name: "modules",
      aliases: ["features"],
      help: "Every feature, and whether it's on. Plugins are marked 🧩.",
      async run(ctx) {
        const bot = ctx.bot;
        const parts = [];
        for (const g of GROUPS) {
          const lines = bot.registry.filter((m) => m.group === g && !m.always).map((m) => {
            const mark = bot.problems[m.name] ? "🟠" : bot.config.enabled(m.name) ? "🟢" : "⚪";
            const tags = (m.builtin ? "" : " 🧩") + (bot.slotOf(m) !== m.name ? ` (does ${bot.slotOf(m)})` : "") + (m.ported ? "" : " (not in vectiq-js yet)");
            const note = bot.problems[m.name] ? ` — ${bot.problems[m.name]}` : "";
            return `${mark} **${m.label}** \`${m.name}\`${tags}${note}`;
          });
          if (lines.length) parts.push(`__${g}__\n${lines.join("\n")}`);
        }
        const broken = Object.entries(bot.pluginProblems).map(([w, why]) => `⚠️ ${w}: ${why}`);
        if (broken.length) parts.push("__Plugins that couldn't load__\n" + broken.slice(0, 8).join("\n"));
        await ctx.send({ embed: embed("Modules", parts.join("\n\n") + "\n\nOwners: `module on|off|info|reload|scan <name>`") });
      },
    },
    {
      name: "module",
      help: "Switch, swap and reload modules.",
      owner: true,
      run: (ctx) => ctx.send("`module on <name>` · `module off <name>` · `module info <name>` · `module reload <name>` · `module scan`"),
      subcommands: [
        { name: "on", help: "Switch a module on now. A module that does the same job is switched off (a swap).", args: ["name"], run: (ctx, n) => switchModule(ctx, n, true) },
        { name: "off", help: "Switch a module off now.", args: ["name"], run: (ctx, n) => switchModule(ctx, n, false) },
        {
          name: "info",
          help: "Where a module comes from, what it does and what it replaces.",
          args: ["name"],
          async run(ctx, name) {
            const bot = ctx.bot;
            const m = bot.module(name.toLowerCase());
            if (!m) return ctx.send(`❌ No module called \`${name}\`. See \`modules\`.`);
            const rivals = bot.sameSlot(m.name).map((x) => `\`${x.name}\``).join(", ") || "none";
            const lines = [m.help, "", `**Status:** ${bot.isOn(m.name) ? "on" : "off"}`,
              `**Source:** ${m.source}` + (m.version ? ` · v${m.version}` : "") + (m.author ? ` · by ${m.author}` : ""), `**Job:** ${bot.slotOf(m)} (alternatives: ${rivals})`];
            if (!m.ported) lines.push("**Note:** not in vectiq-js yet; the Python and Rust bots have it.");
            await ctx.send({ embed: embed(m.label, lines.join("\n")) });
          },
        },
        {
          name: "reload",
          help: "Load a module's code again from disk, without restarting the bot.",
          args: ["name"],
          async run(ctx, name) {
            const bot = ctx.bot;
            const m = bot.module(name.toLowerCase());
            if (!m) return ctx.send(`❌ No module called \`${name}\`.`);
            if (!bot.isOn(m.name)) return ctx.send(`❌ ${m.label} is off. \`module on ${m.name}\` loads it.`);
            try {
              await bot.reloadModule(m.name);
            } catch (e) {
              return ctx.send(`❌ ${m.label} didn't reload: ${e.message}`);
            }
            await ctx.send(`🔄 ${m.label} reloaded.`);
          },
        },
        {
          name: "scan",
          help: "Look for plugins added to the modules folder.",
          async run(ctx) {
            const found = ctx.bot.scanPlugins();
            if (!found.length) return ctx.send("No new modules found.");
            for (const n of found) await ctx.bot.importModule(ctx.bot.module(n)).catch((e) => (ctx.bot.pluginProblems[n] = e.message));
            await ctx.send("🧩 Found: " + found.map((n) => `**${ctx.bot.module(n).label}** \`${n}\``).join(", ") + ". Switch one on with `module on <name>`.");
          },
        },
        ...["install", "uninstall", "market", "get", "remove"].map((name) => ({ name, help: "Not in vectiq-js yet.", args: ["what:rest?"], run: (ctx) => ctx.send(NOT_HERE) })),
      ],
    },
  ],
};
