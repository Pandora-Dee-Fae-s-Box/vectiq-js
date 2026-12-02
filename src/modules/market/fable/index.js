// Fable (marketplace `fable`) as a Mudae-style gacha: roll characters, react to claim them, collect, wish, trade,
// steal and merge. Ported from the module's cog.py (and vectiq-rs's fable.rs): the same commands, settings, wording
// and its own SQLite save in <data>/fable/fable.db. Every reply is Python's; only the API calls differ.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { embed, fail, ok } from "../../../utils/embeds.js";
import { reactionInfo } from "../../../utils/reactions.js";
import { InsufficientFunds } from "../../../stores/index.js";
import { Catalog, SHOP, VALUE, mergeGroup, stars, starRun, stealChance, wait, window } from "./engine.js";
import { FableStore } from "./store.js";

const ID = "fable";
let moduleBot = null; // the dashboard's panel call has no bot argument; setup remembers it
const CONFIRM = "✅";
const MAX_PICTURE = 900_000;
const CATALOG = new Catalog();
const now = () => Date.now() / 1000;
const MENTION = /^(?:nostr:)?@?npub1[0-9a-z]+$/;

const DEFAULTS = {
  rolls_per_hour: 10, claim_cooldown_hours: 3, claim_window_seconds: 30, wish_priority_seconds: 10,
  claim_emoji: "💖", channels: [], skip_owned: false, allow_trading: true, allow_stealing: true,
  steal_cost: 50, steal_cooldown_hours: 24, allow_merging: true, allow_shop: true, daily_coins: 100, page_size: 10,
};

const cfg = (bot) => ({ ...DEFAULTS, ...(bot.config.get(ID, {}) ?? {}) });
const num = (bot, key, dflt) => {
  const v = Number(cfg(bot)[key]);
  return Number.isFinite(v) ? v : dflt;
};
const flag = (bot, key, dflt = true) => (key in cfg(bot) ? !!cfg(bot)[key] : dflt);
const claimEmoji = (bot) => String(cfg(bot).claim_emoji || "💖");

const stateOf = (bot) => bot.loaded.get(ID)?.state ?? {};
function storeOf(bot) {
  const state = stateOf(bot);
  if (!state.store) state.store = new FableStore(join(bot.config.dataDir, ID, `${ID}.db`));
  return state.store;
}
const rngOf = (bot) => stateOf(bot).rng ?? Math.random;

const money = (bot, n) => `${bot.config.get("economy.currency_symbol", "🪙") || "🪙"} ${Number(n).toLocaleString("en-US")}`;
const economyOn = (bot) => bot.loaded.has("economy");

function displayName(bot, guild, uid) {
  const member = guild?.members?.resolve?.(uid) ?? guild?.members?.cache?.get?.(uid) ?? null;
  const name = member?.displayName ?? member?.user?.username ?? storeOf(bot).player(String(guild?.id ?? ""), uid, "").name;
  return name || "someone";
}

function me(ctx) {
  const author = ctx.author ?? ctx.message.author;
  const name = author?.displayName ?? author?.user?.username ?? "someone";
  return [String(ctx.guild?.id ?? ""), String(author.id), name];
}

/** Play is only in the configured channels (and inside a community the bot serves). */
function allowedIn(bot, guild, channel) {
  if (!guild || !bot.serves(guild)) return false;
  const wanted = (cfg(bot).channels ?? []).map((c) => String(c).toLowerCase()).filter((c) => c.trim());
  if (!wanted.length) return true;
  const name = String(channel?.name ?? "").toLowerCase(), id = String(channel?.id ?? "").toLowerCase();
  return wanted.some((w) => w === id || name.includes(w));
}
const here = (ctx) => allowedIn(ctx.bot, ctx.guild, ctx.channel);

async function balance(bot, gid, uid) {
  if (economyOn(bot)) return bot.stores.economy.wallet(gid, uid, { start: Number(bot.config.get("economy.start_balance", 0) || 0) }).balance;
  return storeOf(bot).player(gid, uid, "").coins;
}

/** Add (or take) coins: the bot's wallet when the economy is on, Fable's own otherwise. null when short. */
async function change(bot, gid, uid, amount, reason) {
  if (economyOn(bot)) {
    try {
      return bot.stores.economy.adjust(gid, uid, amount, `fable:${reason}`, { start: Number(bot.config.get("economy.start_balance", 0) || 0) });
    } catch (e) {
      if (e instanceof InsufficientFunds) return null;
      throw e;
    }
  }
  const store = storeOf(bot);
  if (store.player(gid, uid, "").coins + amount < 0) return null;
  return store.addCoins(gid, uid, amount);
}

/** (player, rolls left, seconds until the allowance renews). Renews hourly, from the first roll. */
function allowance(bot, gid, uid, name = "") {
  const store = storeOf(bot);
  let p = store.player(gid, uid, name);
  const [due, left] = window(now(), p.window_start, 1);
  if (due && p.rolls_used) {
    store.update(gid, uid, { rolls_used: 0, window_start: 0 });
    p = store.player(gid, uid, "");
  }
  const per = Math.trunc(num(bot, "rolls_per_hour", 10));
  return [p, Math.max(0, per - p.rolls_used), left];
}

/** The first npub in `text` (an npub, nostr:npub or @npub) and the text without it. */
function splitMention(text) {
  let person = null;
  const rest = [];
  for (const word of String(text ?? "").split(/\s+/).filter(Boolean)) {
    const bare = word.replace(/^nostr:/, "").replace(/^@/, "").replace(/[^0-9a-zA-Z]+$/, "");
    if (!person && MENTION.test(word.replace(/[^0-9a-zA-Z:]+$/, "")) && bare.startsWith("npub1")) {
      person = bare;
      continue;
    }
    if (!/^(?:nostr:)?@?npub1/.test(word) && !word.startsWith("<@")) rest.push(word);
  }
  return [person, rest.join(" ")];
}

function mine(bot, gid, uid, query) {
  const chars = storeOf(bot).ownedBy(gid, uid).map((id) => CATALOG.byId.get(id)).filter(Boolean);
  const q = query.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const exact = chars.filter((c) => c.key === q);
  return exact.length ? exact : chars.filter((c) => q && c.key.includes(q));
}

// -- pictures and cards ------------------------------------------------------------------------------------------

/** The character's picture, downloaded once into the data folder (under 1 MB, or shrunk to be). */
async function picture(bot, char) {
  const dir = join(bot.config.dataDir, ID, "images");
  const ext = ((char.pic.split(".").at(-1) || "jpg")).toLowerCase();
  for (const e of [ext, "jpg"]) {
    const path = join(dir, `${char.id}.${e}`);
    if (existsSync(path)) return { data: readFileSync(path), name: basename(path) };
  }
  const fetchFn = bot.fetch ?? fetch;
  const r = await fetchFn(CATALOG.url(char), { headers: { "user-agent": "vectiq-fable" }, signal: AbortSignal.timeout(25_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  let data = Buffer.from(await r.arrayBuffer());
  let name = `${char.id}.${ext}`;
  if (data.length > MAX_PICTURE) {
    try {
      const { default: sharp } = await import("sharp");
      data = await sharp(data).resize(512, 768, { fit: "inside" }).jpeg({ quality: 85 }).toBuffer();
      name = `${char.id}.jpg`;
    } catch {
      // no sharp: keep the picture as it came
    }
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), data);
  return { data, name };
}

/** A card: name, series, stars and extra lines, the picture, then the footer. */
async function sendCard(bot, channel, char, lines = "", footer = "", replyTo = null) {
  const e = {
    title: char.name,
    description: [char.series, `**${stars(char.stars)}**`, lines].filter(Boolean).join("\n"),
    footer: { text: ["Fable", footer].filter(Boolean).join(" · ") },
  };
  let file = null;
  try {
    const pic = await picture(bot, char);
    e.image = { url: `attachment://${pic.name}` };
    file = { attachment: pic.data, name: pic.name };
  } catch (err) {
    stateOf(bot).lastError = `${char.name}: ${err.message}`;
    console.warn(`[fable] no picture for ${char.name}: ${err.message}`);
  }
  const payload = { embeds: [e], ...(file ? { files: [file] } : {}) };
  if (replyTo?.id) payload.reply = { messageReference: replyTo.id, failIfNotExists: false };
  return channel.send(payload);
}

/** One look for every reply: views are embeds, results are ✅ / ❌ / ⏳ lines, as in the other bots. */
async function view(ctx, title, body = "", footer = "", fields = []) {
  return ctx.send({ embed: embed(title, body, { fields: fields.map(([n, v, i]) => [n, v, i]), footer: ["Fable", footer].filter(Boolean).join(" · ") }) });
}

async function confirm(ctx, title, text, user, run) {
  const sent = await ctx.send({ embed: { title, description: text, footer: { text: `Fable · React ${CONFIRM} within 45s to confirm` } } });
  if (!sent?.id) return;
  stateOf(ctx.bot).pending.set(String(sent.id), { user, expires: now() + 45, run });
  await sent.react?.(CONFIRM).catch(() => {});
}

// -- rolling and claiming ---------------------------------------------------------------------------------------

async function tryClaim(bot, channel, roll, user, loud) {
  const char = CATALOG.byId.get(roll.char_id);
  if (!char || roll.claimed_by) return;
  const store = storeOf(bot);
  const t = now();
  if (t - roll.at > num(bot, "claim_window_seconds", 30)) {
    if (loud) await channel.send(fail("That roll has expired. Roll again!"));
    return;
  }
  if (store.owner(roll.guild, char.id)) return;
  const wishers = store.wishers(roll.guild, char.id);
  const priority = num(bot, "wish_priority_seconds", 10);
  if (wishers.length && !wishers.includes(user) && t - roll.at < priority) {
    if (loud) await channel.send(`⏳ ${char.name} is wished by someone, who gets first pick for ${Math.trunc(priority - (t - roll.at)) + 1}s.`);
    return;
  }
  const p = store.player(roll.guild, user, "");
  const readyIn = p.last_claim + num(bot, "claim_cooldown_hours", 3) * 3600 - t;
  if (readyIn > 0) {
    const state = stateOf(bot);
    const key = `${roll.guild}|${user}`;
    state.notice ??= new Map();
    if (t - (state.notice.get(key) ?? 0) > 20) {
      state.notice.set(key, t);
      await channel.send(`⏳ ${p.name || "You"} can claim again in **${wait(readyIn)}**.`);
    }
    return;
  }
  if (!store.markClaimed(roll.message_id, user) || !store.claim(roll.guild, char.id, user)) return;
  store.update(roll.guild, user, { last_claim: t, last_seen: t });
  store.log(roll.guild, user, "claim", char.id);
  await channel.send(ok(`**${p.name || "Someone"}** claimed **${char.name}** (${stars(char.stars)}) from ${char.series}! ${claimEmoji(bot)}`));
}

export default {
  name: ID,
  label: "Fable",
  group: "Fun",
  help: "A Mudae-style character gacha: !roll anime characters, react to claim them, then collect, wish, trade, steal and merge.",
  provides: "",

  /** What the dashboard lists: name, label, help, group, slot and the settings fields. */
  meta: () => ({
    name: ID, label: "Fable",
    help: "A Mudae-style character gacha: !roll anime characters, react to claim them, then collect, wish, trade, steal and merge.",
    group: "Fun", slot: ID, fields: [
      { path: "fable.rolls_per_hour", label: "Rolls per hour", type: "int", help: "How many !roll each person gets per hour", options: [], restart: false, min: 1, max: 100 },
      { path: "fable.claim_cooldown_hours", label: "Hours between claims", type: "number", help: "Each person can claim one character per this many hours", options: [], restart: false, min: 0, max: 48 },
      { path: "fable.claim_window_seconds", label: "Seconds to claim a roll", type: "int", help: "How long a rolled character can be claimed", options: [], restart: false, min: 5, max: 600 },
      { path: "fable.wish_priority_seconds", label: "Wish priority (seconds)", type: "int", help: "People who wished for a character get this long to claim it first", options: [], restart: false, min: 0, max: 120 },
      { path: "fable.claim_emoji", label: "Claim emoji", type: "text", help: "React with this to claim", options: [], restart: false, min: null, max: null },
      { path: "fable.channels", label: "Play only in these channels", type: "list", help: "Channel names or ids. Empty means everywhere.", options: [], restart: false, min: null, max: null },
      { path: "fable.skip_owned", label: "Avoid characters that are already owned", type: "bool", help: "Rolls pick unowned characters when there are any", options: [], restart: false, min: null, max: null },
      { path: "fable.allow_trading", label: "Allow !givechar and !trade", type: "bool", help: "", options: [], restart: false, min: null, max: null },
      { path: "fable.allow_stealing", label: "Allow !steal", type: "bool", help: "", options: [], restart: false, min: null, max: null },
      { path: "fable.steal_cost", label: "Coins per steal attempt", type: "int", help: "", options: [], restart: false, min: 0, max: 10000 },
      { path: "fable.steal_cooldown_hours", label: "Hours between steal attempts", type: "number", help: "", options: [], restart: false, min: 0, max: 720 },
      { path: "fable.allow_merging", label: "Allow !merge", type: "bool", help: "", options: [], restart: false, min: null, max: null },
      { path: "fable.allow_shop", label: "Allow !fshop", type: "bool", help: "", options: [], restart: false, min: null, max: null },
      { path: "fable.daily_coins", label: "Coins from !fdaily (only when Vectiq's economy is off)", type: "int", help: "", options: [], restart: false, min: 0, max: 100000 },
      { path: "fable.page_size", label: "Characters per !harem page", type: "int", help: "", options: [], restart: false, min: 3, max: 25 },
    ],
  }),

  setup(bot, state) {
    moduleBot = bot;
    state.store = new FableStore(join(bot.config.dataDir, ID, `${ID}.db`));
    state.pending = new Map(); // message id -> a confirmation waiting for ✅
    state.notice = new Map(); // guild|user -> when they were last told about the claim cooldown
    state.lastError = "";
    state.rng = Math.random;
  },
  teardown: (bot, state) => {
    state.store?.close();
    if (moduleBot === bot) moduleBot = null;
  },

  events: {
    async messageReactionAdd(bot, reaction, user, state = stateOf(bot)) {
      const r = reactionInfo(reaction, user);
      if (r.userId === String(bot.client.user?.id)) return;
      const pending = state.pending ?? stateOf(bot).pending;
      const offer = pending?.get(r.messageId);
      if (offer && r.emoji === CONFIRM && offer.user === r.userId) {
        pending.delete(r.messageId);
        if (now() <= offer.expires) await offer.run();
        return;
      }
      if (r.emoji !== claimEmoji(bot)) return;
      const store = storeOf(bot);
      const roll = store.roll(r.messageId);
      if (!roll) return;
      const guild = r.guild ?? bot.client.guilds.cache.get(roll.guild);
      const channel = r.channel ?? guild?.channels?.resolve?.(roll.channel);
      if (!channel || !allowedIn(bot, guild, channel)) return;
      store.player(roll.guild, r.userId, guild?.members?.resolve?.(r.userId)?.displayName ?? "");
      await tryClaim(bot, channel, roll, r.userId, false);
    },
  },

  /** The dashboard's panel for this module (same shape as the Python and Rust bots). */
  dashboardPage: { label: "Fable", icon: "🎴", scope: "bot", owner_only: true },
  dashboardPanel(guild = null) {
    const bot = moduleBot;
    if (!bot) return { title: "Fable", refresh: 20, sections: [] };
    const store = storeOf(bot);
    const [players, owned, rolls, claims] = store.stats(guild ? String(guild.id) : null);
    const sections = [{ type: "status", items: [
      { label: "Characters", value: `${CATALOG.chars.length} in the pool` },
      { label: "Players", value: players }, { label: "Owned", value: owned }, { label: "Rolls", value: rolls },
      { label: "Claims", value: claims }, { label: "Rolls an hour", value: Math.trunc(num(bot, "rolls_per_hour", 10)) },
    ] }];
    if (stateOf(bot).lastError) sections.push({ type: "text", text: `Last problem: ${stateOf(bot).lastError}` });
    const rows = store.recent(10).map((r) => {
      const c = CATALOG.byId.get(r.char_id);
      const when = new Date(r.at * 1000).toLocaleString("en-US", { month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" });
      return { title: `${r.what}: ${c?.name ?? "?"}`, detail: when, tag: c ? starRun(c.stars) : "" };
    });
    if (rows.length) sections.push({ type: "list", title: "Latest", items: rows });
    return { title: "Fable", refresh: 20, sections };
  },

  commands: [
    {
      name: "roll", aliases: ["w", "pull"], help: "Roll a random character, react to claim it",
      async run(ctx) {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        const [gid, uid, name] = me(ctx);
        const [p, left, w] = allowance(bot, gid, uid, name);
        if (left <= 0) return void ctx.send(`⏳ No rolls left. They come back in **${wait(w)}**. \`${ctx.prefix}fshop\` sells a reset.`);
        const store = storeOf(bot);
        const t = now();
        store.update(gid, uid, { rolls_used: p.rolls_used + 1, window_start: p.window_start || t, last_seen: t });
        const atLeast = p.guarantee || 1;
        if (p.guarantee) store.update(gid, uid, { guarantee: 0 });
        const rng = rngOf(bot);
        const starCount = CATALOG.rollStars(rng, atLeast);
        const char = CATALOG.pick(rng, starCount, flag(bot, "skip_owned", false) ? store.taken(gid) : null);
        if (!char) return void ctx.send(fail(`There are no ${starCount}★ characters.`));
        const owner = store.owner(gid, char.id);
        const windowSeconds = Math.trunc(num(bot, "claim_window_seconds", 30));
        const wishers = [...new Set(store.wishers(gid, char.id).filter((u) => u !== owner).map((u) => displayName(bot, ctx.guild, u)))].sort();
        const lines = wishers.length ? `💫 Wished by ${wishers.join(", ")}` : "";
        const foot = owner ? `Belongs to ${displayName(bot, ctx.guild, owner)}` : `${claimEmoji(bot)} React here to claim · ${windowSeconds}s · ${left - 1} roll(s) left`;
        const sent = await sendCard(bot, ctx.channel, char, lines, foot);
        if (!sent?.id) return;
        store.addRoll(String(sent.id), gid, String(ctx.channel.id), char.id, uid);
        store.log(gid, uid, "roll", char.id);
        if (!owner) await sent.react?.(claimEmoji(bot)).catch(() => {});
      },
    },
    {
      name: "claim", help: "Claim the latest roll in this channel",
      async run(ctx) {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        const [gid, uid, name] = me(ctx);
        const store = storeOf(bot);
        store.player(gid, uid, name);
        const roll = store.latestRoll(String(ctx.channel.id));
        if (!roll || roll.guild !== gid) return void ctx.send(fail(`Nothing to claim here. \`${ctx.prefix}roll\` first.`));
        await tryClaim(bot, ctx.channel, roll, uid, true);
      },
    },
    {
      name: "harem", aliases: ["mm", "collection"], help: "Your characters: !harem [@person] [page]", args: ["args:rest?"],
      async run(ctx, args = "") {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        const [gid, uid, name] = me(ctx);
        const [person, rest] = splitMention(args);
        const target = person ?? uid;
        const who = person ? displayName(bot, ctx.guild, person) : name;
        const page = Math.max(1, Number(rest.split(/\s+/).filter(Boolean).at(-1)) || 1);
        const owned = storeOf(bot).ownedBy(gid, target).map((id) => CATALOG.byId.get(id)).filter(Boolean);
        if (!owned.length) return void ctx.send(fail(`${who} has no characters yet. \`${ctx.prefix}roll\` and claim some!`));
        owned.sort((a, b) => b.stars - a.stars || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        const size = Math.max(1, Math.trunc(num(bot, "page_size", 10)));
        const pages = Math.ceil(owned.length / size);
        const p = Math.min(page, pages);
        const rows = owned.slice((p - 1) * size, p * size).map((c) => `${starRun(c.stars)} **${c.name}** · ${c.series}`);
        const more = p < pages ? ` · ${ctx.prefix}harem ${p + 1} for more` : "";
        await view(ctx, `🎴 ${who}'s characters (${owned.length})`, rows.join("\n"), `Page ${p}/${pages}${more}`);
      },
    },
    {
      name: "im", aliases: ["character", "info"], help: "Look up a character: !im <name>", args: ["name:rest?"],
      async run(ctx, name = "") {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        const [gid] = me(ctx);
        const found = CATALOG.find(name, 8);
        if (!found.length) return void ctx.send(fail("I don't know that character."));
        const char = found[0];
        const owner = storeOf(bot).owner(gid, char.id);
        const foot = owner ? `Belongs to ${displayName(bot, ctx.guild, owner)}` : "Nobody has them yet";
        const also = found.length > 1 ? `Also: ${found.slice(1, 5).map((c) => c.name).join(", ")}` : "";
        await sendCard(bot, ctx.channel, char, also, foot, ctx.message);
      },
    },
    {
      name: "wish", aliases: ["wishlist"], help: "Wishes: !wish add|remove <name>, !wish", args: ["text:rest?"],
      async run(ctx, text = "") {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        const [gid, uid, name] = me(ctx);
        const store = storeOf(bot);
        store.player(gid, uid, name);
        const [verb, ...restWords] = String(text ?? "").trim().split(/\s+/).filter(Boolean);
        const rest = restWords.join(" ");
        if (["add", "remove", "del"].includes((verb ?? "").toLowerCase()) && rest) {
          const found = CATALOG.find(rest, 8);
          if (!found.length) return void ctx.send(fail("I don't know that character."));
          const on = verb.toLowerCase() === "add";
          store.wish(gid, uid, found[0].id, on);
          return void ctx.send(ok(`${on ? "Wishing for" : "No longer wishing for"} **${found[0].name}**. ${on ? "You get first pick when they show up." : ""}`));
        }
        const wishes = store.wishes(gid, uid).map((id) => CATALOG.byId.get(id)).filter(Boolean);
        if (!wishes.length) return void ctx.send(fail(`No wishes yet. \`${ctx.prefix}wish add <name>\``));
        await view(ctx, "💫 Your wishes", wishes.map((c) => `${starRun(c.stars)} **${c.name}** · ${c.series}`).join("\n"), `${ctx.prefix}wish remove <name>`);
      },
    },
    {
      name: "party", help: "Your party of five: !party, !party <1-5> <name>, !party clear <1-5>", args: ["text:rest?"],
      async run(ctx, text = "") {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        const [gid, uid, name] = me(ctx);
        const store = storeOf(bot);
        store.player(gid, uid, name);
        const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(String(text ?? "").trim());
        const first = (m?.[1] ?? "").toLowerCase(), rest = (m?.[2] ?? "").trim();
        if (first === "clear" && ["1", "2", "3", "4", "5"].includes(rest.split(/\s+/)[0])) {
          store.setParty(gid, uid, Number(rest.split(/\s+/)[0]), null);
        } else if (["1", "2", "3", "4", "5"].includes(first) && rest) {
          const found = mine(bot, gid, uid, rest);
          if (!found.length) return void ctx.send(fail("You don't have a character called that."));
          store.setParty(gid, uid, Number(first), found[0].id);
        }
        const slots = store.party(gid, uid);
        const rows = [];
        for (let slot = 1; slot <= 5; slot++) {
          const c = CATALOG.byId.get(slots.get(slot));
          rows.push(`${slot}. ${c ? `${starRun(c.stars)} **${c.name}** · ${c.series}` : "—"}`);
        }
        await view(ctx, "⚔️ Your party", rows.join("\n"), `${ctx.prefix}party <1-5> <name>`);
      },
    },
    {
      name: "givechar", aliases: ["gift"], help: "Give a character away: !givechar @person <name>", args: ["text:rest?"],
      async run(ctx, text = "") {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        if (!flag(bot, "allow_trading")) return void ctx.send(fail("Trading is off here."));
        const [gid, uid] = me(ctx);
        const [person, rest] = splitMention(text);
        if (!person || !rest) return void ctx.send(fail(`Use \`${ctx.prefix}givechar @person <character>\`.`));
        const found = mine(bot, gid, uid, rest);
        if (!found.length) return void ctx.send(fail("You don't have a character called that."));
        if (person === uid) return void ctx.send(fail("That's you!"));
        const store = storeOf(bot);
        const char = found[0];
        store.player(gid, person, displayName(bot, ctx.guild, person));
        store.transfer(gid, char.id, person);
        store.log(gid, uid, "give", char.id);
        await ctx.send(ok(`**${char.name}** now belongs to ${displayName(bot, ctx.guild, person)}. 🎁`));
      },
    },
    {
      name: "trade", help: "Trade: !trade @person <yours> / <theirs>", args: ["text:rest?"],
      async run(ctx, text = "") {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        if (!flag(bot, "allow_trading")) return void ctx.send(fail("Trading is off here."));
        const [gid, uid, name] = me(ctx);
        const [person, rest] = splitMention(text);
        if (!person || !rest.includes("/")) return void ctx.send(fail(`Use \`${ctx.prefix}trade @person <your character> / <their character>\`.`));
        const [mineQuery, theirsQuery] = rest.split("/").map((s) => s.trim());
        const other = person;
        const oname = displayName(bot, ctx.guild, other);
        const store = storeOf(bot);
        store.player(gid, other, oname);
        const [a, b] = [mine(bot, gid, uid, mineQuery), mine(bot, gid, other, theirsQuery)];
        if (!a.length || !b.length || other === uid) return void ctx.send(fail("Both of you need to own the characters named."));
        const [ca, cb] = [a[0], b[0]];
        const run = async () => {
          const st = storeOf(bot);
          if (st.owner(gid, ca.id) !== uid || st.owner(gid, cb.id) !== other) return void ctx.channel.send(fail("The trade fell through: ownership changed."));
          st.transfer(gid, ca.id, other);
          st.transfer(gid, cb.id, uid);
          st.log(gid, uid, "trade", ca.id);
          await ctx.channel.send(ok(`Traded **${ca.name}** ↔ **${cb.name}**. 🔁`));
        };
        await confirm(ctx, "🔁 Trade offer", `${name} offers **${ca.name}** (${stars(ca.stars)}) for ${oname}'s **${cb.name}** (${stars(cb.stars)}). ${oname}, do you accept?`, other, run);
      },
    },
    {
      name: "steal", help: "Try to steal a character from someone: !steal <name>", args: ["name:rest?"],
      async run(ctx, query = "") {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        if (!flag(bot, "allow_stealing")) return void ctx.send(fail("Stealing is off here."));
        const [gid, uid, uname] = me(ctx);
        const store = storeOf(bot);
        const p = store.player(gid, uid, uname);
        const char = CATALOG.find(query, 8).find((c) => store.owner(gid, c.id));
        if (!char) return void ctx.send(fail("Nobody owns a character like that."));
        const owner = store.owner(gid, char.id);
        if (owner === uid) return void ctx.send(fail("That one's already yours."));
        const t = now();
        const cool = p.last_steal + num(bot, "steal_cooldown_hours", 24) * 3600 - t;
        if (cool > 0) return void ctx.send(`⏳ You can try stealing again in **${wait(cool)}**.`);
        const cost = Math.trunc(num(bot, "steal_cost", 50));
        if (cost && (await change(bot, gid, uid, -cost, "steal")) === null) {
          return void ctx.send(fail(`Stealing costs **${money(bot, cost)}**; you have ${money(bot, await balance(bot, gid, uid))}.`));
        }
        const seen = store.player(gid, owner, "").last_seen;
        const inactive = seen ? (t - seen) / 86400 : 30;
        const chance = stealChance(char.stars, inactive);
        store.update(gid, uid, { last_steal: t, last_seen: t });
        if (Math.floor(rngOf(bot)() * 100) < chance) {
          store.transfer(gid, char.id, uid);
          store.log(gid, uid, "steal", char.id);
          await ctx.send(ok(`Stolen! (**${chance}%** chance) **${char.name}** is yours now. 🥷`));
        } else {
          store.log(gid, uid, "steal-failed", char.id);
          await ctx.send(fail(`${displayName(bot, ctx.guild, owner)} noticed. (**${chance}%** chance) Better luck next time.`));
        }
      },
    },
    {
      name: "merge", help: "Merge five characters into one of a higher rating: !merge <2-5>", args: ["target:int=0"],
      async run(ctx, target = 0) {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        if (!flag(bot, "allow_merging")) return void ctx.send(fail("Merging is off here."));
        const [gid, uid, name] = me(ctx);
        const store = storeOf(bot);
        const owned = store.ownedBy(gid, uid).map((id) => CATALOG.byId.get(id)).filter(Boolean);
        const protectedIds = new Set(store.party(gid, uid).values());
        const group = mergeGroup(owned, target, protectedIds);
        if (!group) {
          return void ctx.send(fail(`Use \`${ctx.prefix}merge <2-5>\`. It takes five ${Math.max(1, target - 1)}★ characters (not in your party) to make one new ${target}★.`));
        }
        const free = (CATALOG.byStars.get(target) ?? []).filter((c) => !store.owner(gid, c.id));
        if (!free.length) return void ctx.send(fail(`Every ${target}★ character already has an owner.`));
        const run = async () => {
          const st = storeOf(bot);
          if (group.some((c) => st.owner(gid, c.id) !== uid)) return void ctx.channel.send(fail("The merge fell through: you no longer own all five."));
          const still = free.filter((c) => !st.owner(gid, c.id));
          const pool = still.length ? still : free;
          const char = pool[Math.floor(rngOf(bot)() * pool.length)];
          for (const c of group) st.release(gid, c.id);
          st.claim(gid, char.id, uid);
          st.log(gid, uid, "merge", char.id);
          await sendCard(bot, ctx.channel, char, `Merged from ${group.map((c) => c.name).join(", ")}`, `New for ${name}`);
        };
        await confirm(ctx, "🧬 Merge", `Merge ${group.map((c) => `**${c.name}**`).join(", ")} into a random **${target}★** character?`, uid, run);
      },
    },
    {
      name: "divorce", aliases: ["release"], help: "Release a character for coins: !divorce <name>", args: ["name:rest?"],
      async run(ctx, query = "") {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        const [gid, uid] = me(ctx);
        const found = query ? mine(bot, gid, uid, query) : [];
        if (!found.length) return void ctx.send(fail("You don't have a character called that."));
        const char = found[0];
        const value = VALUE[char.stars] ?? 0;
        const run = async () => {
          const st = storeOf(bot);
          if (st.owner(gid, char.id) !== uid) return;
          st.release(gid, char.id);
          const coins = (await change(bot, gid, uid, value, "release")) ?? 0;
          st.log(gid, uid, "release", char.id);
          await ctx.channel.send(ok(`**${char.name}** is free again. You got **${money(bot, value)}** (${money(bot, coins)} total).`));
        };
        await confirm(ctx, "👋 Release", `Release **${char.name}** (${stars(char.stars)}) for **${money(bot, value)}**?`, uid, run);
      },
    },
    {
      name: "fdaily", aliases: ["fabledaily"], help: "Daily coins (only when Vectiq's economy is off)",
      async run(ctx) {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        if (economyOn(bot)) return void ctx.send(fail(`Fable uses your wallet: \`${ctx.prefix}daily\` collects coins, \`${ctx.prefix}bal\` shows them.`));
        const [gid, uid, name] = me(ctx);
        const store = storeOf(bot);
        const p = store.player(gid, uid, name);
        const t = now();
        const left = p.daily_at + 20 * 3600 - t;
        if (left > 0) return void ctx.send(`⏳ Come back in **${wait(left)}** for more.`);
        const amount = Math.trunc(num(bot, "daily_coins", 100));
        const coins = store.addCoins(gid, uid, amount);
        store.update(gid, uid, { daily_at: t });
        await ctx.send(ok(`You got **${money(bot, amount)}**. You have ${money(bot, coins)}.`));
      },
    },
    {
      name: "tu", aliases: ["rolls", "status"], help: "Your rolls, claim and coins",
      async run(ctx) {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        const [gid, uid, name] = me(ctx);
        const [p, left, w] = allowance(bot, gid, uid, name);
        const per = Math.trunc(num(bot, "rolls_per_hour", 10));
        const readyIn = p.last_claim + num(bot, "claim_cooldown_hours", 3) * 3600 - now();
        const fields = [
          ["Rolls", `**${left}/${per}**${w > 0 ? ` · renew in ${wait(w)}` : ""}`, true],
          ["Claim", readyIn <= 0 ? "**ready**" : `in **${wait(readyIn)}**`, true],
          ["Wallet", money(bot, await balance(bot, gid, uid)), true],
          ["Characters", String(storeOf(bot).ownedBy(gid, uid).length), true],
        ];
        if (p.guarantee) fields.push(["Next roll", `**${p.guarantee}★ or better**`, true]);
        await view(ctx, `🎴 ${name}`, "", `${ctx.prefix}roll · ${ctx.prefix}fshop`, fields);
      },
    },
    {
      name: "fshop", aliases: ["fableshop"], help: "See what coins buy",
      async run(ctx) {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        if (!flag(bot, "allow_shop")) return void ctx.send(fail("The shop is closed."));
        const rows = [
          ["reset", "A fresh set of rolls right now"],
          ["guarantee3", "Your next roll is 3★ or better"],
          ["guarantee4", "Your next roll is 4★ or better"],
          ["guarantee5", "Your next roll is a 5★"],
        ];
        await view(ctx, "🛒 Fable shop", rows.map(([k, d]) => `\`${k}\` · **${money(bot, SHOP.get(k))}** · ${d}`).join("\n"), `${ctx.prefix}fbuy <item> · coins come from ${ctx.prefix}daily`);
      },
    },
    {
      name: "fbuy", aliases: ["fablebuy"], help: "Buy from the shop: !fbuy <item>", args: ["item:str?"],
      async run(ctx, item = "") {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        if (!flag(bot, "allow_shop")) return void ctx.send(fail("The shop is closed."));
        const [gid, uid, name] = me(ctx);
        const store = storeOf(bot);
        store.player(gid, uid, name);
        const key = String(item ?? "").toLowerCase();
        const cost = SHOP.get(key);
        if (cost === undefined) return void ctx.send(fail(`No such item. See \`${ctx.prefix}fshop\`.`));
        const left = await change(bot, gid, uid, -cost, `buy-${key}`);
        if (left === null) return void ctx.send(fail(`**${key}** costs **${money(bot, cost)}**; you have ${money(bot, await balance(bot, gid, uid))}.`));
        if (key === "reset") store.update(gid, uid, { rolls_used: 0, window_start: 0 });
        else store.update(gid, uid, { guarantee: Number(key.at(-1)) });
        await ctx.send(ok(`Bought **${key}** for ${money(bot, cost)}. You have ${money(bot, left)} left.`));
      },
    },
    {
      name: "fable", aliases: ["gacha"], help: "How Fable works",
      async run(ctx) {
        if (!here(ctx)) return;
        const bot = ctx.bot;
        const p = ctx.prefix;
        const hours = num(bot, "claim_cooldown_hours", 3);
        const body = `Roll a character with \`${p}roll\`, then react ${claimEmoji(bot)} (or \`${p}claim\`) to take it. ${Math.trunc(num(bot, "rolls_per_hour", 10))} rolls an hour, one claim every ${Number.isInteger(hours) ? hours : hours}h.`;
        await view(ctx, "🎴 Fable", body, "", [
          ["Collect", `\`${p}harem\` · \`${p}im <name>\` · \`${p}wish add <name>\` · \`${p}party\``, false],
          ["Swap", `\`${p}givechar\` · \`${p}trade\` · \`${p}steal\` · \`${p}merge <2-5>\` · \`${p}divorce <name>\``, false],
          ["Coins", `\`${p}tu\` · \`${p}fshop\` · \`${p}fbuy\` · your wallet: \`${p}bal\`, \`${p}daily\``, false],
        ]);
      },
    },
  ],
};
