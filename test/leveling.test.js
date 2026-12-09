import assert from "node:assert";
import test from "node:test";
import { setup, ALICE } from "./fake.js";
import { xpForLevel } from "../src/stores/index.js";
import { applyColorRole, tierForLevel } from "../src/modules/leveling.js";

async function wait(ms = 10) {
  return new Promise((r) => setTimeout(r, ms));
}

async function started(yaml) {
  const t = setup(yaml);
  await t.bot.applySettings();
  return t;
}

test("leveling awards XP and grants the first color role", async () => {
  const { say, guild } = await started(`leveling:\n  cooldown_seconds: 0\n  color_roles:\n    enabled: true\n`);
  for (let i = 0; i < 20; i++) {
    await say("alice", `hello ${i}`);
    await wait(5);
  }
  const alice = guild.members.cache.get(ALICE);
  const roleNames = [...alice.roles.cache.values()].map((r) => r.name);
  assert(roleNames.includes("Novice") || roleNames.includes("Regular"), `expected a color role, got ${roleNames.join(", ")}`);
});

test("color role upgrades and removes old color roles", async () => {
  const { bot, guild } = await started(`leveling:\n  color_roles:\n    enabled: true\n    tiers:\n      - { min: 1, name: "Blue", color: "#3498DB" }\n      - { min: 5, name: "Green", color: "#2ECC71" }\n`);
  const alice = guild.members.cache.get(ALICE);
  bot.stores.levels.addXp(guild.id, ALICE, xpForLevel(5));
  await applyColorRole(bot, guild, alice, 5);
  const names = [...alice.roles.cache.values()].map((r) => r.name);
  assert(names.includes("Green"), `expected Green, got ${names.join(", ")}`);
  assert(!names.includes("Blue"), `Blue should have been removed, got ${names.join(", ")}`);
});

test("resetxp removes all managed color roles", async () => {
  const { bot, guild, say } = await started(`leveling:\n  color_roles:\n    enabled: true\n    tiers:\n      - { min: 1, name: "Blue", color: "#3498DB" }\n`);
  const alice = guild.members.cache.get(ALICE);
  bot.stores.levels.addXp(guild.id, ALICE, xpForLevel(3));
  await say("mod", `!resetxp <@${ALICE}>`);
  const names = [...alice.roles.cache.values()].map((r) => r.name);
  assert(!names.includes("Blue"), `Blue should have been removed after reset, got ${names.join(", ")}`);
});

test("colorroles command shows tiers", async () => {
  const { say } = await started(`leveling:\n  color_roles:\n    enabled: true\n    tiers:\n      - { min: 1, name: "Blue", color: "#3498DB" }\n`);
  const [out] = await say("mod", "!colorroles");
  assert(out.includes("Blue"));
  assert(out.includes("#3498DB"));
});

test("colorroles preview creates roles", async () => {
  const { say, guild } = await started(`leveling:\n  color_roles:\n    enabled: true\n    tiers:\n      - { min: 1, name: "Blue", color: "#3498DB" }\n`);
  const [out] = await say("mod", "!colorroles preview");
  assert(out.includes("created/found"), out);
  assert(guild.roles.cache.has("role-Blue"));
});

test("shuffled tiers still resolve to the highest qualifying tier", async () => {
  const shuffled = [
    { min: 20, name: "Gold", color: "#F1C40F" },
    { min: 1, name: "Blue", color: "#3498DB" },
    { min: 10, name: "Green", color: "#2ECC71" },
  ];
  const tiersYaml = shuffled.map((t) => `      - { min: ${t.min}, name: "${t.name}", color: "${t.color}" }`).join("\n");
  const { bot, guild } = await started(`leveling:\n  color_roles:\n    enabled: true\n    tiers:\n${tiersYaml}\n`);
  const alice = guild.members.cache.get(ALICE);
  bot.stores.levels.addXp(guild.id, ALICE, xpForLevel(25));
  await applyColorRole(bot, guild, alice, 25);
  const names = [...alice.roles.cache.values()].map((r) => r.name);
  assert(names.includes("Gold"), `expected Gold at level 25, got ${names.join(", ")}`);
  assert(!names.includes("Blue"), `Blue should have been removed, got ${names.join(", ")}`);
  assert(!names.includes("Green"), `Green should have been removed, got ${names.join(", ")}`);
});

test("hand-made roles with the same name survive color role changes", async () => {
  const { bot, guild } = await started(`leveling:\n  color_roles:\n    enabled: true\n    tiers:\n      - { min: 1, name: "Blue", color: "#3498DB" }\n      - { min: 5, name: "Green", color: "#2ECC71" }\n`);
  const alice = guild.members.cache.get(ALICE);
  // Give Alice a hand-made role named "Blue" that the module did not create.
  const handMadeBlue = { id: "handmade-Blue", name: "Blue", color: 0x111111 };
  guild.roles.cache.set(handMadeBlue.id, handMadeBlue);
  await alice.roles.add(handMadeBlue);
  bot.stores.levels.addXp(guild.id, ALICE, xpForLevel(5));
  await applyColorRole(bot, guild, alice, 5);
  const ids = [...alice.roles.cache.values()].map((r) => r.id);
  const names = [...alice.roles.cache.values()].map((r) => r.name);
  assert(names.includes("Green"), `expected Green, got ${names.join(", ")}`);
  // The hand-made Blue role must survive because it is not in the managed list.
  assert(ids.includes("handmade-Blue"), `hand-made Blue role should survive, got ids ${ids.join(", ")}`);
});

test("repeated level-ups past a name clash create only one disambiguated role", async () => {
  const { bot, guild } = await started(`leveling:\n  color_roles:\n    enabled: true\n    tiers:\n      - { min: 1, name: "Blue", color: "#3498DB" }\n      - { min: 5, name: "Green", color: "#2ECC71" }\n`);
  const alice = guild.members.cache.get(ALICE);
  const handMadeBlue = { id: "handmade-Blue", name: "Blue", color: 0x111111 };
  guild.roles.cache.set(handMadeBlue.id, handMadeBlue);
  await alice.roles.add(handMadeBlue);

  // Level up to the Blue tier twice. The first call should create a disambiguated Blue role.
  bot.stores.levels.addXp(guild.id, ALICE, xpForLevel(1));
  await applyColorRole(bot, guild, alice, 1);
  bot.stores.levels.addXp(guild.id, ALICE, 0); // re-apply at same level
  await applyColorRole(bot, guild, alice, 1);

  const disambiguated = [...guild.roles.cache.values()].filter((r) => r.name === "Blue · Lv1");
  assert.strictEqual(disambiguated.length, 1, `expected exactly one disambiguated Blue role, got ${disambiguated.length}`);
});

test("tierForLevel picks the highest qualifying tier", () => {
  const tiers = [
    { min: 1, name: "A" },
    { min: 5, name: "B" },
    { min: 10, name: "C" },
  ];
  assert.strictEqual(tierForLevel(0, tiers), null);
  assert.strictEqual(tierForLevel(1, tiers).name, "A");
  assert.strictEqual(tierForLevel(4, tiers).name, "A");
  assert.strictEqual(tierForLevel(5, tiers).name, "B");
  assert.strictEqual(tierForLevel(10, tiers).name, "C");
  assert.strictEqual(tierForLevel(99, tiers).name, "C");
});
