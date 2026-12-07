// mcp_server.py + manage.py: Vectiq as an MCP server, so Claude or any MCP client can run a community.
// The tools are the same as the dashboard's manager: plain values in, plain JSON out, and every change is
// written to the dashboard audit log as "mcp". mcp.read_only leaves only the tools that read.
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { ChannelType, PermissionsBitField } from "vector-sdk-js";
import { build as buildJson } from "../jsonmods/runtime.js";
import { Marketplace, MarketError, digest, notHere } from "../jsonmods/market.js";

const VERSION = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const log = (...a) => console.log("[mcp]", ...a);
const ID_RE = /^[a-z][a-z0-9_]{1,31}$/;

/** Every permission, in the order people think about them, with Vector's bit under discord.js's name. */
export const PERMISSIONS = [
  { name: "view_channel", label: "See channels", group: "General", flag: "ViewChannel" },
  { name: "send_messages", label: "Send messages", group: "Text", flag: "SendMessages" },
  { name: "send_messages_in_threads", label: "Send in threads", group: "Text", flag: "SendMessagesInThreads" },
  { name: "attach_files", label: "Attach files", group: "Text", flag: "AttachFiles" },
  { name: "add_reactions", label: "Add reactions", group: "Text", flag: "AddReactions" },
  { name: "read_message_history", label: "Read history", group: "Text", flag: "ReadMessageHistory" },
  { name: "mention_everyone", label: "Mention @everyone", group: "Text", flag: "MentionEveryone" },
  { name: "pin_messages", label: "Pin messages", group: "Text", flag: "PinMessages" },
  { name: "connect", label: "Join voice", group: "Voice", flag: "Connect" },
  { name: "speak", label: "Speak", group: "Voice", flag: "Speak" },
  { name: "stream", label: "Video and screen share", group: "Voice", flag: "Stream" },
  { name: "priority_speaker", label: "Priority speaker", group: "Voice", flag: "PrioritySpeaker" },
  { name: "mute_members", label: "Mute members", group: "Voice", flag: "MuteMembers" },
  { name: "deafen_members", label: "Deafen members", group: "Voice", flag: "DeafenMembers" },
  { name: "move_members", label: "Move members", group: "Voice", flag: "MoveMembers" },
  { name: "create_instant_invite", label: "Create invites", group: "Members", flag: "CreateInstantInvite" },
  { name: "change_nickname", label: "Change own nickname", group: "Members", flag: "ChangeNickname" },
  { name: "manage_nicknames", label: "Manage nicknames", group: "Moderation", flag: "ManageNicknames" },
  { name: "manage_messages", label: "Manage messages", group: "Moderation", flag: "ManageMessages" },
  { name: "moderate_members", label: "Time out members", group: "Moderation", flag: "ModerateMembers" },
  { name: "kick_members", label: "Kick", group: "Moderation", flag: "KickMembers" },
  { name: "ban_members", label: "Ban", group: "Moderation", flag: "BanMembers" },
  { name: "view_audit_log", label: "View audit log", group: "Admin", flag: "ViewAuditLog" },
  { name: "manage_channels", label: "Manage channels", group: "Admin", flag: "ManageChannels" },
  { name: "manage_roles", label: "Manage roles and permissions", group: "Admin", flag: "ManageRoles" },
  { name: "manage_guild", label: "Manage the community", group: "Admin", flag: "ManageGuild" },
];
const PERM_BY_NAME = new Map(PERMISSIONS.map((p) => [p.name, p]));
export const PERM_NAMES = PERMISSIONS.map((p) => p.name);

export const INSTRUCTIONS = `Vectiq manages Vector communities (an encrypted, Nostr-based messenger) as a bot.
Start with list_communities. Every community tool takes \`community\` (its name or id; it can be left empty when the
bot serves just one). Channels, categories, roles and members can be named instead of using ids.
Permissions use these names: ${PERM_NAMES.join(", ")}.
Changes take effect in the real community straight away: confirm destructive ones (delete, ban) with the person.
New features can be added as JSON modules: read module_format_guide, write one, check it with check_module_json, then
add_module_json. browse_marketplace and add_module_from_marketplace use the configured marketplace.`;

export class ManageError extends Error {}
export class ToolError extends Error {}

/** Vector's own refusals, in words a community admin can act on. */
export function explain(exc) {
  const text = String(exc?.message ?? exc);
  if (text.includes("legacy roster")) return "this community still uses Vector's legacy roster, which can't do this (per-channel permissions, deleting roles). Upgrading the community in Vector removes the limit";
  if (/permission/i.test(text) && /denied/i.test(text)) return `the bot isn't allowed to do that here; give its role more permissions (${text})`;
  return text;
}

const norm = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const bitsOf = (value) => BigInt(value?.valueOf?.() ?? value ?? 0);
export function permsList(value) {
  const bits = bitsOf(value);
  return PERMISSIONS.filter((p) => (bits & PermissionsBitField.Flags[p.flag]) !== 0n).map((p) => p.name);
}
export function permsValue(names) {
  const bad = [...(names ?? [])].filter((n) => !PERM_BY_NAME.has(n));
  if (bad.length) throw new ManageError(`unknown permission: ${bad.join(", ")} (known: ${PERM_NAMES.join(", ")})`);
  let bits = 0n;
  for (const n of names ?? []) bits |= PermissionsBitField.Flags[PERM_BY_NAME.get(n).flag];
  return new PermissionsBitField(bits);
}
/** #1abc9c -> 0x1abc9c, or null for "". */
export function colour(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isInteger(value)) return value;
  const s = String(value).trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(s)) throw new ManageError("colour must look like #1abc9c");
  return parseInt(s, 16);
}

const KINDS = { text: "chat", chat: "chat", voice: "voice", forum: "forum" };
export const isCategory = (ch) => ch?.type === ChannelType.GuildCategory;
const everyoneRole = (guild) => guild.roles?.everyone ?? guild.roles?.cache?.get(String(guild.id)) ?? null;
const isEveryone = (guild, role) => !!role && (role === everyoneRole(guild) || String(role.id) === String(everyoneRole(guild)?.id));
const chanKind = (ch) => {
  if (ch?.type === ChannelType.GuildVoice) return "voice";
  if (ChannelType.GuildForum !== undefined && ch?.type === ChannelType.GuildForum) return "forum";
  return "text";
};

/** Managing a community: channels, categories, roles, permissions, members, messages (manage.py). */
export class Manager {
  constructor(bot) { this.bot = bot; }

  // -- finding things -------------------------------------------------------------------------------------------
  communities() {
    return [...this.bot.client.guilds.cache.values()].filter((g) => this.bot.serves(g)).map((g) => ({
      id: String(g.id), name: g.name, members: g.members?.cache?.size ?? g.memberCount ?? 0,
    }));
  }
  community(ref) {
    ref = String(ref ?? "").trim();
    const served = [...this.bot.client.guilds.cache.values()].filter((g) => this.bot.serves(g));
    if (!ref && served.length === 1) return served[0];
    for (const g of served) if (String(g.id) === ref || g.name === ref) return g;
    const loose = served.filter((g) => norm(ref) && norm(ref) === norm(g.name));
    if (loose.length === 1) return loose[0];
    throw new ManageError(ref ? `no community called ${JSON.stringify(ref)}` : `several communities: say which (${served.map((g) => g.name).join(", ")})`);
  }
  /** A channel by id, name, #name or a loose name ("mod-log" finds "🛡┊mod-log"). */
  channel(guild, ref) {
    ref = String(ref ?? "").trim().replace(/^#/, "");
    const chans = [...guild.channels.cache.values()].filter((ch) => !isCategory(ch));
    for (const ch of chans) if (String(ch.id) === ref || ch.name === ref) return ch;
    for (const ch of chans) if (String(ch.name).toLowerCase() === ref.toLowerCase()) return ch;
    const loose = chans.filter((ch) => norm(ref) && norm(ch.name).includes(norm(ref)));
    if (loose.length === 1) return loose[0];
    if (loose.length > 1) {
      const exact = loose.filter((ch) => norm(ch.name) === norm(ref));
      if (exact.length === 1) return exact[0];
      throw new ManageError(`${loose.length} channels match ${JSON.stringify(ref)}: ${loose.slice(0, 6).map((ch) => ch.name).join(", ")}`);
    }
    throw new ManageError(`no channel called ${JSON.stringify(ref)}`);
  }
  category(guild, ref) {
    ref = String(ref ?? "");
    const cats = [...guild.channels.cache.values()].filter(isCategory);
    for (const c of cats) if (String(c.id) === ref || c.name === ref) return c;
    const loose = cats.filter((c) => norm(ref) && norm(ref) === norm(c.name));
    if (loose.length) return loose[0];
    throw new ManageError(`no category called ${JSON.stringify(ref)}`);
  }
  role(guild, ref) {
    ref = String(ref ?? "").replace(/^@/, "");
    if (["everyone", "@everyone"].includes(ref.toLowerCase())) return everyoneRole(guild);
    const roles = [...guild.roles.cache.values()];
    for (const r of roles) if (String(r.id) === ref || r.name === ref) return r;
    const loose = roles.filter((r) => norm(ref) && norm(ref) === norm(r.name));
    if (loose.length) return loose[0];
    throw new ManageError(`no role called ${JSON.stringify(ref)}`);
  }
  member(guild, ref) {
    ref = String(ref ?? "").trim().replace(/^nostr:/, "");
    const direct = guild.members.resolve?.(ref) ?? guild.members.cache.get(ref);
    if (direct) return direct;
    const matches = [...guild.members.cache.values()].filter((m) => norm(ref) && (norm(m.displayName).includes(norm(ref)) || norm(m.user?.username).includes(norm(ref))));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) throw new ManageError(`${matches.length} members match ${JSON.stringify(ref)}; use their npub`);
    throw new ManageError(`no member called ${JSON.stringify(ref)}`);
  }
  /** An overwrite target: everyone, a role, or a member (npub). */
  target(guild, ref) {
    ref = String(ref ?? "").trim();
    if (["everyone", "@everyone"].includes(ref.toLowerCase())) return everyoneRole(guild);
    if (ref.startsWith("npub1")) return this.member(guild, ref);
    return this.role(guild, ref);
  }

  // -- reading --------------------------------------------------------------------------------------------------
  overwrites(ch) {
    const out = [];
    const cache = ch?.permissionOverwrites?.cache;
    if (!cache) return out;
    for (const ow of cache.values()) {
      const role = ow.type === 0 ? ch.guild?.roles?.cache?.get(ow.id) : null;
      const member = ow.type === 1 ? ch.guild?.members?.cache?.get(ow.id) : null;
      const everyone = ow.type === 0 && String(ow.id) === String(everyoneRole(ch.guild)?.id);
      out.push({
        target: everyone ? "everyone" : String(ow.id),
        name: everyone ? "@everyone" : role?.name ?? member?.displayName ?? String(ow.id),
        kind: everyone ? "everyone" : ow.type === 1 ? "member" : "role",
        allow: permsList(ow.allow), deny: permsList(ow.deny),
      });
    }
    return out;
  }
  channelJson(ch) {
    return {
      id: String(ch.id), name: ch.name, kind: chanKind(ch), topic: ch.topic ?? "",
      private: !!(ch.private_ ?? ch.isPrivate), read_only: !!ch.readOnly,
      category: String(ch.parentId ?? ""), overwrites: this.overwrites(ch),
    };
  }
  structure(guild) {
    const cats = [];
    for (const c of [...guild.channels.cache.values()].filter(isCategory)) {
      cats.push({
        id: String(c.id), name: c.name, overwrites: this.overwrites(c),
        channels: [...guild.channels.cache.values()].filter((ch) => !isCategory(ch) && String(ch.parentId ?? "") === String(c.id)).map((ch) => this.channelJson(ch)),
      });
    }
    const loose = [...guild.channels.cache.values()].filter((ch) => !isCategory(ch) && !ch.parentId).map((ch) => this.channelJson(ch));
    const roles = [...guild.roles.cache.values()]
      .filter((r) => !isEveryone(guild, r))
      .sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
      .map((r) => ({
        id: String(r.id), name: r.name, colour: Number(r.color) ? `#${Number(r.color).toString(16).padStart(6, "0")}` : "",
        permissions: permsList(r.permissions), hoist: !!r.hoist, mentionable: !!r.mentionable,
        members: r.members?.size ?? 0, managed: !!r.managed,
      }));
    return {
      community: { id: String(guild.id), name: guild.name }, categories: cats, channels: loose, roles,
      everyone: permsList(guild.everyonePermissions ?? everyoneRole(guild)?.permissions), permissions: PERMISSIONS.map((p) => ({ name: p.name, label: p.label, group: p.group })),
    };
  }
  members(guild, query = "", limit = 50) {
    const out = [];
    for (const m of guild.members.cache.values()) {
      const name = String(m.displayName ?? m.user?.username ?? "");
      if (query && !norm(name).includes(norm(query)) && !String(m.id).includes(query)) continue;
      out.push({
        npub: String(m.id), name, bot: !!(m.user?.bot ?? m.bot),
        roles: [...(m.roles?.cache?.values?.() ?? [])].filter((r) => !isEveryone(guild, r)).map((r) => r.name),
      });
      if (out.length >= limit) break;
    }
    return out;
  }
  async history(guild, ref, limit = 20) {
    const ch = this.channel(guild, ref);
    const found = await ch.messages.fetch({ limit: Math.max(1, Math.min(Number(limit) || 20, 100)) });
    const rows = [...found.values()].map((m) => ({
      id: String(m.id), author: String(m.author?.displayName ?? m.author?.username ?? ""), npub: String(m.author?.id ?? ""),
      text: m.content ?? "", at: m.createdAt ? new Date(m.createdAt).toISOString() : "",
      files: [...(m.attachments?.values?.() ?? m.attachments ?? [])].map((a) => a.name ?? a.filename ?? ""),
    }));
    return rows.reverse();
  }

  // -- channels and categories ----------------------------------------------------------------------------------
  async createChannel(guild, name, kind = "text", category = "", topic = "", isPrivate = false) {
    const view = KINDS[String(kind || "text").toLowerCase()];
    if (!view) throw new ManageError("kind must be text, voice or forum");
    name = String(name ?? "").trim();
    if (!name) throw new ManageError("give the channel a name");
    const cat = category ? this.category(guild, category) : null;
    const type = view === "voice" ? ChannelType.GuildVoice : view === "forum" && ChannelType.GuildForum !== undefined ? ChannelType.GuildForum : ChannelType.GuildText;
    const ch = await guild.channels.create({ name, type, parent: cat?.id ?? null, topic: topic || undefined, private: !!isPrivate });
    return this.channelJson(ch);
  }
  async editChannel(guild, ref, { name = null, topic = null, category = null, private: priv = null, readOnly = null, position = null } = {}) {
    let ch = this.channel(guild, ref);
    const data = {};
    if (name !== null && String(name).trim() && String(name).trim() !== ch.name) data.name = String(name).trim();
    if (topic !== null && topic !== (ch.topic ?? "")) data.topic = topic;
    if (category !== null) data.parent = category ? this.category(guild, category)?.id : null;
    if (position !== null && position !== undefined) data.position = Number(position);
    if (priv !== null && !!priv !== !!(ch.private_ ?? ch.isPrivate)) data.private = !!priv;
    if (readOnly !== null && !!readOnly !== !!ch.readOnly) data.readOnly = !!readOnly;
    if (Object.keys(data).length) ch = await ch.edit(data);
    return this.channelJson(ch);
  }
  async deleteChannel(guild, ref) {
    const ch = this.channel(guild, ref);
    const name = ch.name;
    await ch.delete();
    return name;
  }
  async createCategory(guild, name) {
    name = String(name ?? "").trim();
    if (!name) throw new ManageError("give the category a name");
    const c = await guild.channels.create({ name, type: ChannelType.GuildCategory });
    return { id: String(c.id), name: c.name };
  }
  async renameCategory(guild, ref, name) {
    const c = this.category(guild, ref);
    const edited = typeof c.setName === "function" ? await c.setName(String(name ?? "").trim()) : await c.edit({ name: String(name ?? "").trim() });
    return { id: String(edited.id ?? c.id), name: edited.name ?? c.name };
  }
  async deleteCategory(guild, ref) {
    const c = this.category(guild, ref);
    const name = c.name;
    await c.delete();
    return name;
  }
  /** Per-channel (or per-category) permissions for @everyone, a role or a member. Both empty clears it. */
  async setOverwrite(guild, where, target, allow = [], deny = []) {
    const both = (allow ?? []).filter((a) => (deny ?? []).includes(a));
    if (both.length) throw new ManageError(`can't both allow and deny: ${both.sort().join(", ")}`);
    let place;
    try {
      place = this.category(guild, where);
    } catch {
      place = this.channel(guild, where);
    }
    const who = this.target(guild, target);
    const permissions = permsValue([...(allow ?? []), ...(deny ?? [])]); // validates the names
    void permissions;
    if (!(allow ?? []).length && !(deny ?? []).length) await place.permissionOverwrites.delete(who);
    else await place.permissionOverwrites.create(who, { allow: permsValue(allow), deny: permsValue(deny) });
    return { where: place.name, target: who?.name ?? String(target), allow: [...(allow ?? [])].sort(), deny: [...(deny ?? [])].sort() };
  }

  // -- roles ----------------------------------------------------------------------------------------------------
  async createRole(guild, name, { permissions = [], colour: colourHex = "", hoist = false, mentionable = false } = {}) {
    name = String(name ?? "").trim();
    if (!name) throw new ManageError("give the role a name");
    const data = { name, permissions: permsValue(permissions), hoist: !!hoist, mentionable: !!mentionable };
    const c = colour(colourHex);
    if (c !== null) data.color = c;
    const r = await guild.roles.create(data);
    return { id: String(r.id), name: r.name };
  }
  async editRole(guild, ref, { name = null, permissions = null, colour: colourHex = null, hoist = null, mentionable = null } = {}) {
    let r = this.role(guild, ref);
    if (isEveryone(guild, r)) throw new ManageError("@everyone is changed with everyone_permissions");
    const data = {};
    if (name !== null && String(name).trim()) data.name = String(name).trim();
    if (permissions !== null) data.permissions = permsValue(permissions);
    if (colourHex !== null) data.color = colour(colourHex) ?? 0;
    if (hoist !== null) data.hoist = !!hoist;
    if (mentionable !== null) data.mentionable = !!mentionable;
    if (Object.keys(data).length) await r.edit(data);
    r = this.role(guild, String(r.id));
    return { id: String(r.id), name: r.name, permissions: permsList(r.permissions) };
  }
  async deleteRole(guild, ref) {
    const r = this.role(guild, ref);
    if (isEveryone(guild, r)) throw new ManageError("@everyone can't be deleted");
    const name = r.name;
    await r.delete();
    return name;
  }
  /** Roles from highest to lowest. */
  async orderRoles(guild, order) {
    const roles = order.map((ref) => this.role(guild, ref));
    await guild.roles.setPositions(roles);
    return roles.map((r) => r.name);
  }
  async everyonePermissions(guild, permissions) {
    await guild.setEveryonePermissions(permsValue(permissions));
    return permsList(guild.everyonePermissions ?? everyoneRole(guild)?.permissions);
  }

  // -- members --------------------------------------------------------------------------------------------------
  async giveRole(guild, memberRef, roleRef, give = true) {
    const m = this.member(guild, memberRef), r = this.role(guild, roleRef);
    if (give) await m.roles.add(r, "managed");
    else await m.roles.remove(r, "managed");
    return `${give ? "gave" : "took"} ${r.name} ${give ? "to" : "from"} ${m.displayName ?? m.id}`;
  }
  async moderate(guild, memberRef, action, { reason = "", minutes = 0, by = "" } = {}) {
    action = String(action ?? "").toLowerCase();
    reason = reason || "no reason given";
    if (action === "unban") {
      await (guild.members.unban ? guild.members.unban(memberRef.trim()) : guild.bans.remove(memberRef.trim()));
      return `unbanned ${memberRef}`;
    }
    const m = this.member(guild, memberRef);
    if (action === "kick") await m.kick(reason);
    else if (action === "ban") await m.ban({ reason });
    else if (action === "timeout") {
      if (Number(minutes) <= 0) throw new ManageError("timeout needs minutes");
      await m.timeout(Number(minutes) * 60_000, reason);
    } else if (action !== "warn") throw new ManageError("action must be warn, timeout, kick, ban or unban");
    const note = by ? `${reason} (by ${by})` : reason;
    this.bot.stores.moderation.add(String(guild.id), String(m.id), String(this.bot.client.user?.id ?? ""), action, note);
    return `${action}: ${m.displayName ?? m.id}`;
  }

  // -- messages -------------------------------------------------------------------------------------------------
  async send(guild, channelRef, text) {
    if (!String(text ?? "").trim()) throw new ManageError("nothing to send");
    const ch = this.channel(guild, channelRef);
    const msg = await ch.send(String(text).slice(0, 4000));
    return { channel: ch.name, id: String(msg?.id ?? "") };
  }
}

// -- settings (the dashboard's schema.FIELDS, derived from config.example.yaml) ----------------------------------

const typeOf = (value) => Array.isArray(value) ? "list" : typeof value === "boolean" ? "bool" : typeof value === "number" ? (Number.isInteger(value) ? "int" : "number") : typeof value === "object" && value !== null ? "dict" : "text";
function settingsFields(defaults) {
  const out = [];
  const walk = (obj, prefix) => {
    for (const [key, value] of Object.entries(obj ?? {})) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (value && typeof value === "object" && !Array.isArray(value)) walk(value, path);
      else out.push({ path, label: key.replaceAll("_", " "), type: typeOf(value), options: [], help: "" });
    }
  };
  walk(defaults, "");
  return out;
}
function coerceSetting(path, value, sample) {
  if (typeof sample === "boolean") {
    if (typeof value === "boolean") return value;
    const s = String(value).toLowerCase();
    if (["true", "on", "yes", "1"].includes(s)) return true;
    if (["false", "off", "no", "0"].includes(s)) return false;
    throw new ToolError(`${path} is true or false`);
  }
  if (typeof sample === "number") {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new ToolError(`${path} is a number`);
    return n;
  }
  if (Array.isArray(sample)) {
    if (Array.isArray(value)) return value;
    try {
      const parsed = JSON.parse(String(value));
      if (Array.isArray(parsed)) return parsed;
    } catch { /* a plain list */ }
    return String(value).split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
  }
  if (sample && typeof sample === "object") {
    if (value && typeof value === "object") return value;
    try {
      return JSON.parse(String(value));
    } catch {
      throw new ToolError(`${path} is a mapping`);
    }
  }
  return value === null || value === undefined ? "" : String(value);
}

// -- tokens and the HTTP endpoint --------------------------------------------------------------------------------

/** The token from the configured env var, or one made once and kept in data/mcp-token (owner-readable only). */
export function tokenFor(config, dataDir) {
  const env = config.get("mcp.token_env", "VECTIQ_MCP_TOKEN");
  if (env && process.env[env]) return process.env[env];
  const path = join(dataDir, "mcp-token");
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  const token = "vq_" + randomBytes(32).toString("base64url");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path, token + "\n", { mode: 0o600 });
  return token;
}

const sameToken = (a, b) => {
  const x = Buffer.from(String(a ?? "")), y = Buffer.from(String(b ?? ""));
  return x.length === y.length && timingSafeEqual(x, y);
};

function bearer(req) {
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? ""));
  return m ? m[1].trim() : "";
}
async function readJson(req, limit = 4_000_000) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new RangeError("too big");
  }
  return body.trim() ? JSON.parse(body) : undefined;
}
const sendJson = (res, code, payload, headers = {}) => {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(payload));
};

const S = {
  community: { type: "string", description: "Community name or id; empty if the bot serves only one" },
  channel: { type: "string", description: "Channel name or id" },
  member: { type: "string", description: "Member name or npub" },
  role: { type: "string", description: "Role name or id" },
  permissions: { type: "array", items: { type: "string" }, description: `Permission names: ${PERM_NAMES.join(", ")}` },
  bool: (description) => ({ type: "boolean", description }),
  text: (description) => ({ type: "string", description }),
  int: (description) => ({ type: "integer", description }),
};

/** Every tool, the same as mcp_server.py. `write: true` tools are left out when mcp.read_only is on. */
function toolsFor(bot, m) {
  const g = (community) => {
    try {
      return m.community(community);
    } catch (e) {
      throw new ToolError(e.message);
    }
  };
  const done = async (guild, action, detail, work) => {
    let out;
    try {
      out = await work;
    } catch (e) {
      if (e instanceof ManageError) throw new ToolError(e.message);
      throw new ToolError(`Vector refused: ${explain(e)}`);
    }
    try {
      bot.stores.dashboard.audit("mcp", action, String(detail).slice(0, 480), guild ? String(guild.id) : "");
    } catch { /* auditing must not fail an action */ }
    return out;
  };
  const library = () => bot.library;
  const market = () => new Marketplace(bot.config.get("marketplace.repo", "lucky-edgelord/vectiq-marketplace"), bot.config.get("marketplace.branch", "main"), { get: bot.marketGet });

  return [
    // -- reading ---------------------------------------------------------------------------------------------
    { name: "list_communities", description: "The communities this bot serves, with member counts.", schema: {}, run: async () => m.communities() },
    { name: "get_structure", description: "Categories, channels (with their permission overwrites), roles and what @everyone may do.", schema: { community: S.community }, run: async ({ community = "" }) => {
      const s = m.structure(g(community));
      delete s.permissions;
      return s;
    } },
    { name: "list_members", description: "Members (name, npub, roles), optionally filtered by part of a name or npub.", schema: {
      community: S.community, query: S.text("Part of a name or npub"), limit: S.int("Most members to return (default 50, at most 500)"),
    }, run: async ({ community = "", query = "", limit = 50 }) => m.members(g(community), query, Math.max(1, Math.min(Number(limit) || 50, 500))) },
    { name: "read_messages", description: "The latest messages in a channel, oldest first (at most 100).", schema: {
      channel: S.channel, community: S.community, limit: S.int("How many messages (default 20, at most 100)"),
    }, required: ["channel"], run: async ({ channel, community = "", limit = 20 }) => {
      const guild = g(community);
      try {
        return await m.history(guild, channel, limit);
      } catch (e) {
        throw e instanceof ManageError ? new ToolError(e.message) : e;
      }
    } },
    { name: "list_modules", description: "Every Vectiq module (feature), whether it's on, and which job it does.", schema: {}, run: async () => bot.registry.map((x) => ({
      name: x.name, label: x.label, on: bot.config.enabled(x.name), group: x.group, job: bot.slotOf(x), plugin: !x.builtin, problem: bot.problems[x.name] ?? "",
    })) },
    { name: "get_settings", description: "Settings you can change with change_setting: path, label, type, current value. Filter by path prefix.", schema: {
      prefix: S.text("Only paths starting with this"),
    }, run: async ({ prefix = "" }) => settingsFields(bot.config.fromFileData)
      .filter((f) => !prefix || f.path.startsWith(prefix))
      .map((f) => ({ ...f, value: bot.config.get(f.path) })) },
    { name: "module_format_guide", description: "How to write a Vectiq JSON module (instructions and a complete example). Read this before writing one.", schema: {}, run: async () => ({ instructions: FORMAT_GUIDE, example: FORMAT_EXAMPLE }) },
    { name: "check_module_json", description: "Check a JSON module without installing it: errors, notes, what it contains, and whether it can be added.", schema: {
      module_json: S.text("The module file as JSON text"),
    }, required: ["module_json"], run: async ({ module_json }) => checkModule(bot, module_json) },
    { name: "browse_marketplace", description: "Modules in the configured marketplace (a GitHub repository), with what is installed or has an update.", schema: {
      search: S.text("Only entries matching this word"),
    }, run: async ({ search = "" }) => {
      let cat;
      try {
        cat = await market().catalog();
      } catch (e) {
        throw new ToolError(e instanceof MarketError ? e.message : String(e?.message ?? e));
      }
      const word = String(search).toLowerCase().trim();
      const modules = cat.modules.map((e) => {
        const source = library().source(e.id);
        return { ...e, installed: !!source && source.sha256 === e.sha256, update: !!source && source.sha256 !== e.sha256 };
      }).filter((e) => !word || JSON.stringify(e).toLowerCase().includes(word));
      return { repo: cat.repo ?? bot.config.get("marketplace.repo"), branch: bot.config.get("marketplace.branch", "main"), modules };
    } },
    { name: "export_module_json", description: "A JSON module as module JSON text, to share or edit. Secrets are never included.", schema: {
      name: S.text("Module id"), with_settings: S.bool("Include the current settings"),
    }, required: ["name"], run: async ({ name, with_settings = false }) => exportModule(bot, name, with_settings) },

    // -- writing ---------------------------------------------------------------------------------------------
    { write: true, name: "create_channel", description: "Create a channel. kind: text, voice or forum. category: a category name or id (optional).", schema: {
      name: S.text("Channel name"), community: S.community, kind: { type: "string", enum: ["text", "voice", "forum"], description: "text, voice or forum" },
      category: S.text("Category name or id"), topic: S.text("Channel topic"), private: S.bool("Only listed members can read it"),
    }, required: ["name"], run: async ({ name, community = "", kind = "text", category = "", topic = "", private: priv = false }) => {
      const guild = g(community);
      return done(guild, "created channel", name, m.createChannel(guild, name, kind, category, topic, !!priv));
    } },
    { write: true, name: "edit_channel", description: "Rename a channel, change its topic, move it to a category (\"\" = none), or make it private/read-only.", schema: {
      channel: S.channel, community: S.community, name: S.text("New name"), topic: S.text("New topic"),
      category: S.text("Category name or id; empty for none"), private: S.bool("Private"), read_only: S.bool("Only admins can post"),
    }, required: ["channel"], run: async ({ channel, community = "", name = null, topic = null, category = null, private: priv = null, read_only = null }) => {
      const guild = g(community);
      return done(guild, "edited channel", channel, m.editChannel(guild, channel, { name, topic, category, private: priv, readOnly: read_only }));
    } },
    { write: true, name: "delete_channel", description: "Delete a channel and its messages. Can't be undone: confirm with the person first.", schema: {
      channel: S.channel, community: S.community,
    }, required: ["channel"], run: async ({ channel, community = "" }) => {
      const guild = g(community);
      return "deleted #" + (await done(guild, "deleted channel", channel, m.deleteChannel(guild, channel)));
    } },
    { write: true, name: "create_category", description: "Create a category to group channels.", schema: { name: S.text("Category name"), community: S.community }, required: ["name"], run: async ({ name, community = "" }) => {
      const guild = g(community);
      return done(guild, "created category", name, m.createCategory(guild, name));
    } },
    { write: true, name: "rename_category", description: "Rename a category.", schema: { category: S.text("Category name or id"), name: S.text("New name"), community: S.community }, required: ["category", "name"], run: async ({ category, name, community = "" }) => {
      const guild = g(community);
      return done(guild, "renamed category", category, m.renameCategory(guild, category, name));
    } },
    { write: true, name: "delete_category", description: "Delete a category (its channels stay, without a category).", schema: { category: S.text("Category name or id"), community: S.community }, required: ["category"], run: async ({ category, community = "" }) => {
      const guild = g(community);
      return "deleted " + (await done(guild, "deleted category", category, m.deleteCategory(guild, category)));
    } },
    { write: true, name: "set_permissions", description: "Permissions in one channel or category for `target`: \"everyone\", a role, or a member's npub. Listed permissions are allowed or denied; everything else is inherited. Both empty resets the target.", schema: {
      where: S.text("Channel or category name or id"), target: S.text("everyone, a role, or a member's npub"), community: S.community,
      allow: { type: "array", items: { type: "string" }, description: "Permissions to allow" },
      deny: { type: "array", items: { type: "string" }, description: "Permissions to deny" },
    }, required: ["where", "target"], run: async ({ where, target, community = "", allow = [], deny = [] }) => {
      const guild = g(community);
      return done(guild, "changed permissions", `${where} ${target}`, m.setOverwrite(guild, where, target, allow ?? [], deny ?? []));
    } },
    { write: true, name: "create_role", description: "Create a role. colour like #1abc9c; hoist shows its members separately.", schema: {
      name: S.text("Role name"), community: S.community, permissions: S.permissions, colour: S.text("Colour like #1abc9c"),
      hoist: S.bool("Show its members separately"), mentionable: S.bool("Members can mention it"),
    }, required: ["name"], run: async ({ name, community = "", permissions = [], colour: colourHex = "", hoist = false, mentionable = false }) => {
      const guild = g(community);
      return done(guild, "created role", name, m.createRole(guild, name, { permissions, colour: colourHex, hoist, mentionable }));
    } },
    { write: true, name: "edit_role", description: "Change a role. `permissions` replaces the whole list.", schema: {
      role: S.role, community: S.community, name: S.text("New name"), permissions: S.permissions, colour: S.text("Colour like #1abc9c"),
      hoist: S.bool("Show its members separately"), mentionable: S.bool("Members can mention it"),
    }, required: ["role"], run: async ({ role, community = "", name = null, permissions = null, colour: colourHex = null, hoist = null, mentionable = null }) => {
      const guild = g(community);
      return done(guild, "edited role", role, m.editRole(guild, role, { name, permissions, colour: colourHex, hoist, mentionable }));
    } },
    { write: true, name: "delete_role", description: "Delete a role.", schema: { role: S.role, community: S.community }, required: ["role"], run: async ({ role, community = "" }) => {
      const guild = g(community);
      return "deleted " + (await done(guild, "deleted role", role, m.deleteRole(guild, role)));
    } },
    { write: true, name: "order_roles", description: "Put roles in order, highest first (names or ids).", schema: {
      order: { type: "array", items: { type: "string" }, description: "Roles, highest first" }, community: S.community,
    }, required: ["order"], run: async ({ order, community = "" }) => {
      const guild = g(community);
      return done(guild, "reordered roles", order.join(", "), m.orderRoles(guild, order));
    } },
    { write: true, name: "set_everyone_permissions", description: "What every member may do (the whole list).", schema: { permissions: S.permissions, community: S.community }, required: ["permissions"], run: async ({ permissions, community = "" }) => {
      const guild = g(community);
      return done(guild, "changed @everyone", "", m.everyonePermissions(guild, permissions));
    } },
    { write: true, name: "give_role", description: "Give a member a role. member: name or npub.", schema: { member: S.member, role: S.role, community: S.community }, required: ["member", "role"], run: async ({ member, role, community = "" }) => {
      const guild = g(community);
      return done(guild, "gave role", `${role} ${member}`, m.giveRole(guild, member, role, true));
    } },
    { write: true, name: "take_role", description: "Take a role from a member.", schema: { member: S.member, role: S.role, community: S.community }, required: ["member", "role"], run: async ({ member, role, community = "" }) => {
      const guild = g(community);
      return done(guild, "removed role", `${role} ${member}`, m.giveRole(guild, member, role, false));
    } },
    { write: true, name: "moderate", description: "warn, timeout (needs minutes), kick, ban or unban (member = npub). Recorded as a moderation case. Confirm kicks and bans with the person first.", schema: {
      member: S.member, action: { type: "string", enum: ["warn", "timeout", "kick", "ban", "unban"], description: "warn, timeout, kick, ban or unban" },
      community: S.community, reason: S.text("Why"), minutes: S.int("Timeout length in minutes"),
    }, required: ["member", "action"], run: async ({ member, action, community = "", reason = "", minutes = 0 }) => {
      const guild = g(community);
      return done(guild, `moderation: ${action}`, `${member} ${reason}`, m.moderate(guild, member, action, { reason, minutes, by: "mcp" }));
    } },
    { write: true, name: "send_message", description: "Post a message as the bot.", schema: { channel: S.channel, text: S.text("What to say"), community: S.community }, required: ["channel", "text"], run: async ({ channel, text, community = "" }) => {
      const guild = g(community);
      return done(guild, "sent message", `#${channel}`, m.send(guild, channel, text));
    } },
    { write: true, name: "set_module", description: "Switch a module on or off now (no restart). Switching one on swaps out a module doing the same job.", schema: {
      name: S.text("Module name"), on: S.bool("On or off"),
    }, required: ["name", "on"], run: async ({ name, on }) => {
      if (!bot.module(name)) throw new ToolError(`no module called ${name}`);
      const r = await bot.setModule(name, !!on, "mcp");
      await done(null, `module ${on ? "on" : "off"}`, name, null);
      return r;
    } },
    { write: true, name: "change_setting", description: "Change one setting (see get_settings), like the dashboard does. Lists are JSON arrays.", schema: {
      path: S.text("Setting path, e.g. economy.daily_amount"), value: { description: "The new value" },
    }, required: ["path", "value"], run: async ({ path, value }) => {
      const fields = settingsFields(bot.config.fromFileData);
      const field = fields.find((f) => f.path === path);
      if (!field) throw new ToolError(`unknown setting ${path}; see get_settings`);
      const coerced = coerceSetting(path, value, bot.config.fromFile(path));
      bot.config.applyOverrides({ ...bot.config.overrides, [path]: coerced });
      bot.stores.dashboard.setOverride(path, coerced, "mcp");
      await done(null, "changed setting", path, null);
      await bot.applySettings();
      return { path, value: bot.config.get(path) };
    } },
    { write: true, name: "add_module_json", description: "Add (or update) a JSON module. Modules with code need the owner's 'Allow modules with code' setting.", schema: {
      module_json: S.text("The module file as JSON text"), switch_on: S.bool("Switch it on"),
    }, required: ["module_json"], run: async ({ module_json, switch_on = true }) => {
      let module;
      try {
        module = JSON.parse(module_json);
      } catch (e) {
        throw new ToolError(`it isn't valid JSON: ${e.message}`);
      }
      if (!ID_RE.test(String(module?.id))) throw new ToolError("the module id must be 2-32 lowercase letters, numbers or underscores, starting with a letter");
      const why = notHere(module);
      if (why) throw new ToolError(why);
      const bytes = new TextEncoder().encode(module_json);
      library().save(module, bytes, { source: "mcp", sha256: digest(bytes) });
      bot.registerJson(module);
      await bot.setModule(module.id, !!switch_on, "mcp");
      await done(null, "installed a module", `${module.id} ${module.release ?? ""} via mcp`, null);
      return { id: module.id, name: module.name ?? module.id, release: module.release ?? "", on: !!switch_on };
    } },
    { write: true, name: "add_module_from_marketplace", description: "Add (or update) a module from the marketplace by its id (see browse_marketplace).", schema: {
      module_id: S.text("Module id"), switch_on: S.bool("Switch it on"),
    }, required: ["module_id"], run: async ({ module_id, switch_on = true }) => {
      const id = String(module_id ?? "").toLowerCase();
      let downloaded;
      try {
        downloaded = await market().download(id);
      } catch (e) {
        throw new ToolError(e instanceof MarketError ? e.message : String(e?.message ?? e));
      }
      const [module, bytes, entry] = downloaded;
      const why = notHere(module);
      if (why) throw new ToolError(why);
      library().save(module, bytes, { source: bot.config.get("marketplace.repo"), sha256: entry.sha256 });
      bot.registerJson(module);
      await bot.setModule(module.id, !!switch_on, "mcp");
      await done(null, "installed a module", `${module.id} ${module.release ?? ""} from the marketplace`, null);
      return { id: module.id, name: module.name ?? module.id, release: module.release ?? "", on: !!switch_on };
    } },
    { write: true, name: "remove_json_module", description: "Remove a JSON module (switches it off and deletes its file; its settings are kept).", schema: { module_id: S.text("Module id") }, required: ["module_id"], run: async ({ module_id }) => {
      const m2 = bot.module(String(module_id ?? "").toLowerCase());
      if (!m2?.json) throw new ToolError(`${module_id} wasn't added from the marketplace or a JSON file.`);
      if (bot.isOn(m2.name)) await bot.setModule(m2.name, false, "mcp");
      bot.stores.overrides.clear(`modules.${m2.name}`);
      library().remove(m2.name);
      bot.registry.splice(bot.registry.indexOf(m2), 1);
      await done(null, "removed a module", module_id, null);
      return `Removed ${m2.label}.`;
    } },
  ];
}

// -- JSON modules ------------------------------------------------------------------------------------------------

const FORMAT_GUIDE = `A Vectiq JSON module is one .module.json file: {"format": "vectiq-module", "format_version": 1,
"id": "two_to_32_lowercase", "name": "Shown name", "summary": "one line", "commands": [...],
"autoresponders": [...], "timers": [...], "settings": [...]}.
A command is {"name": "hello", "help": "...", "aliases": [...], "reply": "Hi {user}!", "replies": [...],
"card": {"title": "...", "color": "#3b5bdb"}, "react": ["👋"], "dm": false, "cooldown": 5,
"roles": [...], "channels": [...]}. Autoresponders add "match" (contains|exact|startswith|endswith|word) and
"phrases". Timers use "every_minutes" or "at": "09:00" with "timezone" and "channel".
Placeholders: {user} {mention} {args} {channel} {community} {members} {prefix} {settings.key}.
A setting is {"key": "greeting", "label": "...", "type": "text", "default": "Hi"}.`;
const FORMAT_EXAMPLE = {
  format: "vectiq-module", format_version: 1, id: "hello", name: "Hello", summary: "Says hello.",
  settings: [{ key: "greeting", label: "Greeting", type: "text", default: "Hello" }],
  commands: [{ name: "hello", help: "Say hello.", reply: "{settings.greeting} {user}!", react: ["👋"] }],
};

function checkModule(bot, text) {
  let module;
  try {
    module = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`it isn't valid JSON: ${e.message}`], notes: [], summary: {} };
  }
  const errors = [];
  if (!ID_RE.test(String(module?.id ?? ""))) errors.push("the module id must be 2-32 lowercase letters, numbers or underscores, starting with a letter");
  const has = ["commands", "autoresponders", "timers"].some((k) => Array.isArray(module?.[k]) && module[k].length);
  if (!has) errors.push("it doesn't do anything: add commands, autoresponders or timers");
  if (module?.python || module?.wasm) errors.push("it carries code, which doesn't run here");
  try {
    buildJson(bot, module ?? {});
  } catch (e) {
    errors.push(e.message);
  }
  const summary = {
    id: module?.id ?? "", name: module?.name ?? module?.id ?? "", release: module?.release ?? "",
    commands: (module?.commands ?? []).length, autoresponders: (module?.autoresponders ?? []).length,
    timers: (module?.timers ?? []).length, settings: (module?.settings ?? []).length,
  };
  return { ok: !errors.length, errors, notes: [], summary };
}

function exportModule(bot, name, withSettings = false) {
  const id = String(name ?? "").toLowerCase();
  const module = bot.library.all().find((m) => m.id === id);
  if (!module) throw new ToolError(`no JSON module called ${name} (folder plugins can't be exported here)`);
  const out = { ...module };
  if (withSettings) {
    const values = bot.config.get(id, {}) ?? {};
    out.settings = (module.settings ?? []).map((s) => ({ ...s, default: values[s.key] ?? s.default }));
  }
  return JSON.stringify(out, null, 2);
}

// -- the server --------------------------------------------------------------------------------------------------

/** A Vectiq MCP server (tools only; auth is the HTTP layer's job). */
export function buildMcpServer(bot, { readOnly = false } = {}) {
  const m = new Manager(bot);
  const tools = toolsFor(bot, m);
  const server = new Server({ name: "Vectiq", version: VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.filter((t) => !readOnly || !t.write).map((t) => ({ name: t.name, description: t.description, inputSchema: { type: "object", properties: t.schema, required: t.required ?? [], additionalProperties: true } })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((t) => t.name === request.params.name);
    if (!tool || (readOnly && tool.write)) throw new McpError(ErrorCode.MethodNotFound, `unknown tool ${request.params.name}`);
    try {
      const out = await tool.run(request.params.arguments ?? {});
      const text = typeof out === "string" ? out : JSON.stringify(out, null, 2);
      return { content: [{ type: "text", text }] };
    } catch (e) {
      if (e instanceof ToolError) return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
      throw e;
    }
  });

  return server;
}

/** The HTTP endpoint: bearer token, then one stateless MCP session per request. */
export function createMcpHttp(bot, { token, readOnly = false, path = "/mcp" } = {}) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname !== path && url.pathname !== `${path}/`) {
        sendJson(res, 404, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Not found" } });
        return;
      }
      if (!token || !sameToken(bearer(req), token)) {
        sendJson(res, 401, { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }, { "WWW-Authenticate": "Bearer" });
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST" });
        res.end();
        return;
      }
      let body;
      try {
        body = await readJson(req);
      } catch {
        sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Couldn't read the request" } });
        return;
      }
      const server = buildMcpServer(bot, { readOnly });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      log("request failed:", e?.message ?? e);
      if (!res.headersSent) sendJson(res, 500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: "Something went wrong" } });
    }
  });
}

/** The address people connect to (0.0.0.0 is shown as 127.0.0.1). */
export function mcpUrl(bot) {
  const c = bot.config.section("mcp");
  const host = ["0.0.0.0", "::"].includes(String(c.host)) ? "127.0.0.1" : String(c.host ?? "127.0.0.1");
  return `http://${host}:${Number(c.port ?? 8770)}${c.path ?? "/mcp"}`;
}

/** Start the server the module keeps in its state. */
export async function startMcpServer(bot, state) {
  const c = bot.config.section("mcp");
  if (state.http) {
    state.http.close();
    state.http = null;
  }
  const token = tokenFor(bot.config, bot.config.dataDir);
  const http = createMcpHttp(bot, { token, readOnly: !!c.read_only, path: String(c.path ?? "/mcp") });
  await new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(Number(c.port ?? 8770), String(c.host ?? "127.0.0.1"), () => {
      http.off("error", reject);
      resolve();
    });
  });
  state.http = http;
  state.token = token;
  state.error = "";
  log(`MCP server on ${mcpUrl(bot)} (token in ${join(bot.config.dataDir, "mcp-token")} or $${c.token_env ?? "VECTIQ_MCP_TOKEN"})`);
  return http;
}
