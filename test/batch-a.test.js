import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, ALICE } from "./fake.js";

async function started(yaml) {
  const t = setup(yaml);
  await t.bot.applySettings();
  return t;
}

test("role menus give and take roles on reactions", async () => {
  const t = await started();
  t.people.mod.permissions.has = (p) => p === "ManageRoles";
  const r = await t.say("mod", "!rolemenu create Pick | 🎮=Gamer 🎨=Fine_Art");
  assert.match(r.join("\n"), /Pick\nReact to get a role:\n🎮  \*\*Gamer\*\*\n🎨  \*\*Fine Art\*\*[\s\S]*✅ Menu #1 is live\./);
  assert.deepEqual(t.reacts, ["🎮", "🎨"]);
  await t.react("alice", "msg1", "🎮");
  assert.ok(t.people.alice.roles.cache.has("role-Gamer"));
  assert.deepEqual(await t.say("alice", "!rolemenu list"), ["`#1` Pick"]);
});

test("giveaways: enter with 🎉 and win", async () => {
  const t = await started();
  t.people.mod.permissions.has = (p) => p === "ManageMessages";
  const r = await t.say("mod", "!giveaway start 1h 1 A cake");
  assert.match(r[0], /🎁 A cake\nReact with 🎉 to enter!\nEnds in \*\*1h\*\* · 1 winner\(s\)/);
  await t.react("alice", "msg1", "🎉");
  assert.deepEqual(t.bot.stores.giveaways.entries(1), [ALICE]);
  assert.deepEqual(await t.say("mod", "!giveaway end 1"), [`🎉 Congratulations <@${ALICE}>! You won **A cake**.`]);
  assert.deepEqual(await t.say("mod", "!giveaway end 1"), ["❌ No running giveaway with that id."]);
});

test("tickets: open, log, close with a transcript", async () => {
  const t = await started();
  const r = await t.say("alice", "!ticket open Help me");
  assert.match(r.join("\n"), /Ticket #1\n<@npub1alice> opened: \*\*Help me\*\*[\s\S]*✅ Ticket #1 created: #ticket-0001/);
  const ch = t.guild.channels.resolve("chan-ticket-0001");
  await t.bot.onMessage({ content: "my thing broke", author: t.people.alice.user, member: t.people.alice, guild: t.guild, channel: ch });
  assert.equal(t.bot.stores.tickets.transcript(1).length, 1);
  await t.bot.onMessage({ content: "!ticket close", author: t.people.alice.user, member: t.people.alice, guild: t.guild, channel: ch });
  assert.match(JSON.stringify(t.sent.at(-1)), /Ticket #1 closed\. 2 message\(s\) were saved\./);
});
