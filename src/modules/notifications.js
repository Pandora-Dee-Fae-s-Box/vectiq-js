// cogs/notifications.py: post when a YouTube channel uploads, a Twitch channel goes live, or an RSS/Atom feed has
// something new. Feeds come from config.yaml (notifications.feeds) and from `!notify add`.
import { embed, fail, ok, table } from "../utils/embeds.js";

const log = (...a) => console.log("[notifications]", ...a);
export const KINDS = ["youtube", "twitch", "rss"];
export const DEFAULT_MESSAGE = {
  youtube: "📺 **{author}** posted a new video: {title}\n{url}",
  twitch: "🔴 **{author}** is live on Twitch: {title}\n{url}",
  rss: "📰 **{author}**: {title}\n{url}",
};
const YT_FEED = "https://www.youtube.com/feeds/videos.xml?channel_id=";
const YT_ID = /\b(UC[\w-]{22})\b/;
const MAX_BYTES = 5 * 1024 * 1024;

const decode = (s) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const plain = (s) => decode(String(s).replace(/<[^>]*>/g, "")).trim();
const attr = (attrs, name) => new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs)?.slice(1).find(Boolean) ?? "";

/** The first `<name>` element in `block`, unprefixed unless `anyPrefix`. */
function element(block, name, anyPrefix = false) {
  const re = new RegExp(anyPrefix ? `<(?:(?:[\\w.-]+):)?${name}\\b[^>]*>` : `<${name}\\b[^>]*>`, "i");
  const m = re.exec(block);
  if (!m) return null;
  const attrs = m[0].replace(/^<[^\s/>]+/, "").replace(/\/?>\s*$/, "");
  const innerStart = m.index + m[0].length;
  if (m[0].endsWith("/>") || m[0].endsWith("/>")) return { attrs, inner: "" };
  const close = new RegExp(`</(?:[\\w.-]+:)?${name}\\s*>`, "i").exec(block.slice(innerStart));
  if (!close) return { attrs, inner: "" };
  return { attrs, inner: block.slice(innerStart, innerStart + close.index) };
}
/** Every `<name>...</name>` directly in `block`, in document order (feeds don't nest these). */
function elements(block, name) {
  const out = [];
  const open = new RegExp(`<${name}\\b[^>]*>`, "gi");
  const close = `</${name}>`;
  let m;
  while ((m = open.exec(block))) {
    const attrs = m[0].replace(/^<[^\s/>]+/, "").replace(/\/?>\s*$/, "");
    if (m[0].endsWith("/>")) {
      out.push({ attrs, inner: "" });
      continue;
    }
    const end = block.indexOf(close, open.lastIndex);
    if (end < 0) break;
    out.push({ attrs, inner: block.slice(open.lastIndex, end) });
    open.lastIndex = end + close.length;
  }
  return out;
}
function text(block, name) {
  const el = element(block, name) ?? element(block, name, true);
  return el ? plain(el.inner) : "";
}
const authorOf = (block) => {
  const a = element(block, "author");
  return a ? text(a.inner, "name") : "";
};

/**
 * Items of an RSS 2.0 or Atom feed (YouTube's included), newest first as the feed lists them.
 * Returns [{ id, title, url, author }].
 */
export function parseFeed(xml) {
  const doc = String(xml);
  const channel = element(doc, "channel");
  const isRss = /<rss\b/i.test(doc) || !!channel;
  if (isRss) {
    if (!channel) return [];
    const author = text(channel.inner, "title");
    return elements(channel.inner, "item").map((it) => {
      const link = text(it.inner, "link");
      const id = text(it.inner, "guid") || link || text(it.inner, "title");
      return { id, title: text(it.inner, "title"), url: link, author };
    });
  }
  const feedAuthor = authorOf(doc) || text(doc, "title");
  return elements(doc, "entry").map((e) => {
    const links = elements(e.inner, "link").filter((l) => attr(l.attrs, "href"));
    const link = links.find((l) => attr(l.attrs, "rel") === "alternate") ?? links[0];
    const url = link ? attr(link.attrs, "href") : "";
    const vid = text(e.inner, "videoId");
    return { id: vid || text(e.inner, "id") || url, title: text(e.inner, "title"), url, author: authorOf(e.inner) || feedAuthor };
  });
}

/** Fetch a URL through the bot's fetch (tests swap it), with Python's 20-second limit and 5 MiB cap. */
async function grab(bot, url, { headers = {}, form = null } = {}) {
  const doFetch = bot.fetch ?? fetch;
  const r = await doFetch(url, {
    method: form ? "POST" : "GET",
    headers: {
      "User-Agent": "Vectiq notifications",
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...headers,
    },
    body: form ?? undefined,
    signal: AbortSignal.timeout(20_000),
  });
  if (r.ok === false) throw new Error(`HTTP ${r.status ?? "error"}`);
  const bytes = typeof r.arrayBuffer === "function" ? new Uint8Array(await r.arrayBuffer()) : null;
  if (bytes) return new TextDecoder().decode(bytes.subarray(0, MAX_BYTES));
  return typeof r.text === "function" ? (await r.text()).slice(0, MAX_BYTES) : String(r);
}

/** A channel id from an id, a /channel/ URL, or (by reading the page) an @handle or channel URL. */
export async function youtubeChannelId(bot, source) {
  const found = YT_ID.exec(source);
  if (found) return found[1];
  let s = String(source).trim();
  if (s.startsWith("@")) s = `https://www.youtube.com/${s}`;
  else if (!s.startsWith("http")) s = `https://www.youtube.com/@${s}`;
  let page;
  try {
    page = await grab(bot, s, { headers: { "Accept-Language": "en" } });
  } catch {
    return null;
  }
  const m = /"(?:channelId|externalId)":"(UC[\w-]{22})"/.exec(page) ?? /youtube\.com\/channel\/(UC[\w-]{22})/.exec(page);
  return m ? m[1] : null;
}

const cfgOf = (bot) => bot.config.section("notifications");

/** Who is live right now among `logins`, by login (Twitch Helix with an app access token). */
async function twitchLive(bot, state, logins) {
  const t = cfgOf(bot).twitch ?? {};
  const idEnv = String(t.client_id_env || "TWITCH_CLIENT_ID");
  const secretEnv = String(t.client_secret_env || "TWITCH_CLIENT_SECRET");
  const cid = process.env[idEnv] ?? "";
  const secret = process.env[secretEnv] ?? "";
  if (!cid || !secret) throw new Error(`Twitch alerts need ${idEnv} and ${secretEnv} in .env`);
  if (!state.twitch.token || Date.now() / 1000 > state.twitch.expires - 60) {
    const form = new URLSearchParams({ client_id: cid, client_secret: secret, grant_type: "client_credentials" });
    const tok = JSON.parse(await grab(bot, "https://id.twitch.tv/oauth2/token", { form }));
    state.twitch.token = tok.access_token;
    state.twitch.expires = Date.now() / 1000 + Number(tok.expires_in ?? 3600);
  }
  const out = new Map();
  for (let i = 0; i < logins.length; i += 100) {
    const q = new URLSearchParams(logins.slice(i, i + 100).map((u) => ["user_login", u]));
    const data = JSON.parse(await grab(bot, `https://api.twitch.tv/helix/streams?${q}`, {
      headers: { "Client-Id": cid, Authorization: `Bearer ${state.twitch.token}` },
    }));
    for (const s of data.data ?? []) {
      const login = String(s.user_login ?? "").toLowerCase();
      out.set(login, { id: String(s.id ?? ""), title: s.title ?? "", url: `https://twitch.tv/${login}`, author: s.user_name ?? login });
    }
  }
  return out;
}

const keyOf = (feed) => `${feed.guildId}:${feed.kind}:${String(feed.source).toLowerCase()}:${feed.channelRef}`;

/** Every feed: config.yaml's, for each community it applies to, then the ones added with `!notify add`. */
export function feeds(bot) {
  const cfg = cfgOf(bot);
  const out = [];
  for (const f of cfg.feeds ?? []) {
    const kind = String(f?.type ?? "").toLowerCase();
    const source = f?.source === undefined || f.source === null ? "" : String(f.source);
    if (!KINDS.includes(kind) || !source) continue;
    for (const guild of bot.client.guilds.cache.values()) {
      if (!bot.serves(guild)) continue;
      const want = String(f.community ?? "").toLowerCase();
      if (want && want !== String(guild.id).toLowerCase() && want !== String(guild.name ?? "").toLowerCase()) continue;
      out.push({ kind, source, channelRef: String(f.channel ?? ""), guildId: String(guild.id), message: String(f.message ?? ""), role: String(f.role ?? ""), dbId: null });
    }
  }
  for (const r of bot.stores.notify.feeds()) {
    out.push({ kind: r.kind, source: r.source, channelRef: r.channel_id, guildId: r.guild_id, message: r.message, role: r.role, dbId: r.id });
  }
  return out;
}

async function items(bot, state, feed, live) {
  if (feed.kind === "twitch") {
    const it = live.get(String(feed.source).toLowerCase().replace(/^@/, ""));
    return it ? [it] : [];
  }
  let url;
  if (feed.kind === "youtube") {
    const cid = state.ytIds.get(feed.source) ?? (await youtubeChannelId(bot, feed.source));
    if (!cid) throw new Error(`couldn't find the YouTube channel ${feed.source}`);
    state.ytIds.set(feed.source, cid);
    url = `${YT_FEED}${cid}`;
  } else url = feed.source;
  return parseFeed(await grab(bot, url));
}

/** Look at every feed once and post what is new. Returns how many posts were made. */
export async function check(bot, state, only = null) {
  const all = only ?? feeds(bot);
  const logins = [...new Set(all.filter((f) => f.kind === "twitch").map((f) => String(f.source).toLowerCase().replace(/^@/, "")))].sort();
  let live = new Map();
  if (logins.length) {
    try {
      live = await twitchLive(bot, state, logins);
    } catch (e) {
      log("twitch:", e.message);
    }
  }
  const max = Math.max(0, Number(cfgOf(bot).max_per_check ?? 3));
  let posted = 0;
  for (const feed of all) {
    let got;
    try {
      got = await items(bot, state, feed, live);
    } catch (e) {
      log(feed.kind, feed.source + ":", e.message); // one broken feed must not stop the others
      continue;
    }
    const key = keyOf(feed);
    const seen = bot.stores.notify.seen(key);
    const fresh = got.filter((i) => i.id && !seen.has(i.id));
    if (!seen.size && feed.kind !== "twitch") {
      bot.stores.notify.mark(key, got.map((i) => i.id).filter(Boolean).length ? got.map((i) => i.id) : ["-"]); // first look: remember, don't post
      continue;
    }
    for (const item of fresh.slice(0, max).reverse()) if (await post(bot, feed, item)) posted++;
    const ids = fresh.map((i) => i.id);
    if (!ids.length && !seen.size) ids.push("-");
    bot.stores.notify.mark(key, ids);
  }
  return posted;
}

function fill(template, item, feed) {
  return template
    .replaceAll("{title}", item.title ?? "")
    .replaceAll("{url}", item.url ?? "")
    .replaceAll("{author}", item.author || feed.source)
    .replaceAll("{kind}", feed.kind);
}

async function post(bot, feed, item) {
  const guild = [...bot.client.guilds.cache.values()].find((g) => String(g.id) === String(feed.guildId));
  if (!guild) return false;
  const cfg = cfgOf(bot);
  const ch = bot.findChannel(guild, feed.channelRef || cfg.channel || "announcements");
  if (!ch) {
    log(`no channel ${JSON.stringify(feed.channelRef)} in ${guild.name}`);
    return false;
  }
  const template = feed.message || cfg.messages?.[feed.kind] || DEFAULT_MESSAGE[feed.kind];
  let text = fill(template, item, feed);
  const role = feed.role ? bot.findRole(guild, feed.role) : null;
  if (role) text = `${role.mention ?? `@${role.name}`} ${text}`;
  await ch.send(text);
  bot.emitEvent(guild, "notifications", `${feed.kind}: ${item.author}`, item.title);
  return true;
}

const freshState = () => ({ twitch: { token: "", expires: 0 }, ytIds: new Map(), last: 0 });
const stateOf = (bot) => (bot.notifications ??= freshState());

export default {
  name: "notifications",
  setup(bot, state) {
    Object.assign(state, freshState(), state);
    bot.notifications = state;
    state.timer = setInterval(() => void tick(bot, state).catch((e) => log("check failed:", e.message)), 60_000);
    state.timer.unref?.();
  },
  teardown(bot, state) {
    clearInterval(state.timer);
  },
  commands: [
    {
      name: "notify", aliases: ["alerts"], guildOnly: true, perms: ["ManageGuild"],
      help: "List the alerts in this community.",
      async run(ctx) {
        const mine = feeds(ctx.bot).filter((f) => f.guildId === String(ctx.guild.id));
        if (!mine.length) {
          return ctx.send("No alerts yet. `!notify add youtube <channel link or @handle> [#channel]`, " +
            "`!notify add twitch <name> [#channel]`, `!notify add rss <feed link> [#channel]`.");
        }
        const where = (ref) => {
          const found = ref ? ctx.bot.findChannel(ctx.guild, ref) : null;
          return found ? `#${found.name}` : ref || "default";
        };
        const rows = mine.map((f) => [String(f.dbId ?? "yaml"), f.kind, f.source.slice(0, 40), where(f.channelRef)]);
        await ctx.send({ embed: embed("Alerts", table(rows, ["#", "type", "source", "channel"]) + "\n`!notify remove <#>` · `!notify check`") });
      },
      subcommands: [
        {
          name: "add", args: ["kind", "source", "channel?", "role:rest?"],
          help: "Add an alert: `!notify add youtube @handle #videos`, `!notify add twitch name #live @Viewers`.",
          async run(ctx, kindRaw, source, channel, roleRaw) {
            const bot = ctx.bot;
            const kind = kindRaw.toLowerCase();
            if (!KINDS.includes(kind)) return ctx.send(fail(`Pick one of: ${KINDS.join(", ")}.`));
            const ch = channel ? bot.findChannel(ctx.guild, channel) : ctx.channel;
            if (!ch) return ctx.send(fail(`I can't find a channel called ${channel}.`));
            if (kind === "youtube" && !(await youtubeChannelId(bot, source))) {
              return ctx.send(fail("I couldn't find that YouTube channel. Try its link or @handle."));
            }
            const id = bot.stores.notify.add(String(ctx.guild.id), kind, source.replace(/^[<>]+|[<>]+$/g, ""), String(ch.id), "",
              String(roleRaw ?? "").replace(/^@/, ""), String(ctx.author.id));
            const feed = feeds(bot).find((f) => f.dbId === id);
            if (feed) await check(bot, stateOf(bot), [feed]); // remember what's already there so it isn't posted
            await ctx.send(ok(`Alert #${id} added. New ${kind} posts will go to #${ch.name}.`));
          },
        },
        {
          name: "remove", args: ["feed_id:int"], help: "Remove an alert.",
          async run(ctx, id) {
            const done = ctx.bot.stores.notify.remove(String(ctx.guild.id), id);
            await ctx.send(done ? ok(`Alert #${id} removed.`) : fail(`No alert #${id} here.`));
          },
        },
        {
          name: "check", help: "Check every alert now.",
          async run(ctx) {
            const mine = feeds(ctx.bot).filter((f) => f.guildId === String(ctx.guild.id));
            const n = await check(ctx.bot, stateOf(ctx.bot), mine);
            await ctx.send(ok(`Checked. ${n} new post(s).`));
          },
        },
      ],
    },
  ],
};

/** The polling loop: every check_minutes (at least 2), look at every feed once. */
export async function tick(bot, state) {
  const cfg = cfgOf(bot);
  const every = Math.max(2, Number(cfg.check_minutes ?? 5) || 5) * 60_000;
  const now = Date.now();
  if (now - state.last < every) return 0;
  state.last = now;
  const n = await check(bot, state);
  bot.stores.notify.prune();
  return n;
}
