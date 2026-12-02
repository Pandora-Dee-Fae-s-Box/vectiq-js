import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setup, ALICE } from "./fake.js";
import { parseWhen, parseSpan, fmtWhen, fmtRelative, fmtSpan, nextOccurrence } from "../src/modules/events/when.js";
import { tick } from "../src/modules/events.js";

const YAML = "events:\n  timezone: UTC\n  channel: general\n  reminders: [60, 15]\n  default_minutes: 60\n  who_can_create: staff\n  dm_reminders: true\n";

async function started(extra = "") {
  const t = setup(YAML + extra);
  t.bot.module("events").ported = true;
  await t.bot.applySettings();
  t.people.mod.permissions.has = (p) => p === "ManageMessages";
  return t;
}
const text = (r) => r.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join("\n");
const now = () => Math.floor(Date.now() / 1000);

test("events: reading times people type", () => {
  assert.equal(parseWhen("2027-01-20 20:00", "UTC").getTime(), Date.UTC(2027, 0, 20, 20));
  assert.equal(parseWhen("tomorrow 8pm", "UTC", Date.UTC(2027, 0, 20, 10)).getTime(), Date.UTC(2027, 0, 21, 20));
  assert.equal(parseWhen("in 2h", "UTC", Date.UTC(2027, 0, 20, 10)).getTime(), Date.UTC(2027, 0, 20, 12));
  assert.equal(parseWhen("nov 20 7pm", "UTC", Date.UTC(2027, 0, 1, 10)).getTime(), Date.UTC(2027, 10, 20, 19));
  assert.equal(parseWhen("friday 8pm", "UTC", Date.UTC(2027, 0, 20, 10)).getTime(), Date.UTC(2027, 0, 22, 20));
  assert.equal(parseWhen("2027-03-14 02:30", "America/New_York").getTime(), Date.UTC(2027, 2, 14, 7, 30)); // DST gap
  assert.throws(() => parseWhen("funday", "UTC"), /I don't understand 'funday'/);
  assert.throws(() => parseWhen("2027-02-30", "UTC"), /isn't a real date/);
  assert.equal(parseSpan("1h30m"), 5400);
  assert.equal(parseSpan("45"), 2700);
  assert.equal(parseSpan("1.5 hours"), 5400);
  assert.throws(() => parseSpan("2 elephants"), /unknown unit/);
  assert.equal(fmtSpan(7200), "2h");
  assert.equal(fmtSpan(5400), "1h 30m");
  assert.equal(fmtWhen(Date.UTC(2027, 0, 20, 20), Date.UTC(2027, 0, 20, 22), "UTC"), "Wed, Jan 20 · 8:00 PM – 10:00 PM UTC");
  assert.match(fmtWhen(Date.UTC(2027, 0, 20, 20), Date.UTC(2027, 0, 21, 1), "UTC"), /– Thu, Jan 21 · 1:00 AM/);
  assert.equal(fmtRelative(Date.UTC(2027, 0, 23), Date.UTC(2027, 0, 20)), "in 3 days");
  assert.equal(fmtRelative(Date.UTC(2027, 0, 20), Date.UTC(2027, 0, 23)), "3 days ago");
  assert.equal(nextOccurrence(Date.UTC(2027, 0, 31, 20), "monthly", "UTC").toISOString(), "2027-02-28T20:00:00.000Z");
});

test("events: create, list, info and the permission wording", async () => {
  const t = await started();
  assert.match(text(await t.say("alice", "!event create Game night | tomorrow 8pm | 2h | Bring snacks")), /Only staff can create events here/);
  assert.match(text(await t.say("mod", "!event create Game night")), /📅 \*\*Create an event\*\*/);
  assert.match(text(await t.say("mod", "!event create Too old | 2020-01-01 10:00")), /that time has already passed/);
  const reply = text(await t.say("mod", "!event create Game night | tomorrow 8pm | 2h | Bring snacks"));
  assert.match(reply, /Event #1 \*\*Game night\*\* is on the calendar: .+ \(in /);
  const e = t.bot.stores.events.get(1);
  assert.equal(e.title, "Game night");
  assert.equal(e.description, "Bring snacks");
  assert.equal(e.ends_at - e.starts_at, 7200);
  assert.deepEqual(e.remind, [60, 15]);
  assert.ok(e.message_id, "the event was posted");
  assert.match(text(await t.say("alice", "!event list")), /📅 Upcoming events[\s\S]*#1[\s\S]*Game night/);
  assert.match(text(await t.say("alice", "!event info 1")), /When: [\s\S]*Going \(0\)/);
  assert.match(text(await t.say("alice", "!event info 99")), /No event #99 here/);
});

test("events: RSVPs, capacity and the waitlist", async () => {
  const t = await started();
  await t.say("mod", "!event create Game night | 2027-01-20 20:00 | 2h");
  assert.match(text(await t.say("alice", "!event rsvp 1 going")), /✅ You're going for \*\*Game night\*\*\./);
  assert.match(text(await t.say("mod", "!event edit 1 capacity 1")), /Updated event #1/);
  assert.match(text(await t.say("mod", "!event rsvp 1 maybe")), /Marked maybe/);
  assert.match(text(await t.say("mod", "!event rsvp 1 going")), /It's full, so you're on the waitlist/);
  assert.match(text(await t.say("alice", "!event who 1")), /Going \(1\)[\s\S]*Waitlist \(1\)/);
  assert.match(text(await t.say("mod", "!event rsvp 1 leave")), /Your RSVP is cleared/);
  assert.match(text(await t.say("alice", "!event rsvp 1 banana")), /Answer going, maybe, no or leave/);
  assert.equal(t.bot.stores.events.attendees(t.bot.stores.events.get(1)).going.length, 1);
});

test("events: reacting ✅ going and taking it back", async () => {
  const t = await started();
  await t.say("mod", "!event create Game night | 2027-01-20 20:00 | 2h");
  const id = t.bot.stores.events.get(1).message_id;
  await t.react("alice", id, "✅");
  assert.deepEqual(t.bot.stores.events.attendees(t.bot.stores.events.get(1)).going, [ALICE]);
  await t.react("alice", id, "✅", false);
  assert.deepEqual(t.bot.stores.events.attendees(t.bot.stores.events.get(1)).going, []);
});

test("events: reminders are sent once, then the event goes live and ends", async () => {
  const t = await started();
  await t.say("mod", "!event create Game night | 2027-01-20 20:00 | 2h");
  const at = now();
  t.bot.stores.events.update(1, { starts_at: at + 900, ends_at: at + 8100 });
  await t.say("alice", "!event rsvp 1 going");
  const dms = [];
  t.people.alice.send = async (x) => dms.push(x);
  const before = t.sent.length;
  await tick(t.bot, at);
  const titles = t.sent.slice(before).map((p) => p?.embeds?.[0]?.title ?? "");
  assert.ok(titles.some((x) => x.includes("⏰ Game night starts in 15m")), titles.join(" | "));
  assert.ok(dms.some((x) => String(x).includes("starts in **15m**")));
  const twice = t.sent.length;
  await tick(t.bot, at);
  assert.equal(t.sent.length, twice, "a reminder is never sent twice");

  t.bot.stores.events.update(1, { starts_at: at - 10, ends_at: at + 3600 });
  await tick(t.bot, at);
  assert.equal(t.bot.stores.events.get(1).status, "live");
  assert.ok(t.sent.slice(twice).some((p) => String(p?.embeds?.[0]?.title).includes("is starting now!")));
  await tick(t.bot, at + 4000);
  assert.equal(t.bot.stores.events.get(1).status, "ended");
  assert.match(text(await t.say("alice", "!event rsvp 1 going")), /That event is over/);
});

test("events: a repeating event rolls over with fresh RSVPs", async () => {
  const t = await started();
  await t.say("mod", "!event create Weekly | 2027-01-20 20:00 | 1h");
  await t.say("mod", "!event edit 1 repeat weekly");
  const at = now();
  t.bot.stores.events.update(1, { starts_at: at - 7200, ends_at: at - 3600 });
  await t.say("alice", "!event rsvp 1 going");
  await tick(t.bot, at);
  const e = t.bot.stores.events.get(1);
  assert.equal(e.status, "scheduled");
  assert.equal(e.starts_at, Math.floor(nextOccurrence((at - 7200) * 1000, "weekly", "UTC").getTime() / 1000));
  assert.equal(t.bot.stores.events.attendees(e).going.length, 0);
  assert.match(text(await t.say("alice", "!event list")), /🔁/);
});

test("events: editing, the month view and calendar files", async () => {
  const t = await started();
  await t.say("mod", "!event create Game night | 2027-01-20 20:00 | 2h");
  assert.match(text(await t.say("mod", "!event edit 1 location Voice lounge")), /Updated event #1/);
  assert.match(text(await t.say("mod", "!event edit 1 capacity x")), /capacity is a number/);
  assert.match(text(await t.say("mod", "!event edit 1 repeat fortnightly")), /Updated event #1/);
  assert.match(text(await t.say("mod", "!event edit 1 remind 1h, 10m")), /Updated event #1/);
  assert.equal(t.bot.stores.events.get(1).repeat, "biweekly");
  assert.deepEqual(t.bot.stores.events.get(1).remind, [60, 10]);
  assert.match(text(await t.say("mod", "!event edit 1 nope x")), /you can change: title, when, length/);
  assert.match(text(await t.say("alice", "!event edit 1 title Nope")), /Only the host or staff/);

  assert.match(text(await t.say("alice", "!calendar 2027-01")), /📅 January 2027[\s\S]*Game night/);
  assert.match(text(await t.say("alice", "!calendar 2026-12")), /Nothing scheduled this month/);
  assert.match(text(await t.say("alice", "!calendar nope")), /try `calendar`/);
  await t.say("alice", "!calendar ics");
  const payload = t.sent.at(-1);
  assert.ok(payload.files?.length, "an .ics file is attached");
  const ics = payload.files[0].attachment.toString();
  assert.match(ics, /BEGIN:VCALENDAR[\s\S]*SUMMARY:Game night[\s\S]*RRULE:FREQ=WEEKLY;INTERVAL=2/);
  assert.match(ics, /TRIGGER:-PT60M/);
});

test("events: a picture attached to the command is kept and posted", async () => {
  const t = await started();
  const attachments = new Map([["a1", { contentType: "image/png", name: "flyer.png", size: 12, read: async () => Buffer.from("png") }]]);
  await t.bot.onMessage({ content: "!event create Party | 2027-01-20 20:00 | 2h", author: t.people.mod.user, member: t.people.mod, guild: t.guild, channel: t.channel, attachments, delete: async () => {} });
  const e = t.bot.stores.events.get(1);
  assert.equal(e.image_path, "1.png");
  assert.ok(existsSync(join(t.config.dataDir, "event-images", "1.png")));
  const posted = t.sent.find((p) => p.files?.length);
  assert.ok(posted && posted.files[0].attachment.endsWith("1.png"), "the picture is posted with the event");
});

test("events: the time zone and cancelling", async () => {
  const t = await started();
  assert.match(text(await t.say("alice", "!event timezone")), /Event times are in \*\*UTC\*\*/);
  assert.match(text(await t.say("alice", "!event timezone America/New_York")), /Only staff/);
  assert.match(text(await t.say("mod", "!event timezone America/New_York")), /now in \*\*America\/New_York\*\*/);
  assert.equal(t.bot.stores.settings.get("guild1", "events:timezone"), "America/New_York");
  assert.match(text(await t.say("mod", "!event timezone Mars/Phobos")), /unknown time zone/);

  await t.say("mod", "!event create Game night | 2027-01-20 20:00 | 2h");
  await t.say("alice", "!event rsvp 1 going");
  assert.match(text(await t.say("alice", "!event cancel 1 rain")), /Only the host or staff can cancel this event/);
  const dms = [];
  t.people.alice.send = async (x) => dms.push(x);
  const before = t.sent.length;
  await t.say("mod", "!event cancel 1 rain");
  assert.equal(t.bot.stores.events.get(1).status, "cancelled");
  assert.ok(t.sent.slice(before).some((p) => String(p?.embeds?.[0]?.title).includes("❌ Game night is cancelled")));
  assert.ok(dms.some((x) => String(x).includes("has been cancelled: rain")));
  assert.match(text(await t.say("alice", "!event delete 1")), /Only staff can delete events/);
  assert.match(text(await t.say("mod", "!event delete 1")), /Deleted event #1 \*\*Game night\*\*/);
  assert.equal(t.bot.stores.events.get(1), null);
});
