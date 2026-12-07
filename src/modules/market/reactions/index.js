// Anime reactions (marketplace `reactions`): the bot drops a reaction picture when a message hits one of your
// trigger words, or (general mode) mentions the mood of a category. The pictures are plain files: from a folder
// on the bot's computer, or downloaded once from a static file host and cached. Ported from the module's cog.py
// and engine.py (and vectiq-rs's reactions.rs): same commands, settings, wording and files.
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { CATALOG, CATEGORIES, EMOJI, Matcher, addPhrase, chooseFile, removePhrase, resolveCategory } from "./engine.js";

const ID = "reactions";
const IMAGE_EXT = [".gif", ".png", ".jpg", ".jpeg", ".webp"];
const DEFAULT_BASE = "https://raw.githubusercontent.com/lucky-edgelord/vectiq-marketplace/main/modules/media/reactions/pictures/";
const DEFAULT_RULES = "happy: yay, hooray, good news\nsad: rip, f in chat\nyes: sounds good, will do\nno: absolutely not, nope\ndance: let's party";
const HELP = "Drops an anime reaction picture when someone says your trigger words, or mentions a mood. You set the words, the chance and the mode.";

export const DEFAULTS = {
  mode: "both", triggers: DEFAULT_RULES, chance: 30, category_chance: 15, categories: [], whole_words: true,
  cooldown: 20, max_length: 400, channels: [], allow_dms: false, reply: true, source: "auto", header_text: "",
  images_dir: "", base_url: DEFAULT_BASE, max_mb: 1,
};

const cfg = (bot) => ({ ...DEFAULTS, ...(bot.config.get(ID, {}) ?? {}) });
const num = (bot, key, dflt) => {
  const v = Number(cfg(bot)[key]);
  return Number.isFinite(v) ? v : dflt;
};
const text = (bot, key) => String(cfg(bot)[key] ?? "");
const list = (bot, key) => (Array.isArray(cfg(bot)[key]) ? cfg(bot)[key].map(String) : []);
const stateOf = (bot) => bot.loaded.get(ID)?.state ?? {};
const pct = (x) => String(Number(x));
const log = (...a) => console.log(new Date().toISOString(), "reactions", ...a);

let running = null; // the bot this module is loaded on, for the dashboard's two-argument panel call

// -- pictures -------------------------------------------------------------------------------------------------

const dataDir = (bot) => join(bot.config.dataDir, ID);
const folder = (bot) => {
  const custom = text(bot, "images_dir").trim();
  return custom ? custom.replace(/^~\//, `${homedir()}/`) : join(dataDir(bot), "images");
};

function localFiles(bot, category) {
  const dir = join(folder(bot), category);
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && IMAGE_EXT.includes(extname(e.name).toLowerCase()))
      .map((e) => e.name)
      .sort()
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

/** The picture on disk, downloaded once into the cache. */
async function fetchPicture(bot, category, name, limit) {
  const dest = join(dataDir(bot), "cache", category, name);
  try {
    if (statSync(dest).size > 0) return dest;
  } catch {
    // not cached yet
  }
  const base = text(bot, "base_url") || DEFAULT_BASE;
  const url = `${base.replace(/\/+$/, "")}/${encodeURIComponent(category)}/${encodeURIComponent(name)}`;
  const get = (bot.fetch ?? globalThis.fetch).bind(bot);
  const r = await get(url, { headers: { "User-Agent": "vectiq-reactions" }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const data = Buffer.from(await r.arrayBuffer());
  if (data.length > limit) throw new Error(`${name} is bigger than ${Math.floor(limit / 1048576)} MB`);
  mkdirSync(dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  writeFileSync(tmp, data);
  renameSync(tmp, dest);
  return dest;
}

/** A picture of the category that wasn't used lately: from the folder, or downloaded and cached. */
async function picture(bot, category) {
  const state = stateOf(bot);
  const recent = state.recent.get(category) ?? [];
  const local = localFiles(bot, category);
  const source = text(bot, "source") || "auto";
  const limit = Math.trunc(num(bot, "max_mb", 1) * 1024 * 1024);
  let path;
  if (local.length && source !== "online") {
    const names = local.map((p) => basename(p));
    const pick = chooseFile(category, recent, { names });
    if (!pick) return null;
    path = local.find((p) => basename(p) === pick);
  } else if (source === "local") {
    return null;
  } else {
    const pool = CATEGORIES.includes(category) ? [...(CATALOG[category] ?? [])] : [];
    const tried = [...recent];
    let got = null;
    for (let i = 0; i < 3; i++) {
      const pick = chooseFile(category, tried, { names: pool });
      if (!pick) return null;
      try {
        const got0 = await fetchPicture(bot, category, pick, limit);
        if (statSync(got0).size <= limit) {
          got = got0;
          break;
        }
        tried.push(pick);
      } catch (e) {
        state.lastError = `${category}/${pick}: ${e.message}`;
        log(`couldn't get ${category}/${pick}: ${e.message}`);
        tried.push(pick);
      }
    }
    if (!got) return null;
    path = got;
  }
  if (!path) return null;
  const name = basename(path);
  recent.push(name);
  if (recent.length > 6) recent.splice(0, recent.length - 6);
  state.recent.set(category, recent);
  return { path, name };
}

/** An embed: the category as the header, the picture in the middle, a footer underneath. */
async function deliver(bot, message, category, note, replyOverride = null) {
  const pic = await picture(bot, category);
  if (!pic) return false;
  const reply = replyOverride === null ? !!cfg(bot).reply : replyOverride;
  const author = message.author ?? {};
  const name = author.displayName ?? author.name ?? "someone";
  const pretty = category.replaceAll("-", " ").replace(/(^|\s)\S/g, (m) => m.toUpperCase());
  const card = {
    title: `${EMOJI[category] ?? "😺"} ${pretty}`,
    description: text(bot, "header_text").replaceAll("{user}", name) || undefined,
    image: { url: `attachment://${pic.name}` },
    footer: { text: ["Anime reactions", note].filter(Boolean).join(" · ") },
  };
  const payload = { embeds: [card], files: [{ attachment: readFileSync(pic.path), name: pic.name }] };
  const channel = message.channel;
  await (reply && typeof message.reply === "function" ? message.reply(payload) : channel.send(payload));
  const state = stateOf(bot);
  state.sent += 1;
  state.last = `${category} (${pic.name})`;
  return true;
}

// -- settings ------------------------------------------------------------------------------------------------

/** Only the configured channels (and DMs when allow_dms is on). */
function allowed(bot, message) {
  const guild = message.guild ?? null;
  if (!guild) return !!cfg(bot).allow_dms;
  if (!bot.serves(guild)) return false;
  const wanted = list(bot, "channels").map((c) => c.toLowerCase()).filter((c) => c.trim());
  if (!wanted.length) return true;
  const name = String(message.channel?.name ?? "").toLowerCase();
  const id = String(message.channel?.id ?? "").toLowerCase();
  return wanted.some((w) => w === id || name.includes(w));
}

function isOwner(bot, ctx) {
  const owners = (bot.config.owners ?? []).map((o) => String(o).toLowerCase());
  const me = String(ctx.author?.id ?? "").toLowerCase();
  if (owners.length) return owners.includes(me);
  return !!ctx.guild && String(ctx.guild.ownerId ?? "").toLowerCase() === me;
}

/** The rules for the current settings, made once per change of them. */
function matcher(bot) {
  const c = cfg(bot);
  const key = JSON.stringify([c.triggers, c.mode, c.categories, c.whole_words, c.chance, c.category_chance]);
  const state = stateOf(bot);
  if (state.matcher && state.matcherKey === key) return state.matcher;
  const m = new Matcher(text(bot, "triggers"), {
    mode: text(bot, "mode") || "both",
    categories: list(bot, "categories"),
    wholeWords: c.whole_words !== false,
    chance: num(bot, "chance", 30),
    categoryChance: num(bot, "category_chance", 15),
  });
  for (const p of m.problems) log(p);
  state.matcher = m;
  state.matcherKey = key;
  return m;
}

async function editRules(ctx, change) {
  if (!isOwner(ctx.bot, ctx)) return ctx.send("Only the bot's owners can change the triggers.");
  const [next, ok] = change(text(ctx.bot, "triggers") || DEFAULT_RULES);
  if (!ok) return ctx.send("Nothing to change there.");
  const path = `${ID}.triggers`;
  try {
    const merged = { ...ctx.bot.config.overrides, [path]: next };
    ctx.bot.stores.overrides.set(path, next, String(ctx.author.id));
    ctx.bot.config.applyOverrides(merged);
    return await ctx.send("✅ Saved.");
  } catch (e) {
    return ctx.send(`❌ ${e.message}`);
  }
}

// -- listening -----------------------------------------------------------------------------------------------

async function onMessage(bot, message) {
  if (message.author?.bot || String(message.author?.id) === String(bot.client.user?.id)) return;
  const body = String(message.content ?? "").trim();
  if (!body || !allowed(bot, message)) return;
  if (body.startsWith(bot.config.prefix)) return;
  if ([...body].length > num(bot, "max_length", 400)) return;
  const state = stateOf(bot);
  const key = String(message.channel?.id ?? "");
  const t = Date.now();
  const last = state.lastIn.get(key);
  if (last !== undefined && t - last < num(bot, "cooldown", 20) * 1000) return;
  const pick = matcher(bot).pick(body);
  if (!pick) return;
  state.lastIn.set(key, t);
  try {
    const note = pick.source === "words" ? `“${pick.why}” · ${pct(pick.chance)}% chance` : `mood: ${pick.why} · ${pct(pick.chance)}% chance`;
    if (!(await deliver(bot, message, pick.category, note))) state.lastIn.delete(key);
  } catch (e) {
    // a reaction must never break the chat
    state.lastError = e.message;
    log(`couldn't send a ${pick.category} picture: ${e.message}`);
  }
}

export default {
  name: ID,
  label: "Anime reactions",
  group: "Fun",
  help: HELP,
  provides: "",
  dashboardPage: { label: "Reactions", icon: "😺", scope: "bot", owner_only: true },

  meta: () => ({ name: ID, label: "Anime reactions", help: HELP, group: "Fun", slot: ID, fields }),

  setup(bot, state) {
    state.lastIn = new Map(); // channel -> time of the last reaction
    state.recent = new Map(); // category -> files used lately
    state.sent = 0;
    state.last = "";
    state.lastError = "";
    state.matcher = null;
    state.matcherKey = null;
    running = bot;
  },
  teardown() {
    running = null;
  },

  events: {
    messageCreate: (bot, message) => onMessage(bot, message),
  },

  commands: [
    {
      name: "react",
      help: "Post a reaction picture: !react [category]",
      args: ["category:rest?"],
      async run(ctx, category) {
        const bot = ctx.bot;
        if (!allowed(bot, ctx.message)) return;
        const asked = String(category ?? "").trim();
        let cat = asked ? resolveCategory(asked) : "any";
        if (cat === null) return ctx.send(`Categories: ${CATEGORIES.join(", ")}`);
        if (cat === "any") cat = CATEGORIES[Math.floor(Math.random() * CATEGORIES.length)];
        const who = ctx.author?.displayName ?? ctx.author?.user?.username ?? "someone";
        if (!(await deliver(bot, ctx.message, cat, `asked for by ${who}`, true))) {
          return ctx.send(`I couldn't get a ${cat} picture. ${stateOf(bot).lastError || "Check the picture settings."}`);
        }
      },
    },
    {
      name: "reactions",
      help: "Show the reaction categories and the trigger settings",
      async run(ctx) {
        const bot = ctx.bot;
        if (!allowed(bot, ctx.message)) return;
        const c = cfg(bot);
        const m = matcher(bot);
        const lines = [
          `**Reactions** — mode ${m.mode}, words ${pct(m.chance)}%, categories ${pct(m.categoryChance)}%, cooldown ${num(bot, "cooldown", 20)}s`,
          `Categories: ${[...m.allowed].sort().join(", ")}`,
        ];
        for (const r of m.rules.slice(0, 12)) {
          lines.push(`• ${r.category}${r.chance !== null ? ` @${pct(r.chance)}%` : ""}: ${r.phrases.join(", ")}`);
        }
        await ctx.send(lines.join("\n").slice(0, 3800));
      },
    },
    {
      name: "reactadd",
      help: "Owners: !reactadd <category> <word or phrase>",
      args: ["category?", "phrase:rest?"],
      async run(ctx, category, phrase) {
        const cat = category ? resolveCategory(category) : null;
        const words = String(phrase ?? "");
        if (cat === null || !words.trim()) {
          return ctx.send(`Use \`!reactadd happy good news\`. Categories: ${CATEGORIES.join(", ")}`);
        }
        await editRules(ctx, (t) => [addPhrase(t, cat, words), true]);
      },
    },
    {
      name: "reactremove",
      help: "Owners: !reactremove <category> <word or phrase>",
      args: ["category?", "phrase:rest?"],
      async run(ctx, category, phrase) {
        const cat = category ? resolveCategory(category) : null;
        const words = String(phrase ?? "");
        if (cat === null || !words.trim()) return ctx.send("Use `!reactremove happy good news`.");
        await editRules(ctx, (t) => removePhrase(t, cat, words));
      },
    },
  ],

  /** The dashboard's page for this module (the same shape as the Python and Rust bots). */
  dashboardPanel(guild) {
    void guild;
    const bot = running;
    if (!bot) return { title: "Anime reactions", refresh: 30, sections: [] };
    const m = matcher(bot);
    const state = stateOf(bot);
    const have = CATEGORIES.reduce((n, c) => n + localFiles(bot, c).length, 0);
    const sections = [{
      type: "status",
      items: [
        { label: "Mode", value: m.mode },
        { label: "Chance", value: `${pct(m.chance)}% words · ${pct(m.categoryChance)}% categories` },
        { label: "Pictures", value: have > 0 ? `${have} on this computer` : "online, cached when used", tone: "green" },
        { label: "Sent", value: state.sent ?? 0 },
        { label: "Last", value: state.last || "—" },
      ],
    }];
    const notes = [...m.problems];
    if (state.lastError) notes.push(`Last problem: ${state.lastError}`);
    if (notes.length) sections.push({ type: "text", text: notes.join("\n") });
    sections.push({
      type: "list",
      title: "Trigger words",
      items: m.rules.map((r) => ({
        title: r.category,
        detail: r.phrases.join(", ").slice(0, 160),
        tag: `${pct(r.chance ?? m.chance)}%`,
      })),
    });
    return { title: "Anime reactions", refresh: 30, sections };
  },
};

function field(key, label, type, help = "", { options = [], min = null, max = null, private: priv = false } = {}) {
  const f = { path: `${ID}.${key}`, label, type, help, options, restart: false, min, max };
  if (priv) f.private = true;
  return f;
}

/** What the dashboard's Settings page shows for this module. */
function fieldList() {
  return [
    field("mode", "Trigger mode", "enum", "words: only your trigger lines. category: mentioning a mood is enough. both: your words first, then the mood.", { options: ["both", "words", "category"] }),
    field("triggers", "Trigger words", "longtext", "One line per category: “happy: yay, good news”. Add @chance to a line (“sad@80: rip”). Use “any” for a random category. A line starting with # is off."),
    field("chance", "Chance for your words (%)", "int", "", { min: 0, max: 100 }),
    field("category_chance", "Chance for the general mode (%)", "int", "", { min: 0, max: 100 }),
    field("categories", "Categories allowed", "list", "Leave empty for all 15. Limits the general mode and random picks."),
    field("whole_words", "Match whole words only", "bool", "Off: “yay” also fires inside “yayyy”."),
    field("cooldown", "Cooldown per channel (seconds)", "int", "", { min: 0, max: 3600 }),
    field("max_length", "Ignore messages longer than", "int", "", { min: 20, max: 4000 }),
    field("channels", "Only in these channels", "list", ""),
    field("allow_dms", "Also in DMs", "bool", ""),
    field("reply", "Reply to the message", "bool", ""),
    field("source", "Pictures from", "enum", "auto: your folder when the category has pictures there, else download. local: only your folder. online: only download.", { options: ["auto", "local", "online"] }),
    field("header_text", "Text under the header", "text", "Optional line in the embed under the category title. {user} is the person's name."),
    field("images_dir", "Picture folder", "text", "Folders named like the categories, each with pictures. Blank: data/reactions/images"),
    field("base_url", "Picture host", "text", "Where the pictures are downloaded from, as <host>/<category>/<picture>. Default: this marketplace.", { private: true }),
    field("max_mb", "Largest picture (MB)", "number", "", { min: 0.5, max: 50 }),
  ];
}

export const fields = fieldList();
