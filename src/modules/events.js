// cogs/events.py: the community event calendar: scheduled events with RSVPs, reminders, repeats, attendee
// roles and calendar files. JS has no picture renderer yet, so banners and the month view are sent as text
// (an attached picture is still posted with the event).
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { embed, fail, nameOf, ok } from "../utils/embeds.js";
import { CheckFailure } from "../commands.js";
import { reactionInfo } from "../utils/reactions.js";
import { REPEATS, WhenError, fmtRelative, fmtSpan, fmtWhen, nextOccurrence, parseSpan, parseWhen, zone } from "./events/when.js";
import { calendarFile } from "./events/ics.js";

const GOING = "✅", MAYBE = "🤔", NO = "❌";
const EMOJI = { [GOING]: "going", [MAYBE]: "maybe", [NO]: "no" };
const TZ_KEY = "events:timezone";
const SHOW_NAMES = 15;
const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const MAX_IMAGE = 8_000_000;
const BANNER_FIELDS = ["title", "when", "length", "location", "repeat", "image"];
const FIELDS = ["title", "when", "length", "description", "location", "repeat", "remind", "capacity", "channel", "image"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH_KEYS = Object.fromEntries([
  ...MONTHS.map((n, i) => [n.toLowerCase(), i + 1]),
  ...MONTHS.map((n, i) => [n.slice(0, 3).toLowerCase(), i + 1]),
]);

const log = (...a) => console.log(new Date().toISOString(), "events", ...a);
const nowS = () => Math.floor(Date.now() / 1000);
const V = (bot, key, dflt) => bot.config.get(`events.${key}`, dflt);
const shortId = (id) => String(id).slice(0, 12) + "…";

export class EventError extends Error {}

export function parseRemind(text) {
  const t = String(text).trim().toLowerCase();
  if (["", "none", "off", "no"].includes(t)) return [];
  const out = [];
  for (const part of t.split(/[,\s]+/).filter(Boolean)) {
    try {
      out.push(Math.max(1, Math.floor(parseSpan(part) / 60)));
    } catch (e) {
      if (e instanceof WhenError) throw new EventError(e.message);
      throw e;
    }
  }
  if (out.some((m) => m > 60 * 24 * 14)) throw new EventError("reminders can be at most 14 days before");
  return [...new Set(out)].sort((a, b) => b - a);
}

/** Every (start, end) of event that touches [start, end) (seconds). Repeating events are expanded forward. */
function occurrences(event, start, end, tz, limit = 100) {
  const length = event.ends_at - event.starts_at;
  const out = [];
  let s = event.starts_at;
  for (let i = 0; i < (event.repeat !== "none" ? limit : 1); i++) {
    if (s >= end) break;
    if (s + length > start) out.push([s, s + length]);
    if (event.repeat === "none") break;
    s = Math.floor(nextOccurrence(s * 1000, event.repeat, tz).getTime() / 1000);
  }
  return out;
}

// -- settings ------------------------------------------------------------------------------------------------------

export const tzName = (bot, guild) => bot.stores.settings.get(String(guild.id), TZ_KEY, "") || V(bot, "timezone", "UTC");
const zoneOrUtc = (name) => {
  try {
    return zone(name);
  } catch {
    return "UTC";
  }
};
const tzOf = (bot, guild) => zoneOrUtc(tzName(bot, guild));

const mayManage = (member) => {
  const p = member?.permissions;
  return !!(p?.has?.("ManageMessages") || p?.has?.("ManageGuild") || p?.has?.("Administrator"));
};
const mayCreate = (bot, member) => V(bot, "who_can_create", "staff") === "everyone" || mayManage(member);
const mayEdit = (member, event) => mayManage(member) || String(member?.id) === event.creator_id;

// -- the event post ------------------------------------------------------------------------------------------------

function namesOf(guild, ids) {
  if (!ids.length) return "-";
  const shown = ids.slice(0, SHOW_NAMES).map((uid) => (guild?.members?.resolve?.(uid) ? `<@${uid}>` : shortId(uid)));
  const more = ids.length - SHOW_NAMES;
  return shown.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

/** The event as an embed, used for the post, !event info and edits. */
export function renderEvent(bot, event, guild, att = null) {
  const tz = event.tz ? zoneOrUtc(event.tz) : tzOf(bot, guild);
  att ??= bot.stores.events.attendees(event);
  const badge = { live: " · 🔴 happening now", ended: " · ended", cancelled: " · ❌ cancelled" }[event.status] ?? "";
  let when = fmtWhen(event.starts_at * 1000, event.ends_at * 1000, tz);
  if (event.status === "scheduled") when += `\n${fmtRelative(event.starts_at * 1000)}`;
  else if (event.status === "live") when += `\nends ${fmtRelative(event.ends_at * 1000)}`;
  const fields = [["When", when, false]];
  if (event.location) fields.push(["Where", event.location, true]);
  if (event.repeat !== "none") fields.push(["Repeats", event.repeat, true]);
  const host = guild?.members?.resolve?.(event.creator_id);
  fields.push(["Host", host ? `<@${event.creator_id}>` : shortId(event.creator_id), true]);
  const cap = event.capacity ? `/${event.capacity}` : "";
  fields.push([`${GOING} Going (${att.going.length}${cap})`, namesOf(guild, att.going), false]);
  if (att.waitlist.length) fields.push([`⏳ Waitlist (${att.waitlist.length})`, namesOf(guild, att.waitlist), false]);
  fields.push([`${MAYBE} Maybe (${att.maybe.length})`, namesOf(guild, att.maybe), true]);
  fields.push([`${NO} Can't go (${att.no.length})`, String(att.no.length), true]);
  const tail = event.open ? ` · react ${GOING} going · ${MAYBE} maybe · ${NO} can't go` : "";
  const card = embed(`📅 ${event.title}${badge}`, event.description || "", { fields, footer: `Event #${event.id}${tail}` });
  card.timestamp = new Date(event.starts_at * 1000).toISOString(); // shown in each reader's own local time
  return card;
}

const imageDir = (bot) => join(bot.config.dataDir, "event-images");

function bannerFile(bot, event) {
  if (!event.image_path) return null;
  const path = join(imageDir(bot), event.image_path);
  return existsSync(path) ? { attachment: path, name: `event-${event.id}${path.slice(path.lastIndexOf("."))}` } : null;
}

function saveImage(bot, event, data, ext) {
  const folder = imageDir(bot);
  mkdirSync(folder, { recursive: true });
  for (const old of readdirSync(folder).filter((f) => f.startsWith(`${event.id}.`))) rmSync(join(folder, old), { force: true });
  writeFileSync(join(folder, `${event.id}.${ext}`), data);
  return bot.stores.events.update(event.id, { image_path: `${event.id}.${ext}` });
}

function dropImage(bot, event) {
  const folder = imageDir(bot);
  if (existsSync(folder)) for (const old of readdirSync(folder).filter((f) => f.startsWith(`${event.id}.`))) rmSync(join(folder, old), { force: true });
  return bot.stores.events.update(event.id, { image_path: "" });
}

/** The first picture attached to a command message, or null. */
async function imageFrom(message) {
  const attachments = message?.attachments?.values?.() ?? message?.attachments ?? [];
  for (const att of attachments) {
    const type = String(att.contentType ?? "").split(";")[0].toLowerCase();
    let ext = IMAGE_TYPES[type];
    if (!ext) {
      const name = String(att.name ?? att.filename ?? "").toLowerCase();
      ext = Object.values(IMAGE_TYPES).find((v) => name.endsWith(`.${v}`) || (v === "jpg" && name.endsWith(".jpeg")));
    }
    if (!ext) continue;
    if ((att.size ?? 0) > MAX_IMAGE) throw new EventError("that picture is too big (8 MB max)");
    return [await att.read(), ext];
  }
  return null;
}

/** `events.channel`: an exact name or id, else the first channel whose name contains it ("announcements" finds
 * "📣┊Announcements"). */
function defaultChannel(bot, guild, fallback = null) {
  const ref = String(V(bot, "channel", "announcements") ?? "").trim();
  if (!ref) return fallback;
  let found = bot.findChannel(guild, ref);
  if (!found) {
    const want = [...ref.toLowerCase()].filter((c) => /[a-z0-9]/.test(c)).join("");
    found = [...guild.channels.cache.values()].find((c) => want && [...String(c.name).toLowerCase()].filter((x) => /[a-z0-9]/.test(x)).join("").includes(want));
  }
  return found ?? fallback;
}

async function fetchMessage(channel, id) {
  if (!id) return null;
  try {
    if (channel.messages?.fetch) return await channel.messages.fetch(id);
    return channel.messages?.get?.(id) ?? null;
  } catch {
    return null;
  }
}

const unposted = (bot, event) => bot.stores.events.update(event.id, { message_id: null, image_message_id: null, footer_message_id: null });

/** Post the event with its reactions (edits the same message as people RSVP). */
async function post(bot, event, channel) {
  const card = renderEvent(bot, event, channel.guild);
  const file = bannerFile(bot, event);
  const msg = await channel.send(file ? { embeds: [card], files: [file] } : { embeds: [card] });
  const updated = bot.stores.events.update(event.id, { message_id: String(msg.id), image_message_id: null, footer_message_id: null, channel_id: String(channel.id) });
  for (const emoji of [GOING, MAYBE, NO]) await msg.react?.(emoji).catch(() => {});
  return updated;
}

/** Bring the event post up to date (edits it in place; reposts if it's gone). */
async function refresh(bot, event) {
  const guild = bot.client.guilds.cache.get(event.guild_id);
  const ch = guild?.channels?.resolve?.(event.channel_id);
  if (!ch) return;
  const body = await fetchMessage(ch, event.message_id);
  if (!body) {
    if (event.open) await post(bot, event, ch);
    return;
  }
  try {
    await body.edit({ embeds: [renderEvent(bot, event, guild)] });
  } catch (e) {
    log(`could not update event #${event.id}:`, e?.message ?? e);
  }
}

/** Batch a burst of RSVPs into one edit. */
function refreshSoon(bot, eventId, delay = 2.0) {
  bot.eventsPending ??= new Map();
  if (bot.eventsPending.has(eventId)) return;
  const timer = setTimeout(async () => {
    bot.eventsPending.delete(eventId);
    const e = bot.stores.events.get(eventId);
    if (e) await refresh(bot, e);
  }, delay * 1000);
  timer.unref?.();
  bot.eventsPending.set(eventId, timer);
}

// -- creating and changing -----------------------------------------------------------------------------------------

export async function createEvent(bot, guild, channel, host, { title, start, length, description = "", location = "", repeat = "none", remind = null, capacity = 0, image = null }) {
  title = String(title).trim().slice(0, 120);
  if (!title) throw new EventError("give the event a title");
  if (start.getTime() / 1000 < nowS() - 60) throw new EventError("that time has already passed");
  if (!(length >= 60 && length <= 14 * 86400)) throw new EventError("an event lasts between 1 minute and 14 days");
  if (!REPEATS.includes(repeat)) throw new EventError(`repeat must be one of: ${REPEATS.join(", ")}`);
  if (V(bot, "max_per_community", 200) <= bot.stores.events.upcoming(String(guild.id), 1000).length) throw new EventError("this community has too many upcoming events");
  if (remind === null || remind === undefined) {
    remind = (V(bot, "reminders", [60, 15]) ?? []).filter((m) => /^\d+$/.test(String(m).trim())).map((m) => Number(m));
  }
  const tz = tzName(bot, guild);
  let roleId = "";
  if (V(bot, "attendee_roles", false)) {
    try {
      const role = await guild.roles.create({ name: `🎟 ${title}`.slice(0, 90), reason: `event: ${title}` });
      roleId = String(role.id);
    } catch (e) {
      log("could not create an attendee role:", e?.message ?? e);
    }
  }
  let event = bot.stores.events.create(String(guild.id), String(channel.id), String(host.id), title, Math.trunc(start.getTime() / 1000), Math.trunc(start.getTime() / 1000) + length, {
    tz, description: String(description).slice(0, 2000), location: String(location).slice(0, 200), repeat,
    remind: [...remind], capacity: Math.max(0, Math.trunc(capacity)), roleId,
  });
  if (image !== null) event = saveImage(bot, event, image[0], image[1]);
  event = await post(bot, event, channel);
  bot.emitEvent(guild, "events", `Event #${event.id}: ${title}`, fmtWhen(event.starts_at * 1000, event.ends_at * 1000, tzOf(bot, guild)));
  return event;
}

/** Edit one thing about an event. field is one of FIELDS. */
export async function changeEvent(bot, guild, event, field, value) {
  const tz = zoneOrUtc(event.tz);
  value = String(value).trim();
  field = { name: "title", time: "when", start: "when", duration: "length", desc: "description", where: "location", place: "location", reminders: "remind", cap: "capacity", limit: "capacity", picture: "image" }[field.toLowerCase()] ?? field.toLowerCase();
  let changes;
  if (field === "title") {
    if (!value) throw new EventError("a title can't be empty");
    changes = { title: value.slice(0, 120) };
  } else if (field === "when") {
    let start;
    try {
      start = parseWhen(value, tz);
    } catch (e) {
      if (e instanceof WhenError) throw new EventError(e.message);
      throw e;
    }
    const length = event.ends_at - event.starts_at;
    changes = {
      starts_at: Math.trunc(start.getTime() / 1000), ends_at: Math.trunc(start.getTime() / 1000) + length,
      status: ["live", "ended"].includes(event.status) ? "scheduled" : event.status,
    };
  } else if (field === "length") {
    let secs;
    try {
      secs = parseSpan(value);
    } catch (e) {
      if (e instanceof WhenError) throw new EventError(e.message);
      throw e;
    }
    changes = { ends_at: event.starts_at + secs };
  } else if (field === "description") {
    changes = { description: value.toLowerCase() === "none" ? "" : value.slice(0, 2000) };
  } else if (field === "location") {
    changes = { location: value.toLowerCase() === "none" ? "" : value.slice(0, 200) };
  } else if (field === "repeat") {
    value = value.toLowerCase().replaceAll("every ", "").replaceAll("fortnightly", "biweekly").replaceAll("never", "none");
    value = { day: "daily", week: "weekly", month: "monthly", "2 weeks": "biweekly" }[value] ?? value;
    if (!REPEATS.includes(value)) throw new EventError(`repeat must be one of: ${REPEATS.join(", ")}`);
    changes = { repeat: value };
  } else if (field === "remind") {
    changes = { remind: parseRemind(value) };
  } else if (field === "capacity") {
    if (!/^\d+$/.test(value)) throw new EventError("capacity is a number (0 = no limit)");
    changes = { capacity: Number(value) };
  } else if (field === "channel") {
    const ch = bot.findChannel(guild, value);
    if (!ch) throw new EventError(`no channel called '${value}'`);
    await deletePost(bot, event);
    event = bot.stores.events.update(event.id, { channel_id: String(ch.id), message_id: null });
    return post(bot, event, ch);
  } else if (field === "image") {
    if (!["none", "default", "banner", "reset"].includes(value.toLowerCase())) throw new EventError("attach a picture to the command, or say `image none` to go back to the drawn banner");
    event = dropImage(bot, event);
    changes = {};
  } else {
    throw new EventError(`you can change: ${FIELDS.join(", ")}`);
  }
  event = bot.stores.events.update(event.id, changes);
  if (BANNER_FIELDS.includes(field) && event.open) {
    await deletePost(bot, event); // the picture shows these, so post afresh
    const ch = guild.channels.resolve(event.channel_id);
    if (ch) return post(bot, unposted(bot, event), ch);
  }
  await refresh(bot, event);
  return event;
}

async function deletePost(bot, event) {
  const guild = bot.client.guilds.cache.get(event.guild_id);
  const ch = guild?.channels?.resolve?.(event.channel_id);
  if (!ch) return;
  for (const mid of [event.message_id, event.image_message_id, event.footer_message_id]) {
    if (!mid) continue;
    try {
      await (await fetchMessage(ch, mid))?.delete?.();
    } catch {
      /* already gone */
    }
  }
}

async function setRsvp(bot, guild, event, userId, status) {
  bot.stores.events.rsvp(event.id, userId, status);
  const att = bot.stores.events.attendees(event);
  await syncRole(guild, event, att);
  refreshSoon(bot, event.id);
  return att;
}

// -- attendee roles ------------------------------------------------------------------------------------------------

async function syncRole(guild, event, att) {
  const role = event.role_id ? guild?.roles?.resolve?.(event.role_id) : null;
  if (!role) return;
  const want = new Set(att.going);
  for (const m of [...(role.members?.values?.() ?? [])]) {
    if (!want.has(String(m.id))) await m.roles?.remove?.(role, "no longer going").catch?.(() => {});
  }
  for (const uid of want) {
    const m = guild.members.resolve(uid);
    if (m && !m.roles?.cache?.has?.(role.id)) await m.roles?.add?.(role, `going to ${event.title}`).catch?.(() => {});
  }
}

async function dropRole(bot, guild, event, { delete: del }) {
  const role = event.role_id ? guild?.roles?.resolve?.(event.role_id) : null;
  if (!role) return;
  try {
    if (del) {
      await role.delete?.("event over");
      bot.stores.events.update(event.id, { role_id: "" });
    } else {
      await syncRole(guild, event, { going: [], waitlist: [], maybe: [], no: [] });
    }
  } catch {
    /* permissions */
  }
}

// -- the clock -----------------------------------------------------------------------------------------------------

const where = (event) => (event.location ? `\n📍 ${event.location}` : "");

async function dm(bot, guild, ids, text) {
  let sent = 0;
  for (const uid of [...new Set(ids)]) {
    const user = guild.members.resolve(uid) ?? (await bot.client.users.fetch(uid).catch(() => null));
    if (!user) continue;
    try {
      await user.send(text);
      sent++;
    } catch {
      /* closed DMs are normal */
    }
  }
  return sent;
}

async function announce(bot, guild, event, title, text) {
  const ch = guild.channels.resolve(event.channel_id);
  if (!ch) return;
  const tz = zoneOrUtc(event.tz);
  const card = embed(title, text, { footer: `Event #${event.id} · ${fmtWhen(event.starts_at * 1000, event.ends_at * 1000, tz)}` });
  card.timestamp = new Date(event.starts_at * 1000).toISOString();
  const file = bannerFile(bot, event);
  try {
    await ch.send(file ? { embeds: [card], files: [file] } : { embeds: [card] });
  } catch (e) {
    log("event announcement failed:", e?.message ?? e);
  }
}

async function remind(bot, guild, event, minutes) {
  const att = bot.stores.events.attendees(event);
  const when = fmtSpan(minutes * 60);
  const going = att.going.length;
  await announce(bot, guild, event, `⏰ ${event.title} starts in ${when}`,
    `${String(event.description ?? "").slice(0, 300)}${where(event)}\n\n${GOING} ${going} going` +
    (att.maybe.length ? ` · ${MAYBE} ${att.maybe.length} maybe` : "") + "\nReact on the event post to join.");
  if (V(bot, "dm_reminders", true)) {
    const tz = zoneOrUtc(event.tz);
    await dm(bot, guild, [...att.going, ...att.maybe],
      `⏰ Reminder: **${event.title}** in ${guild.name} starts in **${when}** (${fmtWhen(event.starts_at * 1000, event.ends_at * 1000, tz)}).${where(event)}`);
  }
  bot.emitEvent(guild, "events", `Reminder: ${event.title}`, `starts in ${when}`);
}

async function announceStart(bot, guild, event) {
  const att = bot.stores.events.attendees(event);
  await announce(bot, guild, event, `🔴 ${event.title} is starting now!`, `${String(event.description ?? "").slice(0, 300)}${where(event)}`);
  if (V(bot, "dm_reminders", true)) {
    await dm(bot, guild, [...att.going, ...att.maybe], `🔴 **${event.title}** in ${guild.name} is starting now!${where(event)}`);
  }
  bot.emitEvent(guild, "events", `Starting: ${event.title}`, "");
}

async function finish(bot, guild, event, now) {
  if (event.repeat === "none") {
    event = bot.stores.events.update(event.id, { status: "ended" });
    await refresh(bot, event);
    await dropRole(bot, guild, event, { delete: true });
    return;
  }
  // repeating: close this post as a record, then post the next one with fresh RSVPs
  const tz = zoneOrUtc(event.tz);
  await refresh(bot, bot.stores.events.update(event.id, { status: "ended" }));
  const length = event.ends_at - event.starts_at;
  let start = nextOccurrence(event.starts_at * 1000, event.repeat, tz);
  while (Math.floor(start.getTime() / 1000) + length <= now) start = nextOccurrence(start.getTime(), event.repeat, tz);
  bot.stores.events.clearRsvps(event.id);
  await dropRole(bot, guild, event, { delete: false });
  event = bot.stores.events.update(event.id, {
    status: "scheduled", starts_at: Math.floor(start.getTime() / 1000), ends_at: Math.floor(start.getTime() / 1000) + length,
    message_id: null, image_message_id: null, footer_message_id: null,
  });
  const ch = guild.channels.resolve(event.channel_id);
  if (ch) await post(bot, event, ch);
}

export async function cancelEvent(bot, guild, event, by, reason = "") {
  const att = bot.stores.events.attendees(event);
  event = bot.stores.events.update(event.id, { status: "cancelled" });
  await refresh(bot, event);
  await announce(bot, guild, event, `❌ ${event.title} is cancelled`, reason || "");
  await dm(bot, guild, [...att.going, ...att.waitlist, ...att.maybe],
    `❌ **${event.title}** in ${guild.name} has been cancelled` + (reason ? `: ${reason}` : "."));
  await dropRole(bot, guild, event, { delete: true });
  bot.emitEvent(guild, "events", `Event #${event.id} cancelled`, `${event.title} · by ${nameOf(by)}`);
  return event;
}

async function removeEvent(bot, guild, event) {
  await deletePost(bot, event);
  await dropImage(bot, event);
  await dropRole(bot, guild, event, { delete: true });
  bot.stores.events.delete(event.id);
}

async function tickOne(bot, event, now) {
  const guild = bot.client.guilds.cache.get(event.guild_id);
  if (!guild || !bot.serves(guild)) return;
  if (event.status === "scheduled") {
    for (const minutes of event.remind) {
      const at = event.starts_at - minutes * 60;
      // a reminder whose moment passed more than 10 minutes ago (the bot was off) is skipped
      if (at <= now && now < event.starts_at && now - at < 600 && bot.stores.events.markReminded(event.id, event.starts_at, minutes)) {
        await remind(bot, guild, event, minutes);
      }
    }
    if (event.starts_at <= now) {
      event = bot.stores.events.update(event.id, { status: "live" });
      if (now < event.ends_at) await announceStart(bot, guild, event);
      await refresh(bot, event);
    }
  }
  if (event.status === "live" && event.ends_at <= now) await finish(bot, guild, event, now);
}

export async function tick(bot, now = nowS()) {
  for (const event of bot.stores.events.openEvents()) {
    try {
      await tickOne(bot, event, now);
    } catch (e) {
      log(`event #${event.id} failed:`, e?.message ?? e);
    }
  }
}

// -- the month view ------------------------------------------------------------------------------------------------

async function monthSlots(bot, guild, year, month) {
  const tz = tzOf(bot, guild);
  const lo = Math.floor(Date.UTC(year, month - 1, 1) / 1000);
  const hi = Math.floor((month === 12 ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1)) / 1000);
  const events = bot.stores.events.between(String(guild.id), lo, hi);
  const occ = [];
  for (const e of events) for (const [s, en] of occurrences(e, lo, hi, tz)) occ.push([e, s, en]);
  occ.sort((a, b) => a[1] - b[1]);
  return occ;
}

function monthFor(which, today) {
  const w = String(which ?? "").trim().toLowerCase();
  if (["", "this", "now"].includes(w)) return [today.year, today.month];
  if (w === "next") return today.month === 12 ? [today.year + 1, 1] : [today.year, today.month + 1];
  if (["last", "prev", "previous"].includes(w)) return today.month === 1 ? [today.year - 1, 12] : [today.year, today.month - 1];
  const iso = /^(\d{4})-(\d{1,2})$/.exec(w);
  if (iso && Number(iso[2]) >= 1 && Number(iso[2]) <= 12) return [Number(iso[1]), Number(iso[2])];
  const parts = w.split(/\s+/);
  if (parts[0] in MONTH_KEYS) {
    const month = MONTH_KEYS[parts[0]];
    const year = parts[1] && /^\d+$/.test(parts[1]) ? Number(parts[1]) : month < today.month ? today.year + 1 : today.year;
    return [year, month];
  }
  throw new EventError("try `calendar`, `calendar next`, `calendar december` or `calendar 2027-01`");
}

// -- RSVP by reaction ----------------------------------------------------------------------------------------------

async function reacted(bot, reaction, user, added) {
  const r = reactionInfo(reaction, user);
  const status = EMOJI[r.emoji];
  if (!status || r.userId === String(bot.client.user?.id) || !r.guild) return;
  const event = bot.stores.events.byMessage(r.messageId);
  if (!event || !event.open) return;
  const guild = bot.client.guilds.cache.get(event.guild_id);
  if (!guild) return;
  if (added) {
    await setRsvp(bot, guild, event, r.userId, status);
  } else {
    // taking a reaction back only clears the answer if it's still the current one
    const current = bot.stores.events.attendees(event).statusOf(r.userId);
    if (current === status || (status === "going" && current === "waitlist")) await setRsvp(bot, guild, event, r.userId, null);
  }
}

// -- commands ------------------------------------------------------------------------------------------------------

async function get(bot, ctx, eventId) {
  const event = bot.stores.events.get(eventId);
  if (!event || event.guild_id !== String(ctx.guild.id)) {
    await ctx.send(fail(`No event #${eventId} here. \`${ctx.prefix}event list\` shows them.`));
    return null;
  }
  return event;
}

async function list(ctx) {
  const bot = ctx.bot;
  const rows = bot.stores.events.upcoming(String(ctx.guild.id), 15);
  if (!rows.length) return ctx.send(`📅 Nothing on the calendar. \`${ctx.prefix}event create\` to add something.`);
  const counts = bot.stores.events.counts(rows.map((e) => e.id));
  const tz = tzOf(bot, ctx.guild);
  const lines = rows.map((e) => {
    const live = e.status === "live" ? "🔴 " : "";
    const rep = e.repeat !== "none" ? " 🔁" : "";
    return `\`#${e.id}\` ${live}**${e.title}**${rep}\n${fmtWhen(e.starts_at * 1000, e.ends_at * 1000, tz)} · ${e.status === "scheduled" ? fmtRelative(e.starts_at * 1000) : "now"} · ${GOING} ${counts[e.id].going}`;
  });
  await ctx.send({ embed: embed("📅 Upcoming events", lines.join("\n\n"), { footer: `${ctx.prefix}event info <id> · ${ctx.prefix}calendar for the month` }) });
}

async function createCommand(ctx, spec = "") {
  const bot = ctx.bot;
  if (!mayCreate(bot, ctx.member ?? ctx.author)) return ctx.send(fail("Only staff can create events here."));
  const parts = String(spec).split("|").map((p) => p.trim());
  if (parts.length < 2 || !parts[0] || !parts[1]) {
    return ctx.send(`📅 **Create an event**\n\`${ctx.prefix}event create Title | when | length | description\`\n` +
      `e.g. \`${ctx.prefix}event create Game night | friday 8pm | 2h | Bring snacks\`\n` +
      "When: `friday 8pm`, `tomorrow 18:30`, `nov 20 7pm`, `2026-11-20 20:00`, `in 2h`. " +
      `Times are in **${tzName(bot, ctx.guild)}**.\n` +
      "Attach a picture to use it instead of the drawn banner. " +
      `Then: \`${ctx.prefix}event edit <id> location|repeat|remind|capacity <value>\``);
  }
  const [title, when, lengthPart] = parts;
  const desc = parts.length > 3 ? parts.slice(3).join(" | ") : "";
  const tz = tzOf(bot, ctx.guild);
  let start, secs;
  try {
    start = parseWhen(when, tz);
    secs = lengthPart ? parseSpan(lengthPart) : Number(V(bot, "default_minutes", 60)) * 60;
  } catch (e) {
    if (e instanceof WhenError) return ctx.send(fail(e.message));
    throw e;
  }
  const channel = defaultChannel(bot, ctx.guild, ctx.channel);
  try {
    const image = await imageFrom(ctx.message);
    const event = await createEvent(bot, ctx.guild, channel, ctx.member ?? ctx.author, { title, start, length: secs, description: desc, image });
    const where = String(channel.id) === String(ctx.channel.id) ? "" : ` in #${channel.name}`;
    await ctx.send(ok(`Event #${event.id} **${event.title}** is on the calendar${where}: ${fmtWhen(event.starts_at * 1000, event.ends_at * 1000, tz)} (${fmtRelative(event.starts_at * 1000)}).`));
  } catch (e) {
    if (e instanceof EventError) return ctx.send(fail(e.message));
    throw e;
  }
}

async function info(ctx, eventId) {
  const event = await get(ctx.bot, ctx, eventId);
  if (!event) return;
  const card = renderEvent(ctx.bot, event, ctx.guild);
  if (event.open && event.channel_id !== String(ctx.channel.id)) {
    const ch = ctx.guild.channels.resolve(event.channel_id);
    card.footer = { text: `Event #${event.id} · RSVP on the post in #${ch ? ch.name : "?"} or with ${ctx.prefix}event rsvp ${event.id} going` };
  }
  await ctx.send({ embed: card });
}

async function edit(ctx, eventId, field = "", value = "") {
  const bot = ctx.bot;
  let event = await get(bot, ctx, eventId);
  if (!event) return;
  if (!mayEdit(ctx.member ?? ctx.author, event)) return ctx.send(fail("Only the host or staff can change this event."));
  if (["image", "picture", "banner"].includes(String(field).toLowerCase()) && !value) {
    let pic;
    try {
      pic = await imageFrom(ctx.message);
    } catch (e) {
      if (e instanceof EventError) return ctx.send(fail(e.message));
      throw e;
    }
    if (!pic) return ctx.send(fail("Attach a picture to that message, or use `image none` for the drawn banner."));
    event = saveImage(bot, event, pic[0], pic[1]);
    event = await changeEvent(bot, ctx.guild, event, "repeat", event.repeat); // reposts with the new picture
    return ctx.send(ok(`New picture for event #${event.id}.`));
  }
  if (!field || (!value && !["description", "location"].includes(String(field).toLowerCase()))) {
    return ctx.send(`\`${ctx.prefix}event edit ${eventId} <field> <value>\` · fields: ${FIELDS.join(", ")}\n` +
      "e.g. `location Voice lounge`, `repeat weekly`, `remind 1h, 10m`, `capacity 8`");
  }
  try {
    event = await changeEvent(bot, ctx.guild, event, field, value || "none");
  } catch (e) {
    if (e instanceof EventError) return ctx.send(fail(e.message));
    throw e;
  }
  await ctx.send(ok(`Updated event #${event.id}.`));
}

async function rsvp(ctx, eventId, answer = "going") {
  const event = await get(ctx.bot, ctx, eventId);
  if (!event) return;
  if (!event.open) return ctx.send(fail("That event is over."));
  const a = String(answer).toLowerCase();
  const status = { yes: "going", y: "going", going: "going", maybe: "maybe", no: "no", n: "no", leave: null, clear: null, none: null }[a];
  if (status === undefined) return ctx.send(fail("Answer going, maybe, no or leave."));
  const att = await setRsvp(ctx.bot, ctx.guild, event, String(ctx.author.id), status);
  const now = att.statusOf(String(ctx.author.id));
  const text = { going: "You're going", waitlist: "It's full, so you're on the waitlist", maybe: "Marked maybe", no: "Marked can't go", null: "Your RSVP is cleared" }[String(now)];
  await ctx.send(ok(`${text} for **${event.title}**.`));
}

async function who(ctx, eventId) {
  const event = await get(ctx.bot, ctx, eventId);
  if (!event) return;
  const att = ctx.bot.stores.events.attendees(event);
  const names = (ids) => ids.map((u) => (ctx.guild.members.resolve(u) ? `<@${u}>` : u.slice(0, 16))).join("\n") || "-";
  const fields = [[`${GOING} Going (${att.going.length})`, names(att.going), true]];
  if (att.waitlist.length) fields.push([`⏳ Waitlist (${att.waitlist.length})`, names(att.waitlist), true]);
  fields.push([`${MAYBE} Maybe (${att.maybe.length})`, names(att.maybe), true]);
  fields.push([`${NO} Can't go (${att.no.length})`, names(att.no), true]);
  await ctx.send({ embed: embed(`Who's coming to ${event.title}`, "", { fields }) });
}

async function cancel(ctx, eventId, reason = "") {
  const event = await get(ctx.bot, ctx, eventId);
  if (!event) return;
  if (!mayEdit(ctx.member ?? ctx.author, event)) return ctx.send(fail("Only the host or staff can cancel this event."));
  if (!event.open) return ctx.send(fail("That event is already over."));
  await cancelEvent(ctx.bot, ctx.guild, event, ctx.member ?? ctx.author, reason);
  if (event.channel_id !== String(ctx.channel.id)) await ctx.send(ok(`Cancelled **${event.title}**.`));
}

async function remove(ctx, eventId) {
  const event = await get(ctx.bot, ctx, eventId);
  if (!event) return;
  if (!mayManage(ctx.member ?? ctx.author)) return ctx.send(fail("Only staff can delete events."));
  await removeEvent(ctx.bot, ctx.guild, event);
  await ctx.send(ok(`Deleted event #${event.id} **${event.title}**.`));
}

async function repost(ctx, eventId) {
  const event = await get(ctx.bot, ctx, eventId);
  if (!event) return;
  if (!mayEdit(ctx.member ?? ctx.author, event)) return ctx.send(fail("Only the host or staff can do that."));
  if (!event.open) return ctx.send(fail("That event is over."));
  await deletePost(ctx.bot, event);
  await post(ctx.bot, unposted(ctx.bot, event), ctx.channel);
}

async function ics(ctx, eventId) {
  const event = await get(ctx.bot, ctx, eventId);
  if (!event) return;
  const data = calendarFile([event], { name: event.title, community: ctx.guild.name });
  await ctx.send({ content: `📎 Add **${event.title}** to your calendar:`, files: [{ attachment: data, name: `event-${event.id}.ics` }] });
}

async function timezone(ctx, name = "") {
  const bot = ctx.bot;
  if (!String(name).trim()) {
    return ctx.send(`🕓 Event times are in **${tzName(bot, ctx.guild)}**. Change with \`${ctx.prefix}event timezone Europe/London\`.`);
  }
  if (!mayManage(ctx.member ?? ctx.author)) return ctx.send(fail("Only staff can change the time zone."));
  let tz;
  try {
    tz = zone(name);
  } catch (e) {
    if (e instanceof WhenError) return ctx.send(fail(e.message));
    throw e;
  }
  bot.stores.settings.set(String(ctx.guild.id), TZ_KEY, tz);
  const now = new Date();
  const clock = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  await ctx.send(ok(`Event times are now in **${tz}** (it's ${clock} there). Existing events keep their time.`));
}

async function calendar(ctx, which = "") {
  const bot = ctx.bot;
  if (["ics", "file", "export"].includes(String(which).trim().toLowerCase())) {
    const rows = bot.stores.events.upcoming(String(ctx.guild.id), 500);
    if (!rows.length) return ctx.send("📅 Nothing on the calendar yet.");
    const data = calendarFile(rows, { name: `${ctx.guild.name} events`, community: ctx.guild.name });
    return ctx.send({ content: `📎 ${rows.length} upcoming event(s). Import this file into your calendar app:`, files: [{ attachment: data, name: "events.ics" }] });
  }
  const tz = tzOf(bot, ctx.guild);
  const nowP = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const today = { year: Number(nowP.find((p) => p.type === "year").value), month: Number(nowP.find((p) => p.type === "month").value) };
  let year, month;
  try {
    [year, month] = monthFor(which, today);
  } catch (e) {
    if (e instanceof EventError) return ctx.send(fail(e.message));
    throw e;
  }
  const occ = await monthSlots(bot, ctx.guild, year, month);
  const lines = occ.slice(0, 12).map(([e, s, en]) => `\`#${e.id}\` **${e.title}** · ${fmtWhen(s * 1000, en * 1000, tz)}`);
  if (occ.length > 12) lines.push(`…and ${occ.length - 12} more`);
  await ctx.send({ embed: embed(`📅 ${MONTHS[month - 1]} ${year}`, lines.join("\n") || "Nothing scheduled this month.", { footer: `${ctx.guild.name} · times in ${tz}`, timestamp: true }) });
}

export default {
  name: "events",
  check(ctx) {
    if (!ctx.guild) throw new CheckFailure("Events work inside a community.");
  },
  setup(bot, state) {
    state.timer = setInterval(() => tick(bot).catch(() => {}), 20_000);
    state.timer.unref?.();
  },
  teardown(bot, state) {
    clearInterval(state.timer);
    for (const t of bot.eventsPending?.values?.() ?? []) clearTimeout(t);
    bot.eventsPending?.clear?.();
  },
  events: {
    messageReactionAdd: (bot, reaction, user) => reacted(bot, reaction, user, true),
    messageReactionRemove: (bot, reaction, user) => reacted(bot, reaction, user, false),
  },
  commands: [
    {
      name: "event", aliases: ["events", "ev"],
      help: "Upcoming events. Subcommands: create, list, info, edit, rsvp, who, cancel, delete, repost, ics, timezone.",
      run: list,
      subcommands: [
        { name: "create", aliases: ["new", "add", "schedule"], help: "`event create Game night | friday 8pm | 2h | Bring snacks` (length and description are optional).", args: ["spec:rest?"], run: createCommand },
        { name: "list", aliases: ["upcoming", "ls"], help: "The next events.", run: list },
        { name: "info", aliases: ["show", "view"], help: "One event's details and who's coming.", args: ["event_id:int"], run: info },
        { name: "edit", aliases: ["set", "change"], help: "`event edit 3 when saturday 7pm` · title when length description location repeat remind capacity channel image", args: ["event_id:int", "field?", "value:rest?"], run: edit },
        { name: "rsvp", aliases: ["join", "going"], help: "`event rsvp 3 going|maybe|no|leave`", args: ["event_id:int", "answer?"], run: rsvp },
        { name: "leave", hidden: true, help: "Leave an event.", args: ["event_id:int"], run: (ctx, id) => rsvp(ctx, id, "leave") },
        { name: "who", aliases: ["attendees", "rsvps"], help: "Everyone who answered.", args: ["event_id:int"], run: who },
        { name: "cancel", help: "Cancel an event (the post stays, marked cancelled, and attendees are told).", args: ["event_id:int", "reason:rest?"], run: cancel },
        { name: "delete", aliases: ["remove", "rm"], help: "Delete an event and its post for good.", args: ["event_id:int"], run: remove },
        { name: "repost", aliases: ["bump"], help: "Post the event again here (RSVPs carry over) and remove the old post.", args: ["event_id:int"], run: repost },
        { name: "ics", aliases: ["export", "file"], help: "A calendar file for one event (opens in Google, Apple or Outlook calendars).", args: ["event_id:int"], run: ics },
        { name: "timezone", aliases: ["tz"], help: "Show or set the time zone events are typed and shown in (e.g. America/New_York).", args: ["name:rest?"], run: timezone },
      ],
    },
    {
      name: "calendar", aliases: ["cal"],
      help: "This month's events. `calendar next`, `calendar december`, `calendar 2027-01`, `calendar ics`.",
      args: ["which:rest?"], run: calendar,
    },
  ],
};
