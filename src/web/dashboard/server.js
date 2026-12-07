// dashboard/server.py: the web dashboard's HTTP app. Sign-in by Vector DM (code or one-time link), password
// accounts, then the JSON API the single-page front end calls. It runs in the bot's own process, so every route
// uses the live bot, its stores and its modules directly.
import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { embed, nameOf } from "../../utils/embeds.js";
import { DurationError, formatDuration, parseDuration } from "../../utils/durations.js";
import { handleVerify } from "../verify.js";
import { Library, MarketError, Marketplace, digest, notHere } from "../../jsonmods/market.js";
import { build as buildJson } from "../../jsonmods/runtime.js";
import { GAMES } from "../../games/index.js";
import { RestorePoints } from "../../backup.js";
import * as updates from "../../updates.js";
import { launch as launchGiveaway } from "../../modules/giveaways.js";
import { buildMenu } from "../../modules/roles.js";
import * as schema from "./schema.js";
import * as access from "./access.js";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const STATIC = join(HERE, "static");
const FONTS = join(HERE, "..", "..", "assets", "fonts");
const COOKIE = "vectiq_session";
const GENERIC_SENT = "If that account can manage a community here, a sign-in code is on its way in Vector.";
const CSP = "default-src 'self'; img-src 'self' data: https: http:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const log = (...a) => console.log(new Date().toISOString(), "vectiq dashboard", ...a);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new HttpError(status, message);
};

const all = (c) => (c ? [...c.values()] : []);
const now = () => Math.floor(Date.now() / 1000);
const membersOf = (g) => all(g?.members?.cache);
const channelsOf = (g) => all(g?.channels?.cache);
const rolesOf = (g) => all(g?.roles?.cache);
const isDefaultRole = (r) => (r?.isEveryone?.() ?? String(r?.id) === String(r?.guild?.id));
const isCategory = (c) => c?.type === 4 || c?.constructor?.name === "CategoryChannel";
const textChannelsOf = (g) => channelsOf(g).filter((c) => !isCategory(c) && (c.isTextBased?.() ?? true) && !(c.isVoiceBased?.() ?? false));
const categoriesOf = (g) => channelsOf(g).filter(isCategory);
const roleIdsOf = (m) => [...(m?.roles?.cache?.keys?.() ?? [])].map(String);

// manage.py PERMISSIONS: the permission editor's list, in Vector's own (snake_case) names.
const PERMISSIONS = [
  ["view_channel", "See channels", "General"], ["send_messages", "Send messages", "Text"],
  ["send_messages_in_threads", "Send in threads", "Text"], ["attach_files", "Attach files", "Text"],
  ["add_reactions", "Add reactions", "Text"], ["read_message_history", "Read history", "Text"],
  ["mention_everyone", "Mention @everyone", "Text"], ["pin_messages", "Pin messages", "Text"],
  ["connect", "Join voice", "Voice"], ["speak", "Speak", "Voice"], ["stream", "Video and screen share", "Voice"],
  ["priority_speaker", "Priority speaker", "Voice"], ["mute_members", "Mute members", "Voice"],
  ["deafen_members", "Deafen members", "Voice"], ["move_members", "Move members", "Voice"],
  ["create_instant_invite", "Create invites", "Members"], ["change_nickname", "Change own nickname", "Members"],
  ["manage_nicknames", "Manage nicknames", "Moderation"], ["manage_messages", "Manage messages", "Moderation"],
  ["moderate_members", "Time out members", "Moderation"], ["kick_members", "Kick", "Moderation"],
  ["ban_members", "Ban", "Moderation"], ["view_audit_log", "View audit log", "Admin"],
  ["manage_channels", "Manage channels", "Admin"], ["manage_roles", "Manage roles and permissions", "Admin"],
  ["manage_guild", "Manage the community", "Admin"],
];
/** The dashboard speaks snake_case; vector-sdk-js wants discord.js names (ManageMessages). */
const sdkPerms = (list) => (Array.isArray(list) ? list : []).map((p) => String(p).split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(""));
const safe = (fn) => {
  try {
    return typeof fn === "function" ? !!fn() : !!fn;
  } catch {
    return false;
  }
};
const pad = (n) => String(n).padStart(2, "0");
const isoDay = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function person(user, npub = null) {
  const id = String(user?.npub ?? npub ?? user?.id ?? "");
  let name = user ? nameOf(user, "") : "";
  if (!name || name.startsWith("npub1")) name = "";
  const url = user?.displayAvatarURL?.() ?? user?.user?.displayAvatarURL?.() ?? null;
  return { id, name: name || `${id.slice(0, 12)}…`, avatar: typeof url === "string" && /^https?:\/\//.test(url) ? url : null };
}

function who(guild, npub) {
  return person(guild ? guild.members?.resolve?.(String(npub)) : null, npub);
}

function ts(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Math.trunc(value);
  const t = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(t) ? Math.trunc(t / 1000) : null;
}

const int = (value, label) => {
  const n = typeof value === "number" ? Math.trunc(value) : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(n)) fail(400, `${label} must be a whole number.`);
  return n;
};

function roleJson(r) {
  if (!r) return { id: "", name: "(deleted role)", color: null, default: false };
  let color = r.color ?? r.colour ?? 0;
  if (typeof color === "object") color = color.value ?? 0;
  const n = Number(color) || 0;
  return { id: String(r.id), name: r.name, color: n ? `#${n.toString(16).padStart(6, "0")}` : null, default: isDefaultRole(r) };
}

function roleHex(r) {
  let c = r?.color ?? r?.colour ?? 0;
  if (typeof c === "object") c = c.value ?? 0;
  const n = Number(c) || 0;
  return n ? `#${n.toString(16).padStart(6, "0")}` : null;
}

function channelJson(ch) {
  return {
    id: String(ch.id), name: ch.name, category: ch.parent?.name ?? null,
    private: !!(ch.private_ ?? ch.private?.() ?? false), kind: ch.isVoiceBased?.() ? "voice" : "text",
  };
}

class RateLimit {
  constructor(limit, window) {
    this.limit = limit;
    this.window = window;
    this.hits = new Map();
  }
  allow(key) {
    const t = Date.now() / 1000;
    const q = (this.hits.get(key) ?? []).filter((h) => t - h <= this.window);
    if (q.length >= this.limit) {
      this.hits.set(key, q);
      return false;
    }
    q.push(t);
    this.hits.set(key, q);
    return true;
  }
}

const cookiesOf = (req) => Object.fromEntries(String(req.headers.cookie ?? "").split(/;\s*/).filter(Boolean).map((c) => {
  const i = c.indexOf("=");
  return i < 0 ? [c, ""] : [c.slice(0, i), decodeURIComponent(c.slice(i + 1))];
}));

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new HttpError(413, "That's too big."));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body.trim()) return reject(new HttpError(400, "Send JSON."));
      let data;
      try {
        data = JSON.parse(body);
      } catch {
        return reject(new HttpError(400, "Send JSON."));
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) return reject(new HttpError(400, "Send a JSON object."));
      resolve(data);
    });
    req.on("error", reject);
  });
}

const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".ico": "image/x-icon", ".woff2": "font/woff2" };

/**
 * The dashboard app over the live bot. Returns { handler, server? }; `serveDashboard` also listens.
 */
export function createDashboard(bot) {
  const cfg = bot.config;
  const store = bot.stores.dashboard;
  const ipLimit = new RateLimit(10, 600);
  const verifyLimit = new RateLimit(20, 600);
  const loginLimit = new RateLimit(20, 600);
  const routes = [];
  const add = (method, pattern, fn) => routes.push({ method, segs: pattern.split("/").filter(Boolean), fn });
  const FULL = Object.fromEntries(access.AREA_IDS.map((a) => [a, "manage"]));
  const AREA_LABEL = Object.fromEntries(access.AREAS.map(([id, label]) => [id, label]));

  // -- access (dashboard/access.py) -----------------------------------------------------------------
  const cleanRules = (raw) => {
    const data = raw && typeof raw === "object" ? raw : {};
    const roles = Array.isArray(data.roles) ? data.roles.filter((r) => r && typeof r === "object" && String(r.role_id ?? "").trim()).map((r) => ({
      role_id: String(r.role_id), name: String(r.name ?? "").slice(0, 100), areas: access.cleanLevels(r.areas),
    })) : [];
    return { admins: access.cleanLevels(data.admins ?? "full"), roles };
  };
  const mergeLevels = (grants) => {
    const out = {};
    for (const g of grants) for (const [a, lv] of Object.entries(g ?? {})) {
      if (access.LEVELS.indexOf(lv) > access.LEVELS.indexOf(out[a] ?? "none")) out[a] = lv;
    }
    return out;
  };
  const A = {
    rules: {},
    loaded: false,
    async load() {
      const raw = store.accessRules();
      A.rules = Object.fromEntries(Object.entries(raw).map(([gid, r]) => [gid, cleanRules(r)]));
      A.loaded = true;
    },
    communities() {
      return [...bot.client.guilds.cache.values()].filter((g) => bot.serves(g));
    },
    isCommunityOwner(guild, npub) {
      return String(guild?.ownerId ?? "").toLowerCase() === String(npub).toLowerCase();
    },
    isOwner(npub) {
      const owners = cfg.owners.map((o) => String(o).toLowerCase());
      if (owners.length) return owners.includes(String(npub).toLowerCase());
      return A.communities().some((g) => A.isCommunityOwner(g, npub));
    },
    canConfigure(guild, npub) {
      return A.isOwner(npub) || A.isCommunityOwner(guild, npub);
    },
    levels(guild, npub) {
      if (A.canConfigure(guild, npub)) return { ...FULL };
      const member = access.memberOf(guild, npub);
      if (!member) return {};
      const rules = A.rules[String(guild.id)] ?? { admins: { ...FULL }, roles: [] };
      const grants = [];
      if (access.canManage(guild, member)) grants.push(rules.admins);
      const have = new Set(roleIdsOf(member));
      for (const r of rules.roles) if (have.has(String(r.role_id))) grants.push(r.areas);
      return mergeLevels(grants);
    },
    allows(guild, npub, area, write) {
      const lv = A.levels(guild, npub);
      if (area === null) return Object.keys(FULL).every((a) => lv[a] === "manage");
      if (area === "") return Object.keys(lv).length > 0;
      return lv[area] === "manage" || (!write && lv[area] === "view");
    },
    manageable(npub) {
      return A.communities().filter((g) => Object.keys(A.levels(g, npub)).length > 0);
    },
    maySignIn(npub) {
      return A.isOwner(npub) || A.manageable(npub).length > 0;
    },
    guildFor(npub, gid) {
      const g = bot.client.guilds.cache.get(String(gid));
      if (!g || !bot.serves(g)) return null;
      return Object.keys(A.levels(g, npub)).length ? g : null;
    },
    actor(npub, guild = null) {
      const m = guild ? access.memberOf(guild, npub) : null;
      if (m) return m;
      for (const g of A.communities()) {
        const found = access.memberOf(g, npub);
        if (found) return { id: npub, npub, displayName: found.displayName ?? String(npub).slice(0, 12) + "…", mention: `nostr:${npub}`, permissions: { has: () => false }, roles: { cache: new Map() } };
      }
      return { id: npub, npub, displayName: String(npub).slice(0, 12) + "…", mention: `nostr:${npub}`, permissions: { has: () => false }, roles: { cache: new Map() } };
    },
  };

  // -- response helpers -----------------------------------------------------------------------------
  const headers = (extra = {}) => ({ "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", ...extra });
  const json = (res, status, body, extra = {}) => {
    if (res.writableEnded) return;
    res.writeHead(status, headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra }));
    res.end(JSON.stringify(body));
  };
  const html = (res, status, body, extra = {}) => {
    if (res.writableEnded) return;
    res.writeHead(status, headers({ "Content-Type": "text/html; charset=utf-8", ...extra }));
    res.end(body);
  };
  const text = (res, status, body, extra = {}) => {
    if (res.writableEnded) return;
    res.writeHead(status, headers({ "Content-Type": "text/plain; charset=utf-8", ...extra }));
    res.end(body);
  };
  const redirect = (res, location, extra = {}) => {
    if (res.writableEnded) return;
    res.writeHead(303, headers({ Location: location, ...extra }));
    res.end();
  };
  const file = (res, path, headers2 = {}) => {
    if (res.writableEnded) return;
    if (!existsSync(path) || !statSync(path).isFile()) return fail(404, "Not found.");
    res.writeHead(200, headers({ "Content-Type": MIME[extname(path)] ?? "application/octet-stream", ...headers2 }));
    createReadStream(path).pipe(res);
  };
  const secureCookie = () => String(cfg.get("dashboard.base_url", "")).startsWith("https://");
  const startSession = (res, token) => {
    const days = Number(cfg.get("dashboard.session_days", 7));
    res.setHeader("Set-Cookie", `${COOKIE}=${encodeURIComponent(token)}; Max-Age=${days * 86400}; Path=/; HttpOnly; SameSite=Strict${secureCookie() ? "; Secure" : ""}`);
  };
  const clearSession = (res) => res.setHeader("Set-Cookie", `${COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict${secureCookie() ? "; Secure" : ""}`);

  const audit = (npub, action, detail = "", guild = null) => store.audit(npub, action, detail, guild ? String(guild.id) : "");

  const current = async (req) => {
    if (!A.loaded) await A.load();
    const session = store.session(cookiesOf(req)[COOKIE] ?? "");
    if (!session) fail(401, "Please sign in.");
    if (!A.maySignIn(session.npub)) fail(403, "You no longer manage any community this bot serves.");
    return session.npub;
  };
  const owner = async (req) => {
    const npub = await current(req);
    if (!A.isOwner(npub)) fail(403, "Only bot owners can do that.");
    return npub;
  };
  const community = (gid, npub) => {
    const g = A.guildFor(npub, gid);
    if (!g) fail(404, "Community not found, or you don't manage it.");
    return g;
  };
  const moduleOn = (name) => {
    if (!bot.loaded.has(name)) fail(409, `The ${name} module is turned off.`);
    return bot.loaded.get(name);
  };
  const pickChannel = (g, ref) => {
    const ch = String(ref ?? "") ? bot.findChannel(g, String(ref)) : null;
    if (!ch || !ch.isTextBased?.()) fail(400, "Pick a text channel.");
    return ch;
  };
  const targetMember = (g, npub, uid) => {
    const m = g.members?.resolve?.(String(uid)) ?? null;
    if (!m) fail(404, "That member isn't in this community.");
    if (String(uid) === String(npub)) fail(400, "You can't do that to yourself.");
    if (String(uid) === String(bot.client.user?.id)) fail(400, "That's the bot.");
    if (String(uid) === String(g.ownerId)) fail(400, "You can't do that to the community owner.");
    return m;
  };
  const act = async (promise, what) => {
    try {
      return await promise;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      fail(502, `Couldn't ${what}: ${e?.message ?? e}`);
    }
  };

  const saveOverrides = (changes, npub) => {
    const merged = { ...cfg.overrides };
    for (const [path, value] of Object.entries(changes)) {
      if (value === null || (path in schema.FIELDS && value === cfg.fromFile(path))) delete merged[path];
      else merged[path] = value;
    }
    cfg.applyOverrides(merged);
    for (const path of Object.keys(changes)) {
      if (path in merged) store.setOverride(path, merged[path], npub);
      else store.clearOverride(path);
    }
    setTimeout(() => void bot.applySettings?.().catch((e) => log("apply settings failed:", e.message)), 200).unref?.();
  };

  // -- small queries the Python stores have but the JS ones don't -----------------------------------
  const warningCounts = (gid) => Object.fromEntries(bot.db.all("SELECT user_id, COUNT(*) n FROM mod_cases WHERE guild_id=? AND action='warn' AND active=1 GROUP BY user_id", [gid]).map((r) => [r.user_id, r.n]));
  const totals = (gid) => bot.db.one("SELECT COALESCE(SUM(balance),0) cash, COALESCE(SUM(bank),0) bank, COUNT(*) wallets FROM wallets WHERE guild_id=?", [gid]) ?? { cash: 0, bank: 0, wallets: 0 };
  const levelsMany = (gid, ids) => {
    if (!ids.length) return {};
    const rows = bot.db.all(`SELECT user_id, xp, level FROM levels WHERE guild_id=? AND user_id IN (${ids.map(() => "?").join(",")})`, [gid, ...ids]);
    return Object.fromEntries(rows.map((r) => [r.user_id, [r.xp, r.level]]));
  };
  const balances = (gid, ids) => {
    if (!ids.length) return {};
    return Object.fromEntries(bot.db.all(`SELECT user_id, balance FROM wallets WHERE guild_id=? AND user_id IN (${ids.map(() => "?").join(",")})`, [gid, ...ids]).map((r) => [r.user_id, r.balance]));
  };
  const caseJson = (g, c) => ({ id: c.id, user: who(g, c.user_id), moderator: who(g, c.moderator), action: c.action, reason: c.reason, created_at: c.created_at, expires_at: c.expires_at, active: c.active });
  const channelFullJson = (ch) => ({
    id: String(ch.id), name: ch.name, kind: ch.isVoiceBased?.() ? "voice" : "text", topic: ch.topic ?? "", private: !!(ch.private_ ?? ch.private),
    read_only: false, category: String(ch.parentId ?? ch.parent?.id ?? ""), overwrites: overwritesJson(ch),
  });
  const permsList = (field) => {
    const names = field?.toArray?.() ?? [];
    return names.map((n) => n.replace(/[A-Z]/g, (c, i) => (i ? "_" : "") + c.toLowerCase()));
  };
  const overwritesJson = (ch) => all(ch?.permissionOverwrites?.cache).map((o) => ({
    target: String(o.id), allow: permsList(o.allow), deny: permsList(o.deny),
  }));
  const structureOf = (g) => {
    const chans = channelsOf(g);
    const cats = categoriesOf(g).map((c) => ({ id: String(c.id), name: c.name, overwrites: overwritesJson(c), channels: chans.filter((ch) => String(ch.parentId ?? ch.parent?.id ?? "") === String(c.id)).map(channelFullJson) }));
    const roles = rolesOf(g).filter((r) => !isDefaultRole(r)).sort((a, b) => (b.position ?? 0) - (a.position ?? 0)).map((r) => ({
      id: String(r.id), name: r.name, colour: roleHex(r) ?? "", permissions: permsList(r.permissions),
      hoist: !!r.hoist, mentionable: !!r.mentionable, members: r.members?.size ?? 0, managed: !!r.managed,
    }));
    const everyone = rolesOf(g).find(isDefaultRole);
    return { community: { id: String(g.id), name: g.name }, categories: cats, channels: chans.filter((c) => !isCategory(c) && !(c.parentId ?? c.parent?.id)).map(channelFullJson), roles, everyone: permsList(everyone?.permissions), permissions: PERMISSIONS.map(([name, label, group]) => ({ name, label, group })) };
  };

  const limitsKey = "command_limits";
  const limitsGet = (g) => ({ ...(bot.stores.settings.get(String(g.id), limitsKey, {}) ?? {}) });
  const limitsSave = (g, name, roles) => {
    const limits = limitsGet(g);
    for (const k of Object.keys(limits)) if (k.toLowerCase() === name.toLowerCase()) delete limits[k];
    if (roles.length) limits[name] = roles.map(String);
    bot.stores.settings.set(String(g.id), limitsKey, limits);
  };
  const limitsKnown = (target) => {
    const low = String(target ?? "").trim().toLowerCase();
    if (!low || low === "limit" || low === "limits") return null;
    for (const [name] of bot.walkCommands()) if (name.toLowerCase() === low) return name;
    for (const m of bot.registry) if (bot.loaded.has(m.name) && m.name !== "limits" && (m.label.toLowerCase() === low || m.name === low)) return m.label;
    return null;
  };
  const roleNames = (g, ids) => ids.map((i) => g.roles?.resolve?.(String(i))?.name ?? `(deleted role ${i})`).join(", ");

  const panels = () => {
    const out = [];
    for (const [name, entry] of bot.loaded) {
      const spec = entry.def?.dashboardPage;
      if (!spec || typeof entry.def?.dashboardPanel !== "function") continue;
      const meta = bot.module(name);
      out.push({ module: name, label: spec.label || meta?.label || name, icon: spec.icon ?? "◆", scope: spec.scope ?? "community", owner_only: !!spec.owner_only });
    }
    return out.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
  };

  // -- routes ---------------------------------------------------------------------------------------
  add("GET", "/api/health", (req, res) => json(res, 200, { ok: true, ready: true }));
  add("GET", "/api/auth/options", (req, res) => json(res, 200, { password: true, vector_code: !!cfg.get("dashboard.vector_code_login", true), bot: person(bot.client.user) }));

  add("GET", "/", (req, res) => {
    const index = join(STATIC, "index.html");
    if (!existsSync(index)) return html(res, 503, "<p>The dashboard's files aren't installed in this copy of Vectiq.</p>");
    file(res, index, { "Cache-Control": "no-cache" });
  });

  async function sendSignInLink(npub) {
    const minutes = Number(cfg.get("dashboard.code_minutes", 10));
    const [code, link] = store.newLogin(npub, minutes * 60);
    const base = String(cfg.get("dashboard.base_url", "")).replace(/\/+$/, "");
    const text = `🔐 **Vectiq dashboard sign-in**\nCode: **${code}**\nOr open: ${base}/auth/link?t=${link}\nIt works once and expires in ${minutes} minutes. If you didn't ask for this, ignore it.`;
    try {
      const user = await bot.client.users.fetch(npub);
      await user.send(text);
    } catch (e) {
      log(`could not DM a sign-in code to ${String(npub).slice(0, 12)}: ${e?.message}`);
    }
  }

  add("POST", "/api/auth/login", async (req, res) => {
    const data = await readJson(req);
    if (!loginLimit.allow(req.socket.remoteAddress ?? "?")) fail(429, "Too many sign-in attempts. Try again in a few minutes.");
    const username = String(data.username ?? "").trim().slice(0, 64);
    const password = String(data.password ?? "").slice(0, 256);
    if (!username || !password) fail(400, "Enter your username and password.");
    const [npub, why] = store.checkLogin(username, password);
    if (!npub) fail(401, why);
    if (!A.loaded) await A.load();
    if (!A.maySignIn(npub)) fail(403, "This account's Vector npub doesn't manage any community this bot serves.");
    startSession(res, store.newSession(npub, Number(cfg.get("dashboard.session_days", 7)) * 86400, String(req.headers["user-agent"] ?? "")));
    await audit(npub, "signed in", `password (${username})`);
    json(res, 200, { ok: true });
  });

  add("POST", "/api/auth/request", async (req, res) => {
    if (!cfg.get("dashboard.vector_code_login", true)) fail(403, "Sign-in with a Vector code is turned off. Use your username and password.");
    const data = await readJson(req);
    if (!ipLimit.allow(req.socket.remoteAddress ?? "?")) fail(429, "Too many sign-in attempts. Try again in a few minutes.");
    const npub = access.cleanNpub(String(data.npub ?? ""));
    if (!npub) fail(400, "That doesn't look like an npub.");
    if (!A.loaded) await A.load();
    if (!A.maySignIn(npub) || store.recentLogins(npub, 600) >= 3) return json(res, 200, { ok: true, message: GENERIC_SENT });
    await sendSignInLink(npub);
    json(res, 200, { ok: true, message: GENERIC_SENT });
  });

  add("POST", "/api/auth/verify", async (req, res) => {
    const data = await readJson(req);
    if (!verifyLimit.allow(req.socket.remoteAddress ?? "?")) fail(429, "Too many attempts. Try again in a few minutes.");
    const npub = access.cleanNpub(String(data.npub ?? ""));
    const code = String(data.code ?? "").trim();
    if (!npub || !/^\d+$/.test(code) || !store.redeemCode(npub, code)) fail(400, "That code is wrong or has expired. Ask for a new one.");
    if (!A.loaded) await A.load();
    if (!A.maySignIn(npub)) fail(403, "You don't manage any community this bot serves.");
    startSession(res, store.newSession(npub, Number(cfg.get("dashboard.session_days", 7)) * 86400, String(req.headers["user-agent"] ?? "")));
    await audit(npub, "signed in", "Vector code");
    json(res, 200, { ok: true });
  });

  add("GET", "/auth/link", async (req, res, { url }) => {
    const token = url.searchParams.get("t") ?? "";
    const npub = token && cfg.get("dashboard.vector_code_login", true) ? store.redeemLink(token) : null;
    if (!A.loaded) await A.load();
    if (!npub || !A.maySignIn(npub)) return html(res, 400, "<p>This sign-in link has expired or was already used. <a href='/'>Ask for a new one</a>.</p>");
    startSession(res, store.newSession(npub, Number(cfg.get("dashboard.session_days", 7)) * 86400, String(req.headers["user-agent"] ?? "")));
    await audit(npub, "signed in", "Vector link");
    redirect(res, "/");
  });

  add("POST", "/api/auth/logout", async (req, res) => {
    store.endSession(cookiesOf(req)[COOKIE] ?? "");
    clearSession(res);
    json(res, 200, { ok: true });
  });

  add("POST", "/api/auth/logout-everywhere", async (req, res) => {
    const npub = await current(req);
    const ended = store.endAllSessions(npub);
    clearSession(res);
    await audit(npub, "signed out everywhere", `${ended} session(s)`);
    json(res, 200, { ok: true, ended });
  });

  const userJson = (r) => ({
    username: r.username, npub: r.npub, person: person(A.actor(r.npub), r.npub),
    created_at: r.created_at, updated_at: r.updated_at, created_by: r.created_by, last_login: r.last_login,
    locked: r.locked_until > now(), can_sign_in: A.maySignIn(r.npub),
  });

  add("GET", "/api/account", async (req, res) => {
    const npub = await current(req);
    json(res, 200, { npub, usernames: store.usersFor(npub).map((r) => r.username) });
  });

  add("POST", "/api/account", async (req, res) => {
    const npub = await current(req);
    const data = await readJson(req);
    if (store.usersFor(npub).length) fail(409, "You already have a username. Change its password instead.");
    const username = String(data.username ?? "").trim();
    try {
      store.createUser(username, npub, String(data.password ?? ""), npub);
    } catch (e) {
      if (e instanceof Error && e.name === "PasswordError") fail(400, e.message);
      if (e?.constructor?.name === "PasswordError") fail(400, e.message);
      throw e;
    }
    await audit(npub, "created own login", username);
    json(res, 200, { ok: true, message: `You can now sign in as ${username}.` });
  });

  add("PUT", "/api/account/password", async (req, res) => {
    const npub = await current(req);
    const data = await readJson(req);
    const username = String(data.username ?? "").trim();
    const row = store.user(username);
    if (!row || row.npub !== npub) fail(404, "That isn't your username.");
    const [okNpub, why] = store.checkLogin(username, String(data.current ?? ""));
    if (!okNpub) fail(400, String(why).includes("Wrong") ? "Your current password is wrong." : why);
    try {
      store.setPassword(username, String(data.new ?? ""));
    } catch (e) {
      if (e?.constructor?.name === "PasswordError") fail(400, e.message);
      throw e;
    }
    await audit(npub, "changed password", username);
    json(res, 200, { ok: true, message: "Password changed." });
  });

  add("GET", "/api/users", async (req, res) => {
    await owner(req);
    json(res, 200, { users: store.users().map(userJson) });
  });

  add("POST", "/api/users", async (req, res) => {
    const npub = await owner(req);
    const data = await readJson(req);
    const target = access.cleanNpub(String(data.npub ?? ""));
    if (!target) fail(400, "Give the npub this login is for.");
    const username = String(data.username ?? "").trim();
    try {
      store.createUser(username, target, String(data.password ?? ""), npub);
    } catch (e) {
      if (e?.constructor?.name === "PasswordError") fail(400, e.message);
      throw e;
    }
    await audit(npub, "created login", `${username} → ${target}`);
    const warn = A.maySignIn(target) ? "" : " Note: that npub doesn't manage any community here yet, so it can't sign in until it does.";
    json(res, 200, { ok: true, message: `Created ${username}.${warn}` });
  });

  add("POST", "/api/users/:username/password", async (req, res, { params }) => {
    const npub = await owner(req);
    const data = await readJson(req);
    if (!store.user(params.username)) fail(404, "No such user.");
    try {
      store.setPassword(params.username, String(data.password ?? ""));
    } catch (e) {
      if (e?.constructor?.name === "PasswordError") fail(400, e.message);
      throw e;
    }
    await audit(npub, "reset password", params.username);
    json(res, 200, { ok: true, message: `New password set for ${params.username}. It also unlocks the account.` });
  });

  add("DELETE", "/api/users/:username", async (req, res, { params }) => {
    const npub = await owner(req);
    const row = store.user(params.username);
    if (!row) fail(404, "No such user.");
    store.deleteUser(params.username);
    const ended = row.npub === npub ? 0 : store.endAllSessions(row.npub);
    await audit(npub, "deleted login", `${params.username} (${ended} session(s) ended)`);
    json(res, 200, { ok: true, message: `Deleted ${params.username} and signed them out.` });
  });

  add("GET", "/api/me", async (req, res) => {
    const npub = await current(req);
    const actor = A.actor(npub);
    json(res, 200, {
      user: { ...person(actor, npub), name: String(actor?.displayName ?? "") || `${npub.slice(0, 12)}…` },
      owner: A.isOwner(npub), bot: person(bot.client.user), prefix: cfg.prefix,
      modules: Object.fromEntries(Object.entries(cfg.get("modules", {}) ?? {}).map(([k, v]) => [k, !!v])),
      panels: panels().filter((p) => A.isOwner(npub) || !p.owner_only),
      communities: A.manageable(npub).map((g) => ({ id: String(g.id), name: g.name, members: g.memberCount ?? membersOf(g).length, access: A.levels(g, npub), configure: A.canConfigure(g, npub) })),
    });
  });

  const panelFor = (name, npub, gid) => {
    const spec = panels().find((p) => p.module === name);
    if (!spec) fail(404, "That module has no dashboard page, or it's switched off.");
    if (spec.owner_only && !A.isOwner(npub)) fail(403, "Only bot owners can open this page.");
    const guild = gid ? community(gid, npub) : null;
    if (guild && !A.allows(guild, npub, "modules", false)) fail(403, "You don't have access to module pages in this community.");
    if (spec.scope === "community" && !guild) fail(400, "Pick a community first.");
    const entry = bot.loaded.get(name);
    return { entry, guild };
  };

  add("GET", "/api/panel/:name", async (req, res, { params, url }) => {
    const npub = await current(req);
    const { entry, guild } = panelFor(params.name, npub, url.searchParams.get("gid") ?? "");
    let data;
    try {
      data = await entry.def.dashboardPanel(guild, npub);
    } catch (e) {
      fail(500, `The module couldn't draw its page: ${e?.message ?? e}`);
    }
    for (const sec of data.sections ?? []) if (sec.type === "actions") sec.items = (sec.items ?? []).filter((a) => A.isOwner(npub) || !a.owner);
    json(res, 200, data);
  });

  add("POST", "/api/panel/:name/action/:action", async (req, res, { params }) => {
    const npub = await current(req);
    const data = await readJson(req);
    const { entry, guild } = panelFor(params.name, npub, String(data.gid ?? ""));
    const panel = await entry.def.dashboardPanel(guild, npub);
    const item = (panel.sections ?? []).filter((s) => s.type === "actions").flatMap((s) => s.items ?? []).find((a) => a.id === params.action);
    if (!item) fail(404, "That button isn't on this page.");
    if (item.owner && !A.isOwner(npub)) fail(403, "Only bot owners can do that.");
    let message;
    try {
      message = await entry.def.dashboardAction(params.action, guild, npub, data.data ?? {});
    } catch (e) {
      fail(400, e?.message ?? e);
    }
    await audit(npub, `${params.name}: ${item.label ?? params.action}`, "", guild);
    json(res, 200, { ok: true, message: message || "Done." });
  });

  add("GET", "/api/c/:gid", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    json(res, 200, { community: { id: String(g.id), name: g.name }, members: g.memberCount ?? membersOf(g).length });
  });

  add("GET", "/api/c/:gid/overview", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const gid = String(g.id);
    const s = bot.stores;
    const days = s.activity.daily(gid, 30);
    const top = s.activity.topChannels(gid, 6);
    const weekAgo = now() - 7 * 86400;
    const recent = s.moderation.recent(gid, 8);
    json(res, 200, {
      community: { id: gid, name: g.name, members: g.memberCount ?? membersOf(g).length, owner: who(g, g.ownerId), channels: textChannelsOf(g).length, roles: rolesOf(g).length },
      bot_can: {},
      stats: {
        ranked: s.levels.count(gid), open_tickets: s.tickets.openTickets(gid).length, giveaways: s.giveaways.active(gid).length,
        cases_week: s.moderation.recent(gid, 500).filter((c) => c.created_at >= weekAgo).length,
        economy: totals(gid), onboarding: s.onboarding.counts(gid), role_menus: s.roleMenus.menus(gid).length,
      },
      activity: [...days].reverse().map((r) => ({ day: r.day, messages: r.m || 0, joins: r.j || 0, leaves: r.l || 0 })),
      top_channels: top.map((r) => ({ id: r.channel_id, name: g.channels?.resolve?.(r.channel_id)?.name ?? null, messages: r.m })),
      recent_cases: recent.map((c) => caseJson(g, c)),
    });
  });

  add("GET", "/api/c/:gid/channels", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    json(res, 200, { channels: textChannelsOf(g).map(channelJson), roles: rolesOf(g).filter((r) => !isDefaultRole(r)).map(roleJson) });
  });

  add("GET", "/api/c/:gid/setup-check", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const problems = [];
    for (const [path, f] of Object.entries(schema.FIELDS)) {
      const ref = cfg.get(path);
      if (f.type === "channel" && ref && cfg.get(`modules.${path.split(".")[0]}`, true) !== false && bot.findChannel(g, ref) === null) problems.push(`${f.label}: no channel matches "${ref}".`);
    }
    const ver = bot.verification;
    if (ver && typeof ver.warnings === "function") problems.push(...ver.warnings(g).map((w) => w.replaceAll("**", "")));
    json(res, 200, { problems });
  });

  add("GET", "/api/c/:gid/members", async (req, res, { params, url }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const gid = String(g.id);
    const q = String(url.searchParams.get("q") ?? "").trim().toLowerCase();
    const offset = Math.max(Number(url.searchParams.get("offset") ?? 0) || 0, 0);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50) || 50, 1), 200);
    const filter = String(url.searchParams.get("filter") ?? "");
    const warns = warningCounts(gid);
    let rows = membersOf(g).filter((m) => !q || String(m.id).toLowerCase().includes(q) || nameOf(m, "").toLowerCase().includes(q));
    if (filter === "warned") rows = rows.filter((m) => warns[m.id]);
    else if (filter === "admins") rows = rows.filter((m) => safe(() => m.permissions?.has?.("Administrator")));
    else if (filter === "timed_out") rows = rows.filter((m) => safe(() => m.isCommunicationDisabled?.() ?? !!m.communicationDisabledUntil));
    else if (filter === "bots") rows = rows.filter((m) => m.user?.bot);
    const total = rows.length;
    rows.sort((a, b) => nameOf(a, a.id).toLowerCase().localeCompare(nameOf(b, b.id).toLowerCase()));
    const page = rows.slice(offset, offset + limit);
    const ids = page.map((m) => String(m.id));
    const levels = levelsMany(gid, ids);
    const coins = balances(gid, ids);
    json(res, 200, {
      total,
      members: page.map((m) => ({
        ...person(m), bot: !!m.user?.bot, admin: safe(() => m.permissions?.has?.("Administrator")),
        timed_out: safe(() => m.isCommunicationDisabled?.() ?? !!m.communicationDisabledUntil), owner: m.id === g.ownerId,
        roles: roleIdsOf(m).filter((id) => !isDefaultRole(g.roles?.resolve?.(id))),
        level: (levels[m.id] ?? [0, 0])[1], xp: (levels[m.id] ?? [0, 0])[0], coins: coins[m.id] ?? null, warnings: warns[m.id] ?? 0,
      })),
    });
  });

  add("GET", "/api/c/:gid/members/:uid", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const gid = String(g.id);
    const uid = params.uid;
    const m = g.members?.resolve?.(uid) ?? null;
    const s = bot.stores;
    const rank = s.levels.rank(gid, uid);
    const wallet = s.economy.wallet(gid, uid, { start: Number(cfg.get("economy.start_balance", 0)) });
    const onboarding = s.onboarding.get(gid, uid);
    json(res, 200, {
      member: {
        ...person(m, uid), in_community: !!m, bot: !!m?.user?.bot, admin: safe(() => m?.permissions?.has?.("Administrator")),
        timed_out: safe(() => m?.isCommunicationDisabled?.() ?? !!m?.communicationDisabledUntil), timed_out_until: ts(m?.communicationDisabledUntil),
        joined_at: ts(m?.joinedAt), roles: roleIdsOf(m).filter((id) => !isDefaultRole(g.roles?.resolve?.(id))), owner: uid === g.ownerId,
      },
      rank: { position: rank.position, level: rank.level, xp: rank.xp, messages: rank.messages, into: rank.intoLevel, span: rank.levelSpan },
      wallet: { cash: wallet.balance, bank: wallet.bank, streak: wallet.dailyStreak },
      transactions: s.economy.history(gid, uid, 15),
      inventory: s.economy.inventory(gid, uid),
      cases: s.moderation.forUser(gid, uid).map((c) => caseJson(g, c)),
      games: s.games.forUser(gid, uid),
      onboarding: onboarding ?? null,
    });
  });

  add("POST", "/api/c/:gid/members/:uid/action", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const gid = String(g.id);
    const data = await readJson(req);
    const action = String(data.action ?? "");
    const reason = String(data.reason ?? "").slice(0, 400);
    const actor = A.actor(npub, g);
    const notes = [];
    let msg;
    if (action === "warn") {
      const m = targetMember(g, npub, params.uid);
      const c = bot.stores.moderation.add(gid, params.uid, String(actor.id), "warn", reason);
      const count = bot.stores.moderation.warnings(gid, params.uid).length;
      const threshold = Number(cfg.get("moderation.warn_threshold", 3));
      if (count >= threshold) {
        const how = cfg.get("moderation.warn_action", "timeout");
        if (how === "timeout") {
          const minutes = Number(cfg.get("moderation.warn_action_minutes", 60));
          await act(m.timeout(minutes * 60_000, reason || null), "time them out");
          bot.stores.moderation.add(gid, params.uid, String(bot.client.user?.id), "timeout", `warning limit (${count})`, { expiresAt: now() + minutes * 60 });
          notes.push(`They reached the warning limit, so I timed them out for ${formatDuration(minutes * 60)}.`);
        } else if (how === "kick" || how === "ban") {
          await act(how === "kick" ? m.kick(reason || null) : m.ban({ reason: reason || null }), `${how} them`);
          bot.stores.moderation.add(gid, params.uid, String(bot.client.user?.id), how, `warning limit (${count})`);
          notes.push(`They reached the warning limit, so I ${how === "kick" ? "kicked" : "banned"} them.`);
        }
      }
      msg = `Warned ${nameOf(m)} (case #${c.id}, warning ${count}).`;
    } else if (action === "timeout" || action === "tempban") {
      const m = targetMember(g, npub, params.uid);
      let seconds;
      try {
        seconds = parseDuration(String(data.duration ?? ""));
      } catch (e) {
        if (e instanceof DurationError) fail(400, e.message);
        throw e;
      }
      if (action === "timeout") {
        const longest = Number(cfg.get("moderation.mute_max_days", 28)) * 86400;
        if (seconds > longest) fail(400, `The longest timeout is ${formatDuration(longest)}.`);
        await act(m.timeout(seconds * 1000, reason || null), "time them out");
      } else await act(m.ban({ reason: reason || null }), "ban them");
      const c = bot.stores.moderation.add(gid, params.uid, String(actor.id), action, reason, { expiresAt: now() + seconds });
      msg = `${action === "timeout" ? "Timed out" : "Banned"} ${nameOf(m)} for ${formatDuration(seconds)} (case #${c.id}).`;
    } else if (action === "untimeout") {
      const m = targetMember(g, npub, params.uid);
      await act(m.timeout(null), "lift the timeout");
      for (const c of bot.stores.moderation.forUser(gid, params.uid, { action: "timeout", activeOnly: true })) bot.stores.moderation.deactivate(gid, c.id);
      msg = `Lifted the timeout on ${nameOf(m)}.`;
    } else if (action === "kick" || action === "ban") {
      const m = targetMember(g, npub, params.uid);
      await act(action === "kick" ? m.kick(reason || null) : m.ban({ reason: reason || null }), `${action} them`);
      const c = bot.stores.moderation.add(gid, params.uid, String(actor.id), action, reason);
      msg = `${action === "kick" ? "Kicked" : "Banned"} ${nameOf(m)} (case #${c.id}).`;
    } else if (action === "clearwarns") {
      msg = `Cleared ${bot.stores.moderation.clearWarnings(gid, params.uid)} warning(s).`;
    } else fail(400, "Unknown action.");
    await audit(npub, action, `${params.uid} ${reason}`.trim(), g);
    json(res, 200, { ok: true, message: [msg, ...notes].join(" ") });
  });

  add("POST", "/api/c/:gid/members/:uid/xp", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const data = await readJson(req);
    if (data.reset) {
      bot.stores.levels.reset(String(g.id), params.uid);
      await audit(npub, "reset XP", params.uid, g);
      return json(res, 200, { ok: true, message: "XP reset." });
    }
    const amount = int(data.amount, "Amount");
    const rank = bot.stores.levels.addXp(String(g.id), params.uid, amount);
    await audit(npub, "changed XP", `${params.uid} ${amount >= 0 ? "+" : ""}${amount}`, g);
    json(res, 200, { ok: true, message: `Now level ${rank.level} with ${rank.xp.toLocaleString("en-US")} XP.` });
  });

  add("POST", "/api/c/:gid/members/:uid/coins", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const data = await readJson(req);
    const amount = int(data.amount, "Amount");
    const reason = String(data.reason || "adjusted in the dashboard").slice(0, 100);
    let cash;
    try {
      cash = bot.stores.economy.adjust(String(g.id), params.uid, amount, reason, { start: Number(cfg.get("economy.start_balance", 0)) });
    } catch (e) {
      if (e?.constructor?.name === "InsufficientFunds") fail(400, `They only have ${e.have.toLocaleString("en-US")} in cash.`);
      throw e;
    }
    await audit(npub, "changed coins", `${params.uid} ${amount >= 0 ? "+" : ""}${amount} ${reason}`, g);
    json(res, 200, { ok: true, message: `Cash is now ${cash.toLocaleString("en-US")}.` });
  });

  add("POST", "/api/c/:gid/members/:uid/roles", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const data = await readJson(req);
    const m = g.members?.resolve?.(params.uid) ?? fail(404, "That member isn't in this community.");
    const role = g.roles?.resolve?.(String(data.role ?? "")) ?? fail(400, "Pick a role.");
    const addRole = data.add !== false;
    await act(addRole ? m.roles.add(role, "dashboard") : m.roles.remove(role, "dashboard"), "change roles");
    await audit(npub, addRole ? "gave role" : "removed role", `${role.name} ${params.uid}`, g);
    json(res, 200, { ok: true, message: `${addRole ? "Gave" : "Removed"} ${role.name}.` });
  });

  // -- channels, categories, roles, permissions -----------------------------------------------------
  add("GET", "/api/c/:gid/structure", async (req, res, { params }) => {
    const npub = await current(req);
    json(res, 200, structureOf(community(params.gid, npub)));
  });

  add("POST", "/api/c/:gid/channels", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    const name = String(d.name ?? "").trim();
    if (!name) fail(400, "give the channel a name");
    const kind = String(d.kind ?? "text").toLowerCase();
    if (!["text", "voice", "forum"].includes(kind)) fail(400, "kind must be text, voice or forum");
    const cat = d.category ? g.channels?.resolve?.(String(d.category)) : null;
    let ch;
    try {
      ch = await g.channels.create({ name, type: kind === "voice" ? 2 : kind === "forum" ? 15 : 0, topic: d.topic || undefined, parent: cat?.id ?? null, private: !!d.private });
    } catch (e) {
      fail(502, `That didn't work (created channel): ${e?.message ?? e}`);
    }
    await audit(npub, "created channel", name, g);
    json(res, 200, { ok: true, message: `Created #${ch.name}.`, channel: channelFullJson(ch) });
  });

  add("PATCH", "/api/c/:gid/channels/:cid", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    const ch = g.channels?.resolve?.(params.cid) ?? fail(400, "Pick a text channel.");
    try {
      if (d.name !== undefined && String(d.name).trim() && String(d.name).trim() !== ch.name) await ch.setName(String(d.name).trim());
      if (d.topic !== undefined && ch.setTopic) await ch.setTopic(String(d.topic));
      if (d.category !== undefined) await ch.setParent(d.category ? String(d.category) : null);
      if (d.private !== undefined && ch.setPrivate) await ch.setPrivate(!!d.private);
      if (d.position !== undefined && ch.setPosition) await ch.setPosition(Number(d.position));
    } catch (e) {
      fail(502, `That didn't work (edited channel): ${e?.message ?? e}`);
    }
    await audit(npub, "edited channel", params.cid, g);
    json(res, 200, { ok: true, message: `Saved #${ch.name}.`, channel: channelFullJson(ch) });
  });

  add("DELETE", "/api/c/:gid/channels/:cid", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const ch = g.channels?.resolve?.(params.cid);
    if (!ch) fail(400, "Pick a text channel.");
    const name = ch.name;
    try {
      await ch.delete();
    } catch (e) {
      fail(502, `That didn't work (deleted channel): ${e?.message ?? e}`);
    }
    await audit(npub, "deleted channel", params.cid, g);
    json(res, 200, { ok: true, message: `Deleted #${name}.` });
  });

  add("POST", "/api/c/:gid/categories", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    const name = String(d.name ?? "").trim();
    if (!name) fail(400, "give the category a name");
    let c;
    try {
      c = await g.channels.create({ name, type: 4 });
    } catch (e) {
      fail(502, `That didn't work (created category): ${e?.message ?? e}`);
    }
    await audit(npub, "created category", name, g);
    json(res, 200, { ok: true, message: `Created ${c.name}.`, category: { id: String(c.id), name: c.name } });
  });

  add("PATCH", "/api/c/:gid/categories/:cid", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    const c = g.channels?.resolve?.(params.cid);
    if (!c) fail(400, "No such category.");
    try {
      await c.setName(String(d.name ?? "").trim());
    } catch (e) {
      fail(502, `That didn't work (renamed category): ${e?.message ?? e}`);
    }
    await audit(npub, "renamed category", params.cid, g);
    json(res, 200, { ok: true, message: `Renamed to ${c.name}.` });
  });

  add("DELETE", "/api/c/:gid/categories/:cid", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const c = g.channels?.resolve?.(params.cid);
    if (!c) fail(400, "No such category.");
    const name = c.name;
    try {
      await c.delete();
    } catch (e) {
      fail(502, `That didn't work (deleted category): ${e?.message ?? e}`);
    }
    await audit(npub, "deleted category", params.cid, g);
    json(res, 200, { ok: true, message: `Deleted ${name}. Its channels moved out of it.` });
  });

  add("PUT", "/api/c/:gid/overwrites", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    const ch = g.channels?.resolve?.(String(d.where ?? ""));
    if (!ch || !ch.permissionOverwrites) fail(400, "Pick a channel or category.");
    const target = String(d.target ?? "");
    if (!target) fail(400, "Pick a role.");
    const allow = Array.isArray(d.allow) ? d.allow : [];
    const deny = Array.isArray(d.deny) ? d.deny : [];
    try {
      if (!allow.length && !deny.length) await ch.permissionOverwrites.delete(target);
      else await ch.permissionOverwrites.set([{ id: target, allow: sdkPerms(allow), deny: sdkPerms(deny) }]);
    } catch (e) {
      fail(502, `That didn't work (changed permissions): ${e?.message ?? e}`);
    }
    await audit(npub, "changed permissions", `${d.where} ${target}`, g);
    const name = g.roles?.resolve?.(target)?.name ?? target;
    json(res, 200, { ok: true, message: `${allow.length || deny.length ? "Saved" : "Reset"} ${name} in ${ch.name}.`, where: ch.name, target: name, allow, deny });
  });

  add("POST", "/api/c/:gid/roles", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    const name = String(d.name ?? "").trim();
    if (!name) fail(400, "give the role a name");
    let r;
    try {
      r = await g.roles.create({ name, permissions: sdkPerms(d.permissions), color: d.colour || undefined, hoist: !!d.hoist, mentionable: !!d.mentionable });
    } catch (e) {
      fail(502, `That didn't work (created role): ${e?.message ?? e}`);
    }
    await audit(npub, "created role", name, g);
    json(res, 200, { ok: true, message: `Created ${r.name}.`, role: roleJson(r) });
  });

  add("PATCH", "/api/c/:gid/roles/:rid", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    const r = g.roles?.resolve?.(params.rid) ?? fail(400, "No such role.");
    try {
      const changes = {};
      if (d.name !== undefined && String(d.name).trim()) changes.name = String(d.name).trim();
      if (d.permissions !== undefined) changes.permissions = sdkPerms(d.permissions);
      if (d.colour !== undefined) changes.color = d.colour || 0;
      if (d.hoist !== undefined) changes.hoist = !!d.hoist;
      if (d.mentionable !== undefined) changes.mentionable = !!d.mentionable;
      await r.edit(changes);
    } catch (e) {
      fail(502, `That didn't work (edited role): ${e?.message ?? e}`);
    }
    await audit(npub, "edited role", params.rid, g);
    json(res, 200, { ok: true, message: `Saved ${r.name}.`, role: roleJson(r) });
  });

  add("DELETE", "/api/c/:gid/roles/:rid", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const r = g.roles?.resolve?.(params.rid) ?? fail(400, "No such role.");
    const name = r.name;
    try {
      await r.delete();
    } catch (e) {
      fail(502, `That didn't work (deleted role): ${e?.message ?? e}`);
    }
    await audit(npub, "deleted role", params.rid, g);
    json(res, 200, { ok: true, message: `Deleted ${name}.` });
  });

  add("PUT", "/api/c/:gid/roles-order", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    try {
      await g.roles.setPositions((Array.isArray(d.order) ? d.order : []).map(String));
    } catch (e) {
      fail(502, `That didn't work (reordered roles): ${e?.message ?? e}`);
    }
    await audit(npub, "reordered roles", "", g);
    json(res, 200, { ok: true, message: "Role order saved." });
  });

  add("PUT", "/api/c/:gid/everyone", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    try {
      await g.setEveryonePermissions(sdkPerms(d.permissions));
    } catch (e) {
      fail(502, `That didn't work (changed @everyone): ${e?.message ?? e}`);
    }
    await audit(npub, "changed @everyone", "", g);
    json(res, 200, { ok: true, message: "Saved what @everyone may do." });
  });

  // -- moderation -----------------------------------------------------------------------------------
  add("GET", "/api/c/:gid/cases", async (req, res, { params, url }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const gid = String(g.id);
    const action = String(url.searchParams.get("action") ?? "");
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50) || 50, 1), 500);
    const offset = Math.max(Number(url.searchParams.get("offset") ?? 0) || 0, 0);
    const sql = `SELECT * FROM mod_cases WHERE guild_id=?${action ? " AND action=?" : ""} ORDER BY id DESC LIMIT ? OFFSET ?`;
    const args = action ? [gid, action, limit, offset] : [gid, limit, offset];
    const rows = bot.db.all(sql, args).map((r) => ({ ...r, active: !!r.active }));
    const total = bot.db.scalar(`SELECT COUNT(*) FROM mod_cases WHERE guild_id=?${action ? " AND action=?" : ""}`, action ? [gid, action] : [gid], 0);
    json(res, 200, { cases: rows.map((c) => caseJson(g, c)), total });
  });

  add("POST", "/api/c/:gid/cases/:case/deactivate", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const id = int(params.case, "Case");
    if (!bot.stores.moderation.deactivate(String(g.id), id)) fail(404, "No such case.");
    await audit(npub, "removed case", `#${id}`, g);
    json(res, 200, { ok: true, message: `Case #${id} is no longer active.` });
  });

  add("GET", "/api/c/:gid/bans", async (req, res, { params, url }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    let out;
    try {
      out = all(await g.bans.fetch()).map((entry) => {
        const uid = String(entry.user?.id ?? entry.user?.npub ?? entry.id);
        return { ...person(entry.user ?? entry, uid), reason: entry.reason ?? "" };
      });
    } catch (e) {
      fail(502, `Couldn't read the ban list: ${e?.message ?? e}`);
    }
    const offset = Math.max(Number(url.searchParams.get("offset") ?? 0) || 0, 0);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50) || 50, 1), 200);
    json(res, 200, { bans: out.slice(offset, offset + limit), total: out.length });
  });

  add("POST", "/api/c/:gid/bans/:uid/unban", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    await act(g.bans.remove(params.uid, "dashboard"), "unban");
    await audit(npub, "unban", params.uid, g);
    json(res, 200, { ok: true, message: "Unbanned." });
  });

  // -- leveling -------------------------------------------------------------------------------------
  add("GET", "/api/c/:gid/leveling", async (req, res, { params, url }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const gid = String(g.id);
    const page = Math.max(Number(url.searchParams.get("page") ?? 1) || 1, 1);
    const rows = bot.stores.levels.leaderboard(gid, 25, (page - 1) * 25);
    const rewards = bot.stores.levels.rewards(gid);
    json(res, 200, {
      total: bot.stores.levels.count(gid), page,
      leaderboard: rows.map((r) => ({ ...who(g, r.userId), position: r.position, level: r.level, xp: r.xp, messages: r.messages, into: r.intoLevel, span: r.levelSpan })),
      rewards: [...rewards.entries()].map(([level, rid]) => ({ level, role: g.roles?.resolve?.(rid) ? roleJson(g.roles.resolve(rid)) : { id: rid, name: "(deleted role)", color: null } })),
    });
  });

  add("GET", "/api/c/:gid/leaderboard.png", async (req, res) => {
    await current(req);
    fail(404, "The leaderboard picture isn't in vectiq-js yet; the dashboard shows the table.");
  });

  add("POST", "/api/c/:gid/rewards", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    const level = int(d.level, "Level");
    if (level < 1 || level > 500) fail(400, "Level must be 1–500.");
    const role = g.roles?.resolve?.(String(d.role ?? "")) ?? fail(400, "Pick a role.");
    bot.stores.levels.setReward(String(g.id), level, String(role.id));
    await audit(npub, "set level reward", `${level} → ${role.name}`, g);
    json(res, 200, { ok: true, message: `Level ${level} now gives ${role.name}.` });
  });

  add("DELETE", "/api/c/:gid/rewards/:level", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const level = int(params.level, "Level");
    if (!bot.stores.levels.removeReward(String(g.id), level)) fail(404, "No reward at that level.");
    await audit(npub, "removed level reward", String(level), g);
    json(res, 200, { ok: true, message: "Removed." });
  });

  // -- economy --------------------------------------------------------------------------------------
  add("GET", "/api/c/:gid/economy", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const gid = String(g.id);
    const richest = bot.db.all("SELECT user_id, balance, bank FROM wallets WHERE guild_id=? ORDER BY balance+bank DESC, user_id LIMIT 25", [gid]);
    json(res, 200, {
      currency: { name: cfg.get("economy.currency_name"), symbol: cfg.get("economy.currency_symbol") },
      totals: totals(gid),
      richest: richest.map((w) => ({ ...who(g, w.user_id), cash: w.balance, bank: w.bank })),
      shop: bot.stores.economy.shop(gid).map((i) => ({ id: i.id, name: i.name, price: i.price, description: i.description, role: i.role_id && g.roles?.resolve?.(i.role_id) ? roleJson(g.roles.resolve(i.role_id)) : null, stock: i.stock })),
    });
  });

  add("POST", "/api/c/:gid/shop", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    const name = String(d.name ?? "").trim().slice(0, 60);
    if (!name) fail(400, "Give the item a name.");
    const price = int(d.price, "Price");
    if (price < 0) fail(400, "Price can't be negative.");
    const stock = d.stock === null || d.stock === undefined || d.stock === "" ? null : int(d.stock, "Stock");
    const roleId = String(d.role ?? "") || null;
    if (roleId && !g.roles?.resolve?.(roleId)) fail(400, "That role doesn't exist.");
    if (bot.db.one("SELECT 1 FROM shop_items WHERE guild_id=? AND name=? COLLATE NOCASE", [String(g.id), name])) fail(409, "There's already an item with that name.");
    bot.stores.economy.addItem(String(g.id), name, price, String(d.description ?? "").slice(0, 200), roleId, stock);
    await audit(npub, "added shop item", `${name} (${price})`, g);
    json(res, 200, { ok: true, message: `Added ${name}.` });
  });

  add("DELETE", "/api/c/:gid/shop/:name", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    if (!bot.stores.economy.removeItem(String(g.id), params.name)) fail(404, "No such item.");
    await audit(npub, "removed shop item", params.name, g);
    json(res, 200, { ok: true, message: `Removed ${params.name}.` });
  });

  // -- tickets --------------------------------------------------------------------------------------
  const ticketJson = (g, t) => {
    const ch = t.channel_id ? g.channels?.resolve?.(t.channel_id) : null;
    return { id: t.id, user: who(g, t.user_id), subject: t.subject, status: t.status, claimed_by: t.claimed_by ? who(g, t.claimed_by) : null, created_at: t.created_at, closed_at: t.closed_at, channel: ch ? channelJson(ch) : null };
  };
  add("GET", "/api/c/:gid/tickets", async (req, res, { params, url }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const status = String(url.searchParams.get("status") ?? "");
    const rows = bot.db.all(`SELECT * FROM tickets WHERE guild_id=?${status ? " AND status=?" : ""} ORDER BY id DESC LIMIT 200`, status ? [String(g.id), status] : [String(g.id)]);
    json(res, 200, { tickets: rows.map((t) => ({ ...ticketJson(g, t), messages: bot.db.scalar("SELECT COUNT(*) FROM ticket_messages WHERE ticket_id=?", [t.id], 0) })) });
  });

  const ownTicket = (g, id) => {
    const t = bot.stores.tickets.get(id);
    if (!t || t.guild_id !== String(g.id)) fail(404, "No such ticket.");
    return t;
  };

  add("GET", "/api/c/:gid/tickets/:ticket", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const t = ownTicket(g, int(params.ticket, "Ticket"));
    json(res, 200, { ticket: ticketJson(g, t), transcript: bot.stores.tickets.transcript(t.id).map((r) => ({ author: who(g, r.author_id), content: r.content, at: r.sent_at })) });
  });

  add("POST", "/api/c/:gid/tickets/:ticket/claim", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const t = ownTicket(g, int(params.ticket, "Ticket"));
    if (!bot.stores.tickets.claim(t.id, npub)) fail(409, "Already claimed or closed.");
    const ch = t.channel_id ? g.channels?.resolve?.(t.channel_id) : null;
    if (ch) await act(ch.send(`✅ ${nameOf(A.actor(npub, g))} is handling this ticket.`), "post in the ticket");
    await audit(npub, "claimed ticket", `#${t.id}`, g);
    json(res, 200, { ok: true, message: `You're handling ticket #${t.id}.` });
  });

  add("POST", "/api/c/:gid/tickets/:ticket/close", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const t = ownTicket(g, int(params.ticket, "Ticket"));
    if (t.status !== "open") fail(409, "Already closed.");
    const ch = t.channel_id ? g.channels?.resolve?.(t.channel_id) : null;
    const lines = bot.stores.tickets.transcript(t.id);
    if (!bot.stores.tickets.close(t.id, npub)) fail(409, "Already closed.");
    bot.emitEvent(g, "tickets", `Ticket #${t.id} closed`, `${lines.length} message(s). closed in the dashboard`);
    if (cfg.get("tickets.log_channel")) await bot.logTo(g, cfg.get("tickets.log_channel"), `Ticket #${t.id} closed`, `**By:** ${nameOf(A.actor(npub, g))}\n**Messages saved:** ${lines.length}\n**Reason:** closed in the dashboard`);
    if (ch) await ch.delete().catch(() => {});
    await audit(npub, "closed ticket", `#${t.id}`, g);
    json(res, 200, { ok: true, message: `Ticket #${t.id} closed.` });
  });

  // -- role menus -----------------------------------------------------------------------------------
  add("GET", "/api/c/:gid/rolemenus", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const menus = bot.stores.roleMenus.menus(String(g.id)).map((menu) => {
      const ch = g.channels?.resolve?.(menu.channel_id);
      return {
        id: menu.id, title: menu.title, channel: ch ? channelJson(ch) : null,
        options: bot.stores.roleMenus.options(menu.id).map((o) => ({ emoji: o.emoji, role: g.roles?.resolve?.(o.role_id) ? roleJson(g.roles.resolve(o.role_id)) : { id: o.role_id, name: o.label || "?", color: null } })),
      };
    });
    json(res, 200, { menus });
  });

  add("POST", "/api/c/:gid/rolemenus", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    moduleOn("roles");
    const ch = pickChannel(g, d.channel);
    const title = String(d.title ?? "").trim().slice(0, 100);
    if (!title) fail(400, "Give the menu a title.");
    const options = (Array.isArray(d.options) ? d.options : []).filter((o) => o && typeof o === "object").map((o) => [String(o.emoji ?? "").trim(), String(o.role ?? "").trim()]).filter(([e, r]) => e && r);
    if (!options.length) fail(400, "Add at least one emoji and role.");
    if (new Set(options.map(([e]) => e)).size !== options.length) fail(400, "Each emoji can only be used once.");
    const named = options.map(([emoji, role]) => [emoji, g.roles?.resolve?.(role)?.name ?? role]);
    const menu = await act(buildMenu(bot, g, ch, title, named), "post the menu");
    await audit(npub, "created role menu", `#${menu.id} ${title} in #${ch.name}`, g);
    json(res, 200, { ok: true, message: `Menu #${menu.id} is live in #${ch.name}.` });
  });

  add("DELETE", "/api/c/:gid/rolemenus/:menu", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    if (!bot.stores.roleMenus.delete(String(g.id), int(params.menu, "Menu"))) fail(404, "No such menu.");
    await audit(npub, "deleted role menu", `#${params.menu}`, g);
    json(res, 200, { ok: true, message: "Deleted. The message stays in the channel; reactions on it no longer give roles." });
  });

  // -- giveaways ------------------------------------------------------------------------------------
  add("GET", "/api/c/:gid/giveaways", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const rows = bot.db.all("SELECT * FROM giveaways WHERE guild_id=? ORDER BY id DESC LIMIT 50", [String(g.id)]);
    json(res, 200, {
      giveaways: rows.map((gw) => ({
        id: gw.id, prize: gw.prize, winners: gw.winners, ends_at: gw.ends_at, ended: !!gw.ended,
        host: who(g, gw.host_id), channel: g.channels?.resolve?.(gw.channel_id) ? channelJson(g.channels.resolve(gw.channel_id)) : null,
        entries: bot.db.scalar("SELECT COUNT(*) FROM giveaway_entries WHERE giveaway_id=?", [gw.id], 0),
      })),
      max_winners: Number(cfg.get("giveaways.max_winners", 10)),
    });
  });

  add("POST", "/api/c/:gid/giveaways", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    moduleOn("giveaways");
    const ch = pickChannel(g, d.channel);
    const prize = String(d.prize ?? "").trim().slice(0, 200);
    if (!prize) fail(400, "What's the prize?");
    let seconds;
    try {
      seconds = parseDuration(String(d.duration ?? ""));
    } catch (e) {
      if (e instanceof DurationError) fail(400, e.message);
      throw e;
    }
    if (seconds < Number(cfg.get("giveaways.min_minutes", 1)) * 60) fail(400, "That is too short.");
    const winners = int(d.winners ?? 1, "Winners");
    const gw = await act(launchGiveaway(bot, g, ch, A.actor(npub, g), seconds, winners, prize), "start the giveaway");
    await audit(npub, "started giveaway", `#${gw.id} ${prize}`, g);
    json(res, 200, { ok: true, message: `Giveaway #${gw.id} is running in #${ch.name}.` });
  });

  add("POST", "/api/c/:gid/giveaways/:gw/:op", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    moduleOn("giveaways");
    const gw = bot.stores.giveaways.get(int(params.gw, "Giveaway"));
    if (!gw || gw.guild_id !== String(g.id)) fail(404, "No such giveaway.");
    let msg;
    if (params.op === "end") {
      if (gw.ended) fail(409, "It has already ended.");
      const winners = bot.stores.giveaways.finish(gw.id);
      const ch = g.channels?.resolve?.(gw.channel_id);
      if (ch) await act(ch.send(winners.length ? `🎉 Congratulations ${winners.map((w) => (g.members?.resolve?.(w) ? `<@${w}>` : String(w).slice(0, 12))).join(" ")}! You won **${gw.prize}**.` : `😢 Nobody entered the **${gw.prize}** giveaway.`), "announce the winners");
      msg = "Ended. Winners were announced in the channel.";
    } else if (params.op === "cancel") {
      if (!bot.stores.giveaways.cancel(gw.id)) fail(409, "It has already ended.");
      msg = "Cancelled.";
    } else if (params.op === "reroll") {
      if (!gw.ended) fail(409, "It hasn't ended yet.");
      const pool = bot.stores.giveaways.entries(gw.id);
      if (!pool.length) fail(409, "Nobody entered.");
      const winner = pool[Math.floor(Math.random() * pool.length)];
      const ch = g.channels?.resolve?.(gw.channel_id);
      if (ch) await act(ch.send(`🎉 New winner of **${gw.prize}**: ${g.members?.resolve?.(winner) ? `<@${winner}>` : String(winner).slice(0, 12)}`), "announce");
      msg = `New winner: ${who(g, winner).name}.`;
    } else fail(400, "Unknown action.");
    await audit(npub, `${params.op} giveaway`, `#${gw.id}`, g);
    json(res, 200, { ok: true, message: msg });
  });

  // -- games ----------------------------------------------------------------------------------------
  add("GET", "/api/c/:gid/games", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const out = Object.entries(GAMES).map(([name, game]) => ({
      id: name, title: game.title,
      top: bot.stores.games.leaderboard(String(g.id), name, 10).map((r) => ({ ...who(g, r.user_id), played: r.played, won: r.won, drawn: r.drawn, score: r.score })),
    }));
    json(res, 200, { games: out, enabled: bot.loaded.has("games") });
  });

  add("POST", "/api/c/:gid/games", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    moduleOn("games");
    const game = String(d.game ?? "");
    if (!GAMES[game]) fail(400, "Unknown game.");
    const ch = pickChannel(g, d.channel);
    await act(bot.referee?.post?.(ch, game), "post the game");
    await act(ch.send(`🎮 **${GAMES[game].title}** is ready. Tap the app above to play.`), "post");
    await audit(npub, "posted game", `${game} in #${ch.name}`, g);
    json(res, 200, { ok: true, message: `${GAMES[game].title} posted in #${ch.name}.` });
  });

  // -- onboarding -----------------------------------------------------------------------------------
  add("GET", "/api/c/:gid/onboarding", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    json(res, 200, {
      enabled: bot.loaded.has("onboarding"), steps: cfg.get("onboarding.steps", []), counts: bot.stores.onboarding.counts(String(g.id)),
      role_menu: cfg.get("onboarding.role_menu", {}), channel: cfg.get("onboarding.channel", ""), title: cfg.get("onboarding.title", ""),
      required: !!cfg.get("onboarding.required", false),
    });
  });

  add("POST", "/api/c/:gid/onboarding/repost", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    moduleOn("onboarding");
    const pairs = Object.entries(cfg.get("onboarding.role_menu", {}) ?? {}).map(([emoji, role]) => [emoji, String(role)]);
    const ch = bot.findChannel(g, cfg.get("onboarding.channel", "")) ?? g.systemChannel;
    if (!ch || !pairs.length) fail(400, "Set onboarding.role_menu and a channel first.");
    await act(buildMenu(bot, g, ch, cfg.get("onboarding.title", "Pick your interests"), pairs), "post the role menu");
    await audit(npub, "reposted onboarding menu", "", g);
    json(res, 200, { ok: true, message: "The onboarding role menu is up to date." });
  });

  // -- security cam ---------------------------------------------------------------------------------
  const cameraOf = (g) => {
    const ref = bot.stores.settings.get(String(g.id), "securitycam:channel", "") || cfg.get("securitycam.channel", "");
    return ref ? bot.findChannel(g, ref) : null;
  };
  add("GET", "/api/c/:gid/securitycam", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const gid = String(g.id);
    if (!bot.loaded.has("securitycam")) return json(res, 200, { enabled: false });
    const cam = cameraOf(g);
    const state = bot.loaded.get("securitycam").state;
    const st = state.stats?.get(gid) ?? {};
    json(res, 200, {
      enabled: true, channel: cam ? String(cam.id) : "", channel_name: cam?.name ?? "",
      ignore: (bot.stores.settings.get(gid, "securitycam:ignore", []) ?? []).map(String),
      config_ignore: (cfg.get("securitycam.ignore_channels", []) ?? []).map(String),
      include_bots: !!cfg.get("securitycam.include_bots", false), feed: !!cfg.get("securitycam.dashboard_feed", true),
      echoed: st.echoed ?? 0, last: st.last ? new Date(st.last).toISOString() : null,
    });
  });

  add("GET", "/api/c/:gid/securitycam/feed", async (req, res, { params, url }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    moduleOn("securitycam");
    if (!cfg.get("securitycam.dashboard_feed", true)) return json(res, 200, { enabled: false, entries: [], last: 0 });
    const state = bot.loaded.get("securitycam").state;
    const after = Math.max(Number(url.searchParams.get("after") ?? 0) || 0, 0);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 100) || 100, 1), 300);
    const entries = (state.feed?.get(String(g.id)) ?? []).filter((e) => e.seq > after).slice(-limit);
    json(res, 200, { enabled: true, entries, last: state.seq?.get(String(g.id)) ?? 0 });
  });

  add("PUT", "/api/c/:gid/securitycam", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    moduleOn("securitycam");
    const d = await readJson(req);
    const gid = String(g.id);
    if ("channel" in d) {
      if (d.channel) {
        const ch = pickChannel(g, d.channel);
        bot.stores.settings.set(gid, "securitycam:channel", String(ch.id));
        await audit(npub, "security cam on", `#${ch.name}`, g);
      } else {
        bot.stores.settings.set(gid, "securitycam:channel", "");
        await audit(npub, "security cam off", "", g);
      }
    }
    if ("ignore" in d) {
      const known = new Set(textChannelsOf(g).map((c) => String(c.id)));
      const ids = (Array.isArray(d.ignore) ? d.ignore : []).map(String).filter((i) => known.has(i));
      bot.stores.settings.set(gid, "securitycam:ignore", ids);
      await audit(npub, "security cam skips", `${ids.length} channels`, g);
    }
    json(res, 200, { ok: true, message: "Security cam saved." });
  });

  add("POST", "/api/c/:gid/securitycam/test", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    moduleOn("securitycam");
    const cam = cameraOf(g);
    if (!cam) fail(400, "Pick a camera channel first.");
    await act(cam.send({ embeds: [embed("📹 Security cam test", "If you can read this, echoes will land here.", { timestamp: true })] }), "send");
    json(res, 200, { ok: true, message: `Test sent to #${cam.name}.` });
  });

  // -- command limits -------------------------------------------------------------------------------
  add("GET", "/api/c/:gid/command-limits", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    moduleOn("limits");
    const rules = limitsGet(g);
    const names = Object.fromEntries(rolesOf(g).map((r) => [String(r.id), r.name]));
    json(res, 200, {
      limits: Object.entries(rules).sort(([a], [b]) => a.localeCompare(b)).map(([target, ids]) => ({ target, roles: ids.map((i) => ({ id: String(i), name: names[String(i)] ?? "(deleted role)" })) })),
      targets: [...new Set(bot.walkCommands().map(([n]) => n))].sort(),
      roles: rolesOf(g).filter((r) => !isDefaultRole(r)).map((r) => ({ id: String(r.id), name: r.name })),
    });
  });

  add("PUT", "/api/c/:gid/command-limits", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    moduleOn("limits");
    const d = await readJson(req);
    const name = limitsKnown(d.target);
    if (!name) fail(400, "That isn't a command or module I know.");
    const known = new Set(rolesOf(g).map((r) => String(r.id)));
    const ids = (Array.isArray(d.roles) ? d.roles : []).map(String).filter((i) => known.has(i));
    if (d.roles && Array.isArray(d.roles) && d.roles.length && !ids.length) fail(400, "None of those roles exist.");
    limitsSave(g, name, ids);
    await audit(npub, ids.length ? "limited a command" : "opened a command", `${name}: ${roleNames(g, ids)}`, g);
    json(res, 200, { ok: true, message: ids.length ? `${name} is limited to ${roleNames(g, ids)}.` : `${name} is open to everyone.` });
  });

  // -- announcements --------------------------------------------------------------------------------
  add("POST", "/api/c/:gid/announce", async (req, res, { params }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const d = await readJson(req);
    const ch = pickChannel(g, d.channel);
    const title = String(d.title ?? "").trim().slice(0, 200);
    const body = String(d.text ?? "").trim().slice(0, 4000);
    if (!body && !title) fail(400, "Write something to send.");
    if (d.embed !== false) {
      await act(ch.send({ embeds: [embed(title || undefined, body || undefined, { footer: String(d.footer ?? "").slice(0, 200) || null, timestamp: !!d.timestamp })] }), "send");
    } else {
      await act(ch.send([title ? `**${title}**` : "", body].filter(Boolean).join("\n")), "send");
    }
    await audit(npub, "sent announcement", `#${ch.name}: ${title || body.slice(0, 60)}`, g);
    json(res, 200, { ok: true, message: `Sent to #${ch.name}.` });
  });

  // -- access by role -------------------------------------------------------------------------------
  const configurable = (gid, npub) => {
    const g = community(gid, npub);
    if (!A.canConfigure(g, npub)) fail(403, "Only the community's owner and bot owners can change who has access.");
    return g;
  };

  add("GET", "/api/c/:gid/access", async (req, res, { params }) => {
    const npub = await current(req);
    const g = configurable(params.gid, npub);
    if (!A.loaded) await A.load();
    const rules = A.rules[String(g.id)] ?? cleanRules({});
    const roles = rolesOf(g).filter((r) => !isDefaultRole(r)).map((r) => ({ id: String(r.id), name: r.name, color: roleHex(r) }));
    const names = Object.fromEntries(roles.map((r) => [r.id, r.name]));
    json(res, 200, {
      areas: access.AREAS.map(([id, label, help]) => ({ id, label, help })), presets: access.PRESETS, levels: access.LEVELS,
      admins: rules.admins,
      rules: rules.roles.map((r) => ({ ...r, name: names[r.role_id] ?? r.name, missing: !(r.role_id in names) })),
      roles, owner: who(g, g.ownerId),
    });
  });

  add("PUT", "/api/c/:gid/access", async (req, res, { params }) => {
    const npub = await current(req);
    const g = configurable(params.gid, npub);
    const d = await readJson(req);
    const known = Object.fromEntries(rolesOf(g).map((r) => [String(r.id), r.name]));
    const roles = [];
    const seen = new Set();
    for (const r of Array.isArray(d.rules) ? d.rules : []) {
      const rid = String(r?.role_id ?? "");
      if (!(rid in known)) fail(400, "One of those roles isn't in this community any more. Reload the page.");
      if (seen.has(rid)) fail(400, `${known[rid]} is listed twice.`);
      seen.add(rid);
      roles.push({ role_id: rid, name: known[rid], areas: access.cleanLevels(r.areas) });
    }
    const rules = { admins: access.cleanLevels(d.admins ?? "full"), roles };
    store.setAccessRules(String(g.id), rules, npub);
    A.rules[String(g.id)] = cleanRules(rules);
    await audit(npub, "changed dashboard access", `admins: ${Object.keys(rules.admins).length} areas; ${roles.map((r) => `${r.name}: ${Object.keys(r.areas).length} areas`).join(", ")}`.slice(0, 400), g);
    json(res, 200, { ok: true, message: "Saved. It applies straight away, even to people already signed in." });
  });

  add("GET", "/api/c/:gid/audit", async (req, res, { params, url }) => {
    const npub = await current(req);
    const g = community(params.gid, npub);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50) || 50, 1), 200);
    const offset = Math.max(Number(url.searchParams.get("offset") ?? 0) || 0, 0);
    json(res, 200, {
      entries: store.auditLog(String(g.id), limit, offset).map((r) => ({ at: r.at, who: who(g, r.npub), action: r.action, detail: r.detail })),
      total: store.auditCount(String(g.id)),
    });
  });

  // -- webhooks -------------------------------------------------------------------------------------
  const hookState = () => bot.loaded.get("webhooks")?.state ?? { resolved: new Map() };
  const hooksList = () => (cfg.get("webhooks.hooks", []) ?? []).map((h) => ({ ...h }));
  add("GET", "/api/webhooks", async (req, res) => {
    await owner(req);
    const state = hookState();
    json(res, 200, {
      enabled: bot.loaded.has("webhooks"),
      hooks: hooksList().map((h) => ({ ...h, channel_found: state.resolved?.has?.(h.name) ?? false })),
      events: ["mod", "joins", "leaves", "levels", "tickets", "giveaways", "games", "onboarding", "events"],
      server: Object.fromEntries(["enabled", "base_url"].map((k) => [k, cfg.get(`webhooks.server.${k}`)])),
      overridden: "webhooks.hooks" in cfg.overrides,
    });
  });

  add("PUT", "/api/webhooks", async (req, res) => {
    const npub = await owner(req);
    const d = await readJson(req);
    if (!Array.isArray(d.hooks)) fail(400, "Send a list of hooks.");
    const clean = d.hooks.map((h) => {
      if (!h || typeof h !== "object") fail(400, "Each hook needs a name and a channel.");
      const item = {
        name: String(h.name ?? "").trim(), channel: String(h.channel ?? "").trim(),
        events: (Array.isArray(h.events) ? h.events : []).filter((e) => typeof e === "string").map(String),
        notify: (Array.isArray(h.notify) ? h.notify : ["owners"]).map(String).filter((n) => n.trim()).length ? (Array.isArray(h.notify) ? h.notify : ["owners"]).map(String).filter((n) => n.trim()) : ["owners"],
      };
      if (String(h.community ?? "").trim()) item.community = String(h.community).trim();
      return item;
    });
    saveOverrides({ "webhooks.hooks": clean }, npub);
    const report = bot.loaded.has("webhooks") ? await bot.loaded.get("webhooks").def.commands ? await syncWebhooks() : [] : [];
    await audit(npub, "saved webhooks", `${clean.length} hook(s)`);
    json(res, 200, { ok: true, message: "Saved.", report });
  });

  async function syncWebhooks() {
    const { sync } = await import("../../modules/webhooks.js");
    return sync(bot, bot.loaded.get("webhooks").state);
  }

  add("POST", "/api/webhooks/sync", async (req, res) => {
    const npub = await owner(req);
    cfg.reload();
    const report = bot.loaded.has("webhooks") ? await syncWebhooks() : [];
    await audit(npub, "synced webhooks");
    json(res, 200, { ok: true, report });
  });

  add("POST", "/api/webhooks/:name/rotate", async (req, res, { params }) => {
    const npub = await owner(req);
    const state = hookState();
    if (!hooksList().some((h) => h.name === params.name) || !state.resolved?.has?.(params.name)) fail(404, "No such hook, or its channel was not found.");
    const [, ch] = state.resolved.get(params.name);
    let url;
    try {
      for (const w of bot.client.webhookStore.list({ channelId: String(ch.id) })) if (w.name === params.name) bot.client.webhookStore.delete(w.id);
      const wh = await ch.createWebhook({ name: params.name });
      url = wh.url;
    } catch (e) {
      fail(502, `Couldn't make a new URL: ${e?.message ?? e}`);
    }
    await audit(npub, "rotated webhook", params.name);
    json(res, 200, { ok: true, url, message: "New URL made. The old one stopped working. It is shown only now." });
  });

  add("POST", "/api/webhooks/:name/test", async (req, res, { params }) => {
    await owner(req);
    const target = hookState().resolved?.get?.(params.name);
    if (!target) fail(404, "No such hook.");
    await act(target[1].send({ embeds: [embed("Vectiq webhook test", `Hook **${params.name}** is wired up.`)] }), "send");
    json(res, 200, { ok: true, message: `Test posted in #${target[1].name}.` });
  });

  // -- settings -------------------------------------------------------------------------------------
  add("GET", "/api/settings", async (req, res) => {
    const npub = await current(req);
    json(res, 200, {
      editable: A.isOwner(npub),
      groups: schema.GROUPS.map((grp) => ({ id: grp.id, title: grp.title, fields: grp.fields.map((f) => ({ ...f, value: cfg.get(f.path), file_value: cfg.fromFile(f.path), overridden: f.path in cfg.overrides })) })),
      config_path: cfg.path || "config.yaml",
      wizard: schema.WIZARD, wizard_when: schema.WIZARD_WHEN, option_help: schema.OPTION_HELP,
      wizard_ask: schema.WIZARD_ASK, wizard_text: { hello: schema.WIZARD_HELLO, ready: schema.WIZARD_READY, done: schema.WIZARD_DONE },
    });
  });

  const moduleNote = (before) => {
    const on = [], off = [];
    for (const m of bot.registry) {
      if (m.always) continue;
      if (cfg.enabled(m.name) && !before[m.name]) on.push(m.label);
      if (!cfg.enabled(m.name) && before[m.name]) off.push(m.label);
    }
    return (on.length ? ` Switching on: ${on.join(", ")}.` : "") + (off.length ? ` Switching off: ${off.join(", ")}.` : "");
  };

  add("PUT", "/api/settings", async (req, res) => {
    const npub = await owner(req);
    const d = await readJson(req);
    const changes = d.changes;
    if (!changes || typeof changes !== "object" || !Object.keys(changes).length) fail(400, "Nothing to save.");
    let coerced;
    try {
      coerced = Object.fromEntries(Object.entries(changes).map(([path, value]) => [path, schema.coerce(path, value)]));
    } catch (e) {
      if (e?.constructor?.name === "FieldError") fail(400, e.message);
      throw e;
    }
    if ("owners" in coerced && cfg.owners.length && !coerced.owners.map((o) => String(o).toLowerCase()).includes(String(npub).toLowerCase())) fail(400, "You can't remove yourself from the owners here; edit config.yaml for that.");
    for (const [path, value] of Object.entries(coerced)) {
      if (path.startsWith("modules.") && value === true) {
        for (const rival of bot.sameSlot(path.split(".", 2)[1])) if (!("modules." + rival.name in coerced)) coerced[`modules.${rival.name}`] = false;
      }
    }
    const before = Object.fromEntries(Object.keys(coerced).map((p) => [p, cfg.get(p)]));
    if (d.checkpoint && bot.restorePoints) await bot.restorePoints.create(String(d.checkpoint).slice(0, 120), "automatic");
    const wasOn = Object.fromEntries(bot.registry.map((m) => [m.name, cfg.enabled(m.name)]));
    saveOverrides(coerced, npub);
    const restart = [...new Set(Object.keys(coerced).filter((p) => schema.FIELDS[p]?.restart && before[p] !== coerced[p]).map((p) => schema.FIELDS[p].label))].sort();
    await audit(npub, "changed settings", Object.keys(coerced).sort().join(", ").slice(0, 480));
    json(res, 200, { ok: true, restart, message: "Saved." + moduleNote(wasOn) + (restart.length ? ` Restart the bot to apply: ${restart.join(", ")}.` : "") });
  });

  add("DELETE", "/api/settings/:path", async (req, res, { params }) => {
    const npub = await owner(req);
    const path = params.path;
    if (!(path in cfg.overrides)) fail(404, "That setting already comes from config.yaml.");
    saveOverrides({ [path]: null }, npub);
    await audit(npub, "reset setting", path);
    json(res, 200, { ok: true, message: "Back to the config.yaml value." });
  });

  add("GET", "/api/settings/export", async (req, res) => {
    await owner(req);
    await audit("", "exported settings", "");
    text(res, 200, YAML.stringify(cfg.data), { "Content-Disposition": "attachment; filename=vectiq-config.yaml" });
  });

  add("POST", "/api/settings/import", async (req, res) => {
    const npub = await owner(req);
    const d = await readJson(req);
    let imported;
    try {
      imported = YAML.parse(String(d.yaml ?? ""));
    } catch (e) {
      fail(400, `That isn't valid YAML: ${e.message}`);
    }
    if (!imported || typeof imported !== "object" || Array.isArray(imported)) fail(400, "The file must be a mapping of settings.");
    const flatten = (obj, prefix = "") => Object.entries(obj).flatMap(([k, v]) => (v && typeof v === "object" && !Array.isArray(v) ? flatten(v, prefix ? `${prefix}.${k}` : k) : [[prefix ? `${prefix}.${k}` : k, v]]));
    const flat = Object.fromEntries(flatten(imported));
    const changes = {};
    const errors = [];
    for (const [path, value] of Object.entries(flat)) {
      if (!(path in schema.FIELDS)) continue;
      try {
        changes[path] = schema.coerce(path, value);
      } catch (e) {
        errors.push(`${schema.FIELDS[path].label}: ${e.message}`);
      }
    }
    const preview = { changes: Object.entries(changes).map(([path, value]) => ({ path, label: schema.FIELDS[path].label, from: cfg.get(path), to: value, restart: !!schema.FIELDS[path].restart })), unchanged: 0, skipped: [], errors };
    if (!d.apply) return json(res, 200, preview);
    if (errors.length) fail(400, `Fix these first: ${errors.join("; ")}`);
    if (!Object.keys(changes).length) return json(res, 200, { ...preview, ok: true, message: "Nothing to change." });
    if ("owners" in changes && cfg.owners.length && !changes.owners.map((o) => String(o).toLowerCase()).includes(String(npub).toLowerCase())) fail(400, "That file would remove you from the owners. Edit config.yaml for that.");
    if (bot.restorePoints) await bot.restorePoints.create("Before importing settings", "automatic");
    const wasOn = Object.fromEntries(bot.registry.map((m) => [m.name, cfg.enabled(m.name)]));
    saveOverrides(changes, npub);
    await audit(npub, "imported settings", Object.keys(changes).sort().join(", ").slice(0, 480));
    const restart = [...new Set(Object.keys(changes).filter((k) => schema.FIELDS[k]?.restart).map((k) => schema.FIELDS[k].label))].sort();
    json(res, 200, { ...preview, ok: true, message: `Imported ${Object.keys(changes).length} setting(s).` + moduleNote(wasOn) + (restart.length ? ` Restart the bot to apply: ${restart.join(", ")}.` : "") });
  });

  // -- restore points -------------------------------------------------------------------------------
  const points = () => {
    const rp = (bot.restorePoints ??= new RestorePoints(bot));
    if (!rp) fail(503, "Restore points aren't running.");
    return rp;
  };
  add("GET", "/api/restore-points", async (req, res) => {
    await owner(req);
    const rp = points();
    json(res, 200, { points: rp.list(), dir: rp.dir, every_hours: cfg.get("backup.every_hours"), keep_automatic: cfg.get("backup.keep_automatic"), keep_manual: cfg.get("backup.keep_manual") });
  });

  add("POST", "/api/restore-points", async (req, res) => {
    const npub = await owner(req);
    const d = await readJson(req);
    const label = String(d.label ?? "").trim().slice(0, 200) || "Made on the dashboard";
    const p = points().create(label, "manual");
    await audit(npub, "made a restore point", label);
    json(res, 200, { ok: true, message: `Made a restore point: ${label}.`, point: p });
  });

  add("POST", "/api/restore-points/:pid/rollback", async (req, res, { params }) => {
    const npub = await owner(req);
    const rp = points();
    const p = rp.get(params.pid);
    if (!p || p.id !== params.pid) fail(404, "That restore point is gone.");
    let r;
    try {
      r = rp.rollback(p);
    } catch (e) {
      fail(400, `Can't roll back: ${e?.message ?? e}`);
    }
    await audit(npub, "rolled back", `${p.when} ${p.label}`);
    setTimeout(() => void bot.applySettings?.().catch(() => {}), 200).unref?.();
    json(res, 200, { ok: true, result: r, message: `Rolled back to ${p.when}.` + (r.restart ? " Features that were switched on or off there are being switched back." : "") });
  });

  add("DELETE", "/api/restore-points/:pid", async (req, res, { params }) => {
    const npub = await owner(req);
    const rp = points();
    const p = rp.get(params.pid);
    if (!p || p.id !== params.pid) fail(404, "That restore point is gone.");
    const { rmSync } = await import("node:fs");
    rmSync(join(rp.dir, `${p.id}.zip`), { force: true });
    await audit(npub, "deleted a restore point", `${p.when} ${p.label}`);
    json(res, 200, { ok: true, message: "Deleted." });
  });

  add("GET", "/api/restore-points/:pid/download", async (req, res, { params }) => {
    await owner(req);
    const rp = points();
    const p = rp.get(params.pid);
    if (!p || p.id !== params.pid) fail(404, "That restore point is gone.");
    await audit("", "downloaded a restore point", p.id);
    file(res, join(rp.dir, `${p.id}.zip`), { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${p.id}.zip"` });
  });

  // -- updates --------------------------------------------------------------------------------------
  add("GET", "/api/update", async (req, res, { url }) => {
    await owner(req);
    const info = await (bot.updateCheck ?? updates.check)(cfg.get("updates.repo"));
    json(res, 200, { ...(typeof info?.asDict === "function" ? info.asDict() : info), enabled: !!cfg.get("updates.check", true), restart: !!cfg.get("updates.restart", true), notify: !!cfg.get("updates.notify", true), auto_install: !!cfg.get("updates.auto_install", false) });
  });

  add("POST", "/api/update/run", async (req, res) => {
    const npub = await owner(req);
    const [good, message] = await (bot.updateApply ?? updates.apply)();
    await audit(npub, good ? "updated Vectiq" : "update failed", String(message).slice(0, 200));
    if (!good) fail(400, message);
    json(res, 200, { ok: true, message });
  });

  // -- marketplace library --------------------------------------------------------------------------
  const library = () => bot.library;
  const market = () => new Marketplace(cfg.get("marketplace.repo", "lucky-edgelord/vectiq-marketplace"), cfg.get("marketplace.branch", "main"), { get: bot.marketGet });
  const checkModule = (text) => {
    let module;
    try {
      module = JSON.parse(text);
    } catch (e) {
      return { ok: false, errors: [`That isn't valid JSON: ${e.message}`], warnings: [] };
    }
    try {
      buildJson(bot, module);
    } catch (e) {
      return { ok: false, errors: [e.message], warnings: [] };
    }
    return { ok: true, errors: [], warnings: [], module: { id: module.id, name: module.name ?? module.id, release: module.release ?? "", summary: module.summary ?? "" } };
  };
  add("GET", "/api/library", async (req, res) => {
    await owner(req);
    json(res, 200, {
      installed: library().all().map((m) => ({ id: m.id, name: m.name ?? m.id, release: m.release ?? "", source: library().source(m.id)?.source ?? "file" })),
      exportable: [], allow_code: false, runtime: "javascript",
      repo: cfg.get("marketplace.repo"), branch: cfg.get("marketplace.branch"),
      template: JSON.stringify({ id: "my_module", format: "vectiq-module", name: "My module" }, null, 2),
      prompt: "Write a JSON module: commands, autoresponders and timers in one file.",
    });
  });

  add("GET", "/api/library/browse", async (req, res) => {
    await owner(req);
    try {
      const cat = await market().catalog();
      json(res, 200, { repo: cat.repo, modules: cat.modules.map((m) => ({ ...m, built_in: !!bot.module(m.id) })) });
    } catch (e) {
      if (e instanceof MarketError) fail(400, e.message);
      throw e;
    }
  });

  add("POST", "/api/library/check", async (req, res) => {
    await owner(req);
    const d = await readJson(req);
    json(res, 200, checkModule(String(d.text ?? "")));
  });

  add("POST", "/api/library/preview", async (req, res) => {
    await owner(req);
    const d = await readJson(req);
    try {
      const [module, bytes] = await market().download(String(d.id ?? ""));
      const checked = checkModule(new TextDecoder().decode(bytes));
      json(res, 200, { ...checked, module: { id: module.id, name: module.name ?? module.id, release: module.release ?? "", why_not: notHere(module) } });
    } catch (e) {
      if (e instanceof MarketError) fail(400, e.message);
      throw e;
    }
  });

  add("POST", "/api/library/install", async (req, res) => {
    const npub = await owner(req);
    const d = await readJson(req);
    let module, bytes, entry, how;
    try {
      if (d.id) {
        [module, bytes, entry] = await market().download(String(d.id));
        how = `from ${cfg.get("marketplace.repo")}`;
      } else if (d.text) {
        module = JSON.parse(String(d.text));
        bytes = new TextEncoder().encode(JSON.stringify(module));
        entry = { sha256: digest(bytes) };
        how = `from a file ${String(d.filename ?? "pasted").slice(0, 120)}`;
      } else fail(400, "Choose a module first.");
    } catch (e) {
      if (e instanceof MarketError) fail(400, e.message);
      throw e;
    }
    if (module.id && bot.module(module.id) && !bot.module(module.id).json) {
      const on = d.on !== false;
      await bot.setModule(module.id, on, npub);
      await audit(npub, "installed a module", `${module.id} built in`);
      return json(res, 200, { ok: true, id: module.id, release: module.release ?? "", message: `${bot.module(module.id).label} is ${on ? "on" : "off"}.` });
    }
    library().save(module, bytes, { source: cfg.get("marketplace.repo"), sha256: entry.sha256 });
    bot.registerJson(module);
    await bot.setModule(module.id, d.on !== false, npub);
    await audit(npub, "installed a module", `${module.id} ${module.release ?? ""} ${how}`);
    json(res, 200, { ok: true, id: module.id, release: module.release ?? "", message: `Installed ${module.name ?? module.id}.` });
  });

  add("DELETE", "/api/library/:mid", async (req, res, { params }) => {
    const npub = await owner(req);
    const m = bot.module(params.mid);
    if (!m?.json) fail(400, `${params.mid} wasn't added from the marketplace or a JSON file.`);
    if (bot.isOn(m.name)) await bot.setModule(m.name, false, npub);
    bot.stores.overrides.clear(`modules.${m.name}`);
    library().remove(m.name);
    bot.registry.splice(bot.registry.indexOf(m), 1);
    await audit(npub, "removed a module", params.mid);
    json(res, 200, { ok: true, message: `🗑️ Removed ${m.label}.` });
  });

  add("GET", "/api/library/export/:name", async (req, res, { params }) => {
    await owner(req);
    const m = bot.module(params.name);
    if (!m?.json) fail(404, "That module can't be exported.");
    res.setHeader("Content-Disposition", `attachment; filename="${m.json.id}.module.json"`);
    json(res, 200, m.json);
  });

  // -- static files and the CAPTCHA page ------------------------------------------------------------
  const serveStatic = (res, pathname, prefix, root) => {
    const rel = pathname.slice(prefix.length);
    const path = resolve(root, "." + (rel.startsWith("/") ? rel : `/${rel}`));
    if (!path.startsWith(resolve(root) + sep) && path !== resolve(root)) return false;
    if (!existsSync(path) || !statSync(path).isFile()) return false;
    const cache = prefix === "/static/" ? "public, max-age=300" : "public, max-age=86400";
    file(res, path, { "Cache-Control": cache });
    return true;
  };

  // -- dispatch -------------------------------------------------------------------------------------
  const match = (method, pathname) => {
    const parts = pathname.split("/").filter(Boolean);
    for (const r of routes) {
      if (r.method !== method && !(r.method === "GET" && method === "HEAD")) continue;
      if (r.segs.length !== parts.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < r.segs.length; i++) {
        const seg = r.segs[i];
        if (seg.startsWith(":")) params[seg.slice(1)] = decodeURIComponent(parts[i]);
        else if (seg !== parts[i]) {
          ok = false;
          break;
        }
      }
      if (ok) return { route: r, params };
    }
    return null;
  };

  async function handler(req, res) {
    const url = new URL(req.url ?? "/", "http://dashboard");
    const pathname = url.pathname;
    try {
      if (pathname.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(req.method ?? "GET") && String(req.headers["x-requested-with"] ?? "") !== "vectiq") {
        return json(res, 403, { detail: "Missing X-Requested-With header." });
      }
      if (pathname.startsWith("/verify") || pathname.startsWith("/verify-assets/")) {
        if (await handleVerify(bot, req, res)) return;
        return json(res, 404, { detail: "Not found." });
      }
      if (pathname.startsWith("/static/")) {
        if (serveStatic(res, pathname, "/static/", STATIC)) return;
        return json(res, 404, { detail: "Not found." });
      }
      if (pathname.startsWith("/fonts/")) {
        if (serveStatic(res, pathname, "/fonts/", FONTS)) return;
        return json(res, 404, { detail: "Not found." });
      }
      if (pathname.startsWith("/api/c/")) {
        if (!A.loaded) await A.load();
        const parts = pathname.split("/").filter(Boolean);
        const gid = parts[2];
        const rest = parts.slice(3);
        const token = cookiesOf(req)[COOKIE] ?? "";
        if (gid && token) {
          const session = store.session(token);
          const g = session ? bot.client.guilds.cache.get(gid) : null;
          if (g && bot.serves(g)) {
            const lv = A.levels(g, session.npub);
            if (Object.keys(lv).length) {
              const write = !["GET", "HEAD", "OPTIONS"].includes(req.method ?? "GET");
              let area = null;
              if (!rest.length) area = null;
              else if (rest[0] === "channels" && !write) area = "";
              else if (rest[0] === "members" && rest.length >= 3 && write) area = access.MEMBER_ACTIONS[rest[2]] ?? null;
              else area = access.ROUTE_AREAS[rest[0]] ?? null;
              if (!A.allows(g, session.npub, area, write)) {
                const label = AREA_LABEL[area ?? ""] ?? "";
                const msg = area === null ? "Only people with full access to this community's dashboard can do that."
                  : write && lv[area] === "view" ? `You can look at ${label} but not change it.`
                  : `You don't have access to ${label} in this community.`;
                return json(res, 403, { detail: msg });
              }
            }
          }
        }
      }
      const found = match(req.method ?? "GET", pathname);
      if (!found) {
        if (!pathname.startsWith("/api/") && req.method === "GET") {
          const index = join(STATIC, "index.html");
          if (existsSync(index)) return file(res, index, { "Cache-Control": "no-cache" });
        }
        return json(res, 404, { detail: "Not found." });
      }
      await found.route.fn(req, res, { ...found, url });
    } catch (e) {
      if (e instanceof HttpError) return json(res, e.status, { detail: e.message });
      log("dashboard route failed:", e?.stack ?? e);
      return json(res, 500, { detail: "Something went wrong. It has been logged." });
    }
  }
  return { handler, A };
}

/** May this npub sign in at all: a bot owner, or someone who manages a served community. */
export function maySignIn(bot, npub) {
  const owners = bot.config.owners.map((o) => String(o).toLowerCase());
  const id = String(npub).toLowerCase();
  if (owners.length) return owners.includes(id);
  return [...bot.client.guilds.cache.values()].some((g) => String(g.ownerId).toLowerCase() === id);
}

/** Start the dashboard on dashboard.host/port. Returns the http.Server. */
export function serveDashboard(bot, { host, port } = {}) {
  const d = bot.config.section("dashboard");
  const { handler } = createDashboard(bot);
  const server = createServer((req, res) => void handler(req, res));
  server.listen(Number(port ?? d.port ?? 8090), String(host ?? d.host ?? "127.0.0.1"));
  log(`on ${host ?? d.host}:${port ?? d.port}, open ${d.base_url}`);
  return server;
}
