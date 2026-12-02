// cogs/linksafety.py: removes links to scam, malware, tracking or adult sites using public blocklists (oisd.nl by
// default) and, optionally, Google Safe Browsing.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { embed, fail, ok } from "../utils/embeds.js";
import { enforce, exempt } from "../utils/enforce.js";

export const OISD_BIG = "https://big.oisd.nl/domainswild2";
export const OISD_NSFW = "https://nsfw.oisd.nl/domainswild2";
const DOMAIN = /(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}(?=[/:?#\s)\]>'",;!.]|$)/gi;
const URL_RE = /https?:\/\/[^\s<>()]+/gi;

/** Every domain mentioned, with or without http(s)://, lower-cased, without www. */
export function domainsIn(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(DOMAIN)) {
    const d = m[0].toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\.+$/, "");
    if (!out.includes(d)) out.push(d);
  }
  return out;
}

/** A blocklist: one domain per line; # comments, hosts-file lines and *. / ||...^ forms are accepted. */
export function parseList(text) {
  const out = new Set();
  for (let line of text.split("\n")) {
    line = line.split("#")[0].trim().toLowerCase();
    if (!line || line.startsWith("!")) continue;
    const parts = line.split(/\s+/);
    if (parts.length === 2 && ["0.0.0.0", "127.0.0.1", "::"].includes(parts[0])) line = parts[1];
    line = line.replace(/^\|\|/, "").replace(/\^$/, "").replace(/^\*\./, "").replace(/^www\./, "");
    if (line.includes(".") && !line.includes(" ")) out.add(line);
  }
  return out;
}

/** The blocklist entry matching `domain` or one of its parents, or null. */
export function listed(domain, blocked) {
  const parts = domain.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const d = parts.slice(i).join(".");
    if (blocked.has(d)) return d;
  }
  return null;
}

/** Downloaded lists, cached on disk so the bot starts with them even when offline. */
export class Blocklists {
  constructor(folder) {
    this.folder = folder;
    this.domains = new Set();
    this.sources = {};
    this.updated = 0;
  }
  path(url) {
    return join(this.folder, createHash("sha1").update(url).digest("hex").slice(0, 16) + ".txt");
  }
  async load(urls, { download, maxAge, fetcher = fetch }) {
    mkdirSync(this.folder, { recursive: true });
    const merged = new Set(), sources = {};
    for (const url of urls) {
      const p = this.path(url);
      const stale = !existsSync(p) || Date.now() - statSync(p).mtimeMs > maxAge * 1000;
      if (download && stale) {
        try {
          const r = await fetcher(url, { headers: { "User-Agent": "Vectiq link safety" }, signal: AbortSignal.timeout(60_000) });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          writeFileSync(`${p}.part`, Buffer.from(await r.arrayBuffer()).subarray(0, 64 << 20));
          renameSync(`${p}.part`, p);
          console.log(`[linksafety] downloaded ${url}`);
        } catch (e) {
          console.warn(`[linksafety] could not download ${url}: ${e.message}`);
        }
      }
      if (existsSync(p)) {
        const found = parseList(readFileSync(p, "utf8"));
        sources[url] = found.size;
        for (const d of found) merged.add(d);
      }
    }
    Object.assign(this, { domains: merged, sources, updated: Date.now() / 1000 });
  }
}

/** True if Google Safe Browsing knows any of `urls` as malware, phishing or unwanted software. */
async function safeBrowsing(key, urls) {
  const body = { client: { clientId: "vectiq", clientVersion: "1" }, threatInfo: { threatTypes: ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION"], platformTypes: ["ANY_PLATFORM"], threatEntryTypes: ["URL"], threatEntries: urls.slice(0, 50).map((url) => ({ url })) } };
  try {
    const r = await fetch(`https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(key)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    return !!(await r.json())?.matches;
  } catch (e) {
    console.warn(`[linksafety] Safe Browsing check failed: ${e.message}`);
    return false;
  }
}

const cfgOf = (bot) => bot.config.section("linksafety");
function urls(bot) {
  const cfg = cfgOf(bot);
  const list = (cfg.lists ?? []).map(String);
  if (cfg.nsfw && !list.includes(OISD_NSFW)) list.push(OISD_NSFW);
  return list;
}
const hours = (bot) => Number(cfgOf(bot).refresh_hours || 24);
async function reload(bot, state, force = false) {
  await state.lists.load(urls(bot), { download: true, maxAge: force ? 0 : hours(bot) * 3600, fetcher: bot.fetch ?? fetch });
  console.log(`[linksafety] ${state.lists.domains.size} blocked domains from ${Object.keys(state.lists.sources).length} lists`);
}
const clean = (list) => new Set((list ?? []).map((d) => String(d).toLowerCase().replace(/^[*.]+/, "")));

/** Why `domain` is blocked, or null. `allow` beats everything; `block` beats the lists. */
function verdict(bot, state, domain) {
  const cfg = cfgOf(bot);
  if (listed(domain, clean(cfg.allow))) return null;
  let hit = listed(domain, clean(cfg.block));
  if (hit) return `${hit} is blocked here`;
  hit = listed(domain, state.lists.domains);
  return hit ? `${hit} is on a blocklist` : null;
}
export async function check(bot, state, text) {
  for (const d of domainsIn(text)) {
    const why = verdict(bot, state, d);
    if (why) return why;
  }
  const env = cfgOf(bot).safe_browsing_key_env || "";
  const key = env ? process.env[env] ?? "" : "";
  const found = String(text ?? "").match(URL_RE) ?? [];
  if (key && found.length && (await safeBrowsing(key, found))) return "Google Safe Browsing flags that link as dangerous";
  return null;
}

export default {
  name: "linksafety",
  setup(bot, state) {
    bot.linkSafety = state;
    state.lists = new Blocklists(join(bot.config.dataDir, "linksafety"));
    const refresh = async () => {
      const l = state.lists;
      const same = JSON.stringify(Object.keys(l.sources).sort()) === JSON.stringify(urls(bot).sort());
      if (!l.domains.size || Date.now() / 1000 - l.updated >= hours(bot) * 3600 || !same) await reload(bot, state).catch(() => {});
    };
    state.ready = refresh();
    state.timer = setInterval(() => void refresh(), 3600_000);
    state.timer.unref?.();
  },
  teardown(bot, state) {
    clearInterval(state.timer);
  },
  events: {
    async messageCreate(bot, message, state) {
      if (!message.guild || !bot.serves(message.guild) || exempt(bot, message, cfgOf(bot))) return;
      const why = await check(bot, state, message.content ?? "");
      if (why) {
        const cfg = cfgOf(bot);
        await enforce(bot, message, { source: "link safety", reason: "that link isn't safe", detail: why, action: cfg.action ?? "delete", timeoutMinutes: Number(cfg.timeout_minutes ?? 10) });
      }
    },
  },
  commands: [
    {
      name: "linksafety", perms: ["ManageMessages"], help: "Show the blocklists and how many sites they cover.",
      async run(ctx) {
        const l = ctx.bot.linkSafety.lists;
        const lines = Object.entries(l.sources).map(([u, n]) => `• ${u} (${n.toLocaleString("en-US")} sites)`);
        if (!lines.length) lines.push("No lists loaded yet.");
        const age = l.updated ? `${((Date.now() / 1000 - l.updated) / 3600).toFixed(1)} h ago` : "never";
        lines.push(`\n${l.domains.size.toLocaleString("en-US")} blocked sites in total, updated ${age}. \`${ctx.prefix}linksafety check <link>\` · \`${ctx.prefix}linksafety update\``);
        await ctx.send({ embed: embed("Link safety", lines.join("\n")) });
      },
      subcommands: [
        {
          name: "check", help: "Would this link be removed?", args: ["link:rest"],
          async run(ctx, link) {
            const why = await check(ctx.bot, ctx.bot.linkSafety, link);
            await ctx.send(why ? fail(`Blocked: ${why}.`) : ok("That link is allowed."));
          },
        },
        {
          name: "update", perms: ["ManageGuild"], help: "Download the blocklists again now.",
          async run(ctx) {
            await ctx.send("Downloading the blocklists…");
            await reload(ctx.bot, ctx.bot.linkSafety, true);
            await ctx.send(ok(`${ctx.bot.linkSafety.lists.domains.size.toLocaleString("en-US")} blocked sites loaded.`));
          },
        },
      ],
    },
  ],
};
