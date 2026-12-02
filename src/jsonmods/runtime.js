// jsonmods/runtime.py: runs what a JSON module describes (commands, autoresponders, timers). Nothing in the file
// is executed; text is filled from a fixed set of placeholders, so a module from a stranger can only say things,
// react and post on a schedule.
import { embed, nameOf } from "../utils/embeds.js";

const PLACEHOLDER = /\{(settings\.[a-z][a-z0-9_]*|user|mention|args|channel|community|members|prefix)\}/g;

export function fill(text, values, settings) {
  return String(text ?? "").replace(PLACEHOLDER, (whole, key) => {
    if (key.startsWith("settings.")) {
      const v = settings[key.slice(9)];
      if (v === undefined || v === null) return whole;
      return Array.isArray(v) ? v.join(", ") : String(v);
    }
    return values[key] ?? whole;
  });
}

const norm = (s) => String(s).toLowerCase().split(/\s+/).filter(Boolean).join(" ");
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function heard(match, phrases, content) {
  const text = norm(content);
  for (const raw of phrases) {
    const p = norm(raw);
    if (!p) continue;
    if ((match === "contains" && text.includes(p)) || (match === "exact" && text === p) || (match === "startswith" && text.startsWith(p)) ||
      (match === "endswith" && text.endsWith(p)) ||
      (match === "word" && new RegExp(`(?<![\\p{L}\\p{N}_])${escape(p)}(?![\\p{L}\\p{N}_])`, "u").test(text))) return true;
  }
  return false;
}

/** The reply part shared by commands, autoresponders and timers, as the Python format normalises it. */
function say(d) {
  const replies = [...(d.reply ? [d.reply] : []), ...(Array.isArray(d.replies) ? d.replies : d.replies ? [d.replies] : [])].filter((x) => String(x).trim());
  const react = Array.isArray(d.react) ? d.react : d.react ? [d.react] : [];
  return { ...d, replies, react };
}
const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(String);

/** A module file (already checked by the marketplace) in the shape the runtime expects. */
export function normalize(m) {
  return {
    ...m,
    commands: (m.commands ?? []).map((c) => ({ ...say(c), name: String(c.name).toLowerCase(), aliases: list(c.aliases).map((a) => a.toLowerCase()), help: c.help ?? "", roles: list(c.roles), channels: list(c.channels), cooldown: Number(c.cooldown ?? 0) })),
    autoresponders: (m.autoresponders ?? []).map((a) => ({ ...say(a), match: a.match ?? "contains", phrases: list(a.phrases ?? a.phrase), roles: list(a.roles), channels: list(a.channels), cooldown: Number(a.cooldown ?? 60) })),
    timers: (m.timers ?? []).map((t) => say(t)),
    settings: m.settings ?? [],
  };
}

/** Default values of a module's settings, overlaid with its config.yaml section. */
export function settingsOf(bot, module) {
  const defaults = Object.fromEntries((module.settings ?? []).map((s) => [s.key, s.default]));
  const mine = bot.config.get(module.id, {});
  return { ...defaults, ...(mine && typeof mine === "object" ? mine : {}) };
}

function allowed(item, member, channel) {
  const roles = new Set(item.roles.map((r) => r.toLowerCase()));
  if (roles.size && ![...(member?.roles?.cache?.values?.() ?? [])].some((r) => roles.has(String(r.name).toLowerCase()))) return false;
  const chans = new Set(item.channels.map((c) => c.toLowerCase().replace(/^#/, "")));
  if (chans.size) {
    const name = String(channel?.name ?? "").toLowerCase();
    const loose = name.replace(/[^\p{L}\p{N}]/gu, "");
    if (!chans.has(name) && !chans.has(String(channel?.id ?? "")) && ![...chans].some((c) => c.replace(/[^\p{L}\p{N}]/gu, "") === loose)) return false;
  }
  return true;
}

/** Turn a JSON module into a vectiq-js module definition. */
export function build(bot, raw) {
  const module = normalize(raw);
  const cool = new Map();
  const turn = new Map();
  const next = new Map();
  const doneDay = new Map();
  const waiting = (key, seconds) => {
    if (seconds <= 0) return false;
    const t = performance.now() / 1000;
    if ((cool.get(key) ?? 0) > t) return true;
    cool.set(key, t + seconds);
    return false;
  };
  const values = (guild, channel, author, args = "") => ({
    user: nameOf(author), mention: author?.id ? `<@${author.id}>` : nameOf(author), args: args.trim(), channel: String(channel?.name ?? ""),
    community: String(guild?.name ?? ""), members: String(guild?.memberCount ?? ""), prefix: bot.config.prefix,
  });
  const choose = (item, index) => {
    const r = item.replies;
    if (!r.length) return "";
    if (index !== undefined && item.order === "in_turn") {
      const n = turn.get(index) ?? 0;
      turn.set(index, n + 1);
      return r[n % r.length];
    }
    return r[Math.floor(Math.random() * r.length)];
  };
  const send = async (target, item, vals, index) => {
    const settings = settingsOf(bot, module);
    const text = fill(choose(item, index), vals, settings).slice(0, 4000);
    if (!text.trim()) return;
    if (item.card) {
      const e = embed(fill(item.card.title ?? "", vals, settings).slice(0, 256) || module.name, text);
      if (item.card.color) e.color = parseInt(String(item.card.color).replace("#", ""), 16);
      await target.send({ embeds: [e] });
    } else {
      await target.send(text);
    }
  };
  const react = async (message, item) => {
    for (const e of item.react) await message.react?.(e).catch(() => {});
  };
  const due = (i, item) => {
    const t = performance.now() / 1000;
    if (item.every_minutes) {
      if (!next.has(i)) next.set(i, t + item.every_minutes * 60);
      if (t < next.get(i)) return false;
      next.set(i, t + item.every_minutes * 60);
      return true;
    }
    const settings = settingsOf(bot, module);
    const at = fill(item.at ?? "", {}, settings).trim();
    const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(at);
    if (!m) return false;
    let zone = fill(item.timezone ?? "UTC", {}, settings).trim() || "UTC";
    let parts;
    try {
      parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((p) => [p.type, p.value]));
    } catch {
      zone = "UTC";
      parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((p) => [p.type, p.value]));
    }
    const today = `${parts.year}-${parts.month}-${parts.day}`;
    const late = Number(parts.hour) * 60 + Number(parts.minute) - (Number(m[1]) * 60 + Number(m[2]));
    const when = `${at}|${zone}`;
    if (doneDay.get(i)?.when !== when) doneDay.set(i, { day: late > 2 ? today : "", when }); // a time long past waits for tomorrow
    if (late >= 0 && doneDay.get(i).day !== today) {
      doneDay.set(i, { day: today, when });
      return true;
    }
    return false;
  };
  const post = async (i, item) => {
    const ref = fill(item.channel ?? "", {}, settingsOf(bot, module)).trim();
    const one = { ...item, replies: [choose(item, i)] };
    for (const guild of bot.client.guilds.cache.values()) {
      if (!bot.serves(guild)) continue;
      const ch = ref ? bot.findChannel(guild, ref) : null;
      if (ch) await send(ch, one, values(guild, ch, bot.client.user)).catch(() => {});
    }
  };

  return {
    name: module.id,
    label: module.name,
    group: module.group ?? "Community",
    help: module.summary ?? "",
    commands: module.commands.map((item) => ({
      name: item.name,
      aliases: item.aliases,
      help: item.help,
      args: ["args:rest?"],
      async run(ctx, args) {
        if (ctx.guild && !bot.serves(ctx.guild)) return;
        if (!allowed(item, ctx.member, ctx.channel)) return ctx.send("❌ You can't use that here.");
        if (waiting(`${ctx.author.id}|${item.name}`, item.cooldown)) return;
        await react(ctx.message, item);
        if (item.delete_trigger) await ctx.message.delete?.().catch(() => {});
        if (item.replies.length) await send(item.dm ? ctx.author : ctx, item, values(ctx.guild, ctx.channel, ctx.author, args ?? ""));
      },
    })),
    events: {
      async messageCreate(_bot, message) {
        if (!module.autoresponders.length || message.author?.bot || !message.guild) return;
        const content = message.content ?? "";
        if (!content.trim() || content.startsWith(bot.config.prefix) || !bot.serves(message.guild)) return;
        for (const [i, item] of module.autoresponders.entries()) {
          if (!heard(item.match, item.phrases, content) || !allowed(item, message.member, message.channel)) continue;
          if (waiting(`${message.channel.id}|${i}`, item.cooldown)) return;
          await react(message, item);
          if (item.replies.length) await send(message.channel, item, values(message.guild, message.channel, message.member ?? message.author));
          return;
        }
      },
    },
    setup(_bot, state) {
      if (!module.timers.length) return;
      state.clock = setInterval(async () => {
        for (const [i, item] of module.timers.entries()) if (due(i, item)) await post(i, item);
      }, 30_000);
      state.clock.unref?.();
    },
    teardown: (_bot, state) => clearInterval(state.clock),
  };
}
