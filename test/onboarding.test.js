import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./fake.js";

async function started(yaml) {
  const t = setup(yaml);
  t.bot.module("onboarding").ported = true;
  await t.bot.applySettings();
  return t;
}

const titleOf = (m) => m.payload?.embeds?.[0]?.title;
const find = (t, title) => t.messages.find((m) => titleOf(m) === title);
const textOf = (p) => JSON.stringify(p);

test("onboarding: rules, role menu and the tour, in order", async () => {
  const t = await started(`onboarding:
  steps: [rules, pick_roles, tutorial]
  required: true
  rules: ["Be kind."]
  role_menu:
    "🎮": Gamer
  tutorial: ["Say hi."]
  prompt: "Pick a role"
  done_message: "{mention} you're all set. Enjoy {community}!"
`);
  t.people.mod.permissions.has = (p) => p === "ManageGuild";
  const dms = [];
  t.people.alice.send = async (p) => dms.push(p);

  // The owner command posts the role menu from config.yaml.
  await t.say("mod", "!onboarding");
  const menu = find(t, "Pick your interests");
  assert.ok(menu, "role menu posted");
  assert.match(textOf(menu.payload), /Pick a role/);
  assert.ok(t.reacts.includes("🎮"), "menu got its reaction");
  assert.match(textOf(t.sent.at(-1)), /"name":"Started","value":"0"[\s\S]*"name":"Completed","value":"0"/);

  // A new member is asked to read the rules first.
  await t.bot.dispatchEvent("guildMemberAdd", t.people.alice);
  const rules = find(t, "Community rules");
  assert.ok(rules, "rules posted");
  assert.match(textOf(rules.payload), /\*\*1\.\*\* Be kind\./);
  assert.match(textOf(rules.payload), /or type `!agree`/);
  assert.match(t.sent.map(textOf).join("\n"), /please read the rules above and react ✅/);

  // Accepting by reaction moves them to the role step and stops there (required: true).
  await t.react("alice", rules.id, "✅");
  assert.match(t.sent.map(textOf).join("\n"), /one more thing: Pick a role \(react in #general\)/);
  assert.equal(dms.length, 0);

  // Picking a role finishes the tour and completion.
  await t.react("alice", menu.id, "🎮");
  assert.equal(dms.length, 1);
  assert.equal(dms[0].embeds[0].title, "Welcome tour (1/1)");
  assert.equal(dms[0].embeds[0].description, "Say hi.");
  assert.match(t.sent.map(textOf).join("\n"), /<@npub1alice> you're all set\. Enjoy Test!/);

  const row = t.bot.stores.onboarding.get("guild1", "npub1alice");
  assert.ok(row.picked_at, "picked_at recorded");
  assert.ok(row.completed_at, "completed_at recorded");

  await t.say("mod", "!onboarding");
  assert.match(textOf(t.sent.at(-1)), /"value":"rules → pick_roles → tutorial"/);
  assert.match(textOf(t.sent.at(-1)), /"name":"Started","value":"1"[\s\S]*"name":"Completed","value":"1"/);

  // Finishing is celebrated once, not on every later reaction.
  const before = t.sent.filter((p) => textOf(p).includes("all set")).length;
  await t.react("alice", menu.id, "🎮");
  assert.equal(t.sent.filter((p) => textOf(p).includes("all set")).length, before);
});

test("onboarding: !agree records the rules and skips a step with nothing to accept", async () => {
  const t = await started(`onboarding:
  steps: [rules]
  rules: ["Be kind."]
`);
  await t.bot.dispatchEvent("guildMemberAdd", t.people.alice);
  assert.deepEqual(await t.say("alice", "!agree"), ["✅ Thanks alice, rules accepted.", "<@npub1alice> you're all set. Enjoy Test!"]);
  assert.deepEqual(await t.say("alice", "!agree"), ["You've already accepted the rules, or you're not in onboarding."]);
  assert.ok(t.bot.stores.onboarding.get("guild1", "npub1alice").rules_at);

  const noRules = await started(`onboarding:
  steps: [pick_roles]
`);
  assert.deepEqual(await noRules.say("alice", "!agree"), ["There's nothing to accept here."]);
});

test("onboarding: verification is skipped when the verification module is off", async () => {
  const t = await started(`modules:
  verification: false
onboarding:
  steps: [verify, rules]
  rules: []
`);
  await t.bot.dispatchEvent("guildMemberAdd", t.people.alice);
  const row = t.bot.stores.onboarding.get("guild1", "npub1alice");
  assert.ok(row.verified_at, "verification marked done");
  assert.ok(row.completed_at, "onboarding completed without a verify step");
  assert.match(t.sent.map(textOf).join("\n"), /you're all set/);
});

test("onboarding: !tutorial sends the tour again and !onboarding needs Manage Server", async () => {
  const t = await started(`onboarding:
  steps: []
  tutorial_title: "Welcome tour"
  tutorial: ["One.", "Two."]
`);
  const dms = [];
  t.people.alice.send = async (p) => dms.push(p);
  await t.say("alice", "!tutorial");
  assert.deepEqual(dms.map((d) => d.embeds[0].title), ["Welcome tour (1/2)", "Welcome tour (2/2)"]);
  assert.deepEqual(await t.say("alice", "!onboarding"), ["❌ You are missing Manage Server permission(s) to run this command."]);
});
