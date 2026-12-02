import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, ALICE } from "./fake.js";

async function started(yaml) {
  const t = setup(yaml);
  await t.bot.applySettings();
  return t;
}

test("limits: a command limited to a role", async () => {
  const t = await started();
  t.guild.roles.cache.set("r-vip", { id: "r-vip", name: "VIP" });
  t.people.mod.permissions.has = (p) => p === "ManageGuild";
  assert.deepEqual(await t.say("mod", "!limit ping VIP"), ["✅ `ping` is now limited to VIP. Admins and the owner can always use it."]);
  assert.deepEqual(await t.say("alice", "!ping"), ["❌ `ping` is limited to: VIP."]);
  t.people.alice.roles.cache.set("r-vip", {});
  assert.deepEqual(await t.say("alice", "!ping"), ["🏓 pong"]);
  assert.deepEqual(await t.say("mod", "!limit economy VIP"), ["✅ `Economy` is now limited to VIP. Admins and the owner can always use it."]);
  t.people.alice.roles.cache.clear();
  assert.deepEqual(await t.say("alice", "!balance"), ["❌ `economy` is limited to: VIP."]);
  assert.deepEqual(await t.say("mod", "!limit clear ping"), ["✅ `ping` is open to everyone again."]);
  assert.match((await t.say("mod", "!limits"))[0], /Command limits \(1\)[\s\S]*`Economy`: VIP/);
});

test("appeals: a banned member appeals by DM and a vote lifts the ban", async () => {
  const t = await started("appeals:\n  channel: general\n  votes_needed: 1\n  questions: [\"Why?\"]\n");
  let unbanned = null;
  t.guild.bans.fetch = async () => new Map([[ALICE, { user: { id: ALICE } }]]);
  t.guild.bans.remove = async (id) => (unbanned = id);
  const dm = [];
  const dmChannel = { id: "dm1", send: async (p) => dm.push(typeof p === "string" ? p : p.content) };
  const say = (content) => t.bot.onMessage({ content, author: t.people.alice.user, member: null, guild: null, channel: dmChannel });
  await say("!appeal");
  assert.match(dm.at(-1), /You were banned from Test\.[\s\S]*\*\*1\/1\*\* Why\?/);
  await say("It was a misunderstanding, sorry.");
  assert.match(dm.at(-1), /Sent\. Appeal #1 is with the moderators/);
  assert.match(JSON.stringify(t.sent.at(-1)), /Ban appeal #1[\s\S]*misunderstanding/);
  t.people.mod.permissions.has = (p) => p === "BanMembers";
  const r = await t.say("mod", "!appealvote 1 yes");
  assert.match(r.join("\n"), /Appeal #1 approved\. The ban is lifted \(1 for, 0 against\)/);
  assert.equal(unbanned, ALICE);
});
