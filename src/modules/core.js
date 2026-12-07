// cogs/core.py: about, ping, modules and module switching, owner tools.
import { readFileSync } from "node:fs";
import { embed } from "../utils/embeds.js";
import { GROUPS } from "../registry.js";
import { ConfigError } from "../config.js";
import { Marketplace, MarketError, digest, isBuiltIn, notHere, runs } from "../jsonmods/market.js";

const VERSION = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

function summary(r) {
  return (r.loaded.length ? ` Switched on: ${r.loaded.join(", ")}.` : "") + (r.unloaded.length ? ` Switched off: ${r.unloaded.join(", ")}.` : "") +
    (r.problems.length ? ` On but not running: ${r.problems.join(", ")} (see \`modules\`).` : "");
}

const NO_PACKAGES = "❌ Installing packages from chat isn't in vectiq-js. Put a plugin in `modules/<name>/index.js` and run `module scan`.";

const market = (bot) => new Marketplace(bot.config.get("marketplace.repo", "lucky-edgelord/vectiq-marketplace"), bot.config.get("marketplace.branch", "main"), { get: bot.marketGet });

/** module market [word] */
async function browse(ctx, search) {
  let cat;
  try {
    cat = await market(ctx.bot).catalog();
  } catch (e) {
    if (e instanceof MarketError) return ctx.send(`❌ ${e.message}`);
    throw e;
  }
  const word = (search ?? "").toLowerCase().trim();
  const found = cat.modules.filter((e) => !word || [e.id, e.name, e.summary, ...(e.tags ?? [])].join(" ").toLowerCase().includes(word));
  if (!found.length) return ctx.send(word ? "No module matches." : "The marketplace is empty.");
  const lines = found.slice(0, 15).map((e) => {
    const builtin = isBuiltIn(e.id);
    const have = ctx.bot.library.source(e.id);
    const state = builtin ? (ctx.bot.isOn(e.id) ? " (built in, on)" : " (built in)") : have && have.sha256 === e.sha256 ? " (installed)" : have ? " (update)" : "";
    const r = e.runs ?? (e.kind === "code" ? ["python"] : []);
    const where = builtin ? " · built in here" : e.kind === "code" ? (r.includes("python") && r.includes("wasm") ? " · Python and Rust bots" : r.includes("wasm") ? " · Rust bot" : " · Python bot") : "";
    return `\`${e.id}\` **${e.name ?? e.id}**${state}${where}: ${e.summary ?? ""}`;
  });
  const more = found.length > 15 ? `\n…and ${found.length - 15} more.` : "";
  await ctx.send({ embed: embed(`Marketplace: ${cat.repo ?? ctx.bot.config.get("marketplace.repo")}`, lines.join("\n") + more + "\n\nOwners: `module get <id>` adds one and switches it on.") });
}

/** module get <id> */
async function get(ctx, id) {
  const bot = ctx.bot;
  const mid = String(id ?? "").toLowerCase();
  if (isBuiltIn(mid)) {
    // built into this version: nothing is downloaded, "get" switches it on (jsonmods/market.rs)
    let entry = null;
    try {
      entry = (await market(bot).catalog()).modules.find((e) => e.id === mid);
    } catch (e) {
      if (e instanceof MarketError) return ctx.send(`❌ ${e.message}`);
      throw e;
    }
    const m = bot.module(mid);
    const release = entry?.release ? ` ${entry.release}` : "";
    await bot.setModule(mid, true, String(ctx.author.id));
    const problem = bot.problems[mid] ? ` It didn't start: ${bot.problems[mid]}` : "";
    return ctx.send(`✅ Installed ${m.label}${release} and switched it on. It's built into this version of Vectiq.${problem}`);
  }
  const current = bot.module(mid);
  if (current && !current.json) return ctx.send(`❌ There is already a module called ${mid} (${current.source}). Change the id to install this one.`);
  let module, bytes, entry;
  try {
    [module, bytes, entry] = await market(bot).download(mid);
  } catch (e) {
    if (e instanceof MarketError) return ctx.send(`❌ ${e.message}`);
    throw e;
  }
  const why = notHere(module);
  if (why) return ctx.send(`❌ ${why}`);
  const update = !!current;
  const wasOn = update && bot.isOn(mid);
  bot.library.save(module, bytes, { source: bot.config.get("marketplace.repo"), sha256: entry.sha256 ?? digest(bytes) });
  bot.registerJson(module);
  if (wasOn) await bot.reloadModule(mid);
  else await bot.setModule(mid, true, String(ctx.author.id));
  const problem = bot.problems[mid] ? ` It didn't start: ${bot.problems[mid]}` : "";
  await ctx.send(`✅ ${update ? "Updated" : "Installed"} ${module.name} ${module.release ?? ""}`.trimEnd() + `${wasOn || !update ? " and switched it on" : ""}.${problem}`);
}

/** module remove <id> */
async function remove(ctx, id) {
  const bot = ctx.bot;
  const m = bot.module(String(id ?? "").toLowerCase());
  if (m?.market) return ctx.send(`❌ ${m.label} is built into this version of Vectiq, so it can't be removed. Switch it off with \`module off ${m.name}\`.`);
  if (!m?.json) return ctx.send(`❌ ${id} wasn't added from the marketplace or a JSON file.`);
  if (bot.isOn(m.name)) await bot.setModule(m.name, false, String(ctx.author.id));
  bot.stores.overrides.clear(`modules.${m.name}`);
  bot.library.remove(m.name);
  bot.registry.splice(bot.registry.indexOf(m), 1);
  await ctx.send(`🗑️ Removed ${m.label}.`);
}
export { runs };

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
        await ctx.send({ embed: embed("Modules", parts.join("\n\n") + "\n\nOwners: `module on|off|info|reload|scan <name>` · `module market|get|remove`") });
      },
    },
    {
      name: "module",
      help: "Switch, swap and reload modules.",
      owner: true,
      run: (ctx) => ctx.send("`module on <name>` · `module off <name>` · `module info <name>` · `module reload <name>` · `module scan` · `module market [word]` · `module get <id>` · `module remove <id>`"),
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
        { name: "market", help: "List modules in the marketplace (marketplace.repo), optionally matching a word.", args: ["search:rest?"], run: browse },
        { name: "get", help: "Add (or update) a module from the marketplace.", args: ["id"], run: get },
        { name: "remove", help: "Remove a module that was added from the marketplace.", args: ["id"], run: remove },
        ...["install", "uninstall"].map((name) => ({ name, help: "Not in vectiq-js.", args: ["what:rest?"], run: (ctx) => ctx.send(NO_PACKAGES) })),
      ],
    },
  ],
};
