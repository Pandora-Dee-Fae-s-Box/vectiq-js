// A fake Vector client and community, enough for commands to run without the network.
import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config } from "../src/config.js";
import { Database } from "../src/db/database.js";
import { Vectiq } from "../src/bot.js";

export const OWNER = "npub1owner";
export const MOD = "npub1mod";
export const ALICE = "npub1alice";

export function member(guild, id, name, perms = []) {
  const m = {
    id, displayName: name, user: { id, username: name, bot: false }, guild,
    permissions: { has: (p) => perms.includes(p) || perms.includes("Administrator") },
    roles: {
      cache: new Map(),
      add: async (r) => m.roles.cache.set(r.id, r),
      remove: async (r) => {
        const ids = Array.isArray(r) ? r.map((x) => (typeof x === "string" ? x : x.id)) : [typeof r === "string" ? r : r.id];
        for (const id of ids) m.roles.cache.delete(id);
      },
    },
    actions: [],
    kick: async (reason) => m.actions.push(["kick", reason]),
    ban: async (o) => m.actions.push(["ban", o?.reason]),
    timeout: async (ms) => m.actions.push(["timeout", ms]),
    send: async () => {},
  };
  guild.members.cache.set(id, m);
  return m;
}

export function setup(configYaml = "") {
  const dir = mkdtempSync(join(tmpdir(), "vectiq-js-"));
  writeFileSync(join(dir, "config.yaml"), `owners: ["${OWNER}"]\ndata_dir: ${JSON.stringify(dir)}\n${configYaml}`);
  const config = new Config(join(dir, "config.yaml"));
  const db = new Database(join(dir, "vectiq.db"));
  const client = new EventEmitter();
  client.user = { id: "npub1bot" };
  client.guilds = { cache: new Map() };
  client.users = { fetch: async (id) => ({ id, username: null }) };
  client.destroy = async () => {};
  const sent = [];
  const messages = [];
  let n = 0;
  const reacts = [];
  const makeChannel = (id, name) => {
    const ch = {
      id, name, isTextBased: () => true, messages: new Map(),
      send: async (p) => {
        sent.push(p);
        const m = {
          id: `msg${++n}`, channel: ch, guild: null, payload: p,
          edit: async (q) => { m.payload = q; return m; },
          react: async (e) => { reacts.push(e); return e; },
          delete: async () => { ch.messages.delete(m.id); },
        };
        messages.push(m);
        ch.messages.set(m.id, m);
        return m;
      },
      bulkDelete: async (k) => ({ size: k }), grantAccess: async () => {}, delete: async () => {},
    };
    return ch;
  };
  const channel = makeChannel("chan1", "general");
  const guild = {
    id: "guild1", name: "Test", ownerId: OWNER, memberCount: 3,
    members: { cache: new Map(), resolve(id) { return this.cache.get(id) ?? null; }, fetch: async () => null },
    roles: { cache: new Map(), everyone: { id: "everyone" }, resolve(id) { return this.cache.get(id) ?? null; }, create: async ({ name }) => { const r = { id: `role-${name}`, name }; guild.roles.cache.set(r.id, r); return r; } },
    channels: { cache: new Map([[channel.id, channel]]), resolve(id) { return this.cache.get(id) ?? null; }, async create({ name }) { const c = makeChannel(`chan-${name}`, name); this.cache.set(c.id, c); return c; } },
    bans: { fetch: async () => new Map(), remove: async () => {} },
  };
  client.guilds.cache.set(guild.id, guild);
  const bot = new Vectiq(config, db, { client });
  channel.guild = guild;
  guild.systemChannel = channel;
  guild.fetch = async () => guild;
  guild.invite = async () => ({});
  const people = { owner: member(guild, OWNER, "owner"), mod: member(guild, MOD, "mod", ["ManageRoles", "ModerateMembers", "KickMembers", "BanMembers"]), alice: member(guild, ALICE, "alice"), bot: member(guild, "npub1bot", "vectiq", ["Administrator"]) };
  guild.me = people.bot;
  /** Post a message as someone and return what the bot answered (text of each reply). */
  async function say(who, content) {
    const before = sent.length;
    const m = people[who];
    await bot.onMessage({ content, author: m.user, member: m, guild, channel, delete: async () => {} });
    return sent.slice(before).map((p) => (typeof p === "string" ? { content: p } : p)).map((p) => [p.content, ...(p.embeds ?? []).map((e) => [e.title, e.description, ...(e.fields ?? []).map((f) => `${f.name}: ${f.value}`), e.footer?.text].filter(Boolean).join("\n"))].filter(Boolean).join("\n"));
  }
  /** React as someone to a message the bot sent. */
  async function react(who, messageId, emoji, added = true) {
    const reaction = { emoji: { name: emoji, toString: () => emoji }, message: { id: messageId, guild, channel, guildId: guild.id } };
    await bot.dispatchEvent(added ? "messageReactionAdd" : "messageReactionRemove", reaction, people[who].user);
  }
  return { bot, db, config, guild, channel, sent, messages, people, say, react, reacts };
}