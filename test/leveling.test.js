import assert from "node:assert";
import test from "node:test";
import { setup, ALICE } from "./fake.js";

async function wait(ms = 10) {
  return new Promise((r) => setTimeout(r, ms));
}

test("leveling awards XP and grants the first color role", async () => {
  const { say, guild } = setup();
  for (let i = 0; i < 20; i++) {
    await say("alice", `hello ${i}`);
    await wait(70);
  }
  const alice = guild.members.cache.get(ALICE);
  const roleNames = [...alice.roles.cache.values()].map((r) => r.name);
  assert(roleNames.includes("Novice") || roleNames.includes("Regular"), `expected a color role, got ${roleNames.join(", ")}`);
});

test("color role upgrades and removes old color roles", async () => {
  const { bot, guild, say } = setup(`leveling:\n  color_roles:\n    enabled: true\n    tiers:\n      - { min: 1, name: "Blue", color: "#3498DB" }\n      - { min: 5, name: "Green", color: "#2ECC71" }\n`);
  const alice = guild.members.cache.get(ALICE);
  bot.stores.levels.addXp(guild.id, ALICE, xpForLevel(5));
  await say("alice", "level up");
  await wait(50);
  const names = [...alice.roles.cache.values()].map((r) => r.name);
  assert(names.includes("Green"), `expected Green, got ${names.join(", ")}`);
  assert(!names.includes("Blue"), `Blue should have been removed, got ${names.join(", ")}`);
});

test("resetxp removes all managed color roles", async () => {
  const { bot, guild, say } = setup(`leveling:\n  color_roles:\n    enabled: true\n    tiers:\n      - { min: 1, name: "Blue", color: "#3498DB" }\n`);
  const alice = guild.members.cache.get(ALICE);
  bot.stores.levels.addXp(guild.id, ALICE, xpForLevel(3));
  await say("mod", `!resetxp <@${ALICE}>`);
  const names = [...alice.roles.cache.values()].map((r) => r.name);
  assert(!names.includes("Blue"), `Blue should have been removed after reset, got ${names.join(", ")}`);
});

test("colorroles command shows tiers", async () => {
  const { say } = setup(`leveling:\n  color_roles:\n    enabled: true\n    tiers:\n      - { min: 1, name: "Blue", color: "#3498DB" }\n`);
  const [out] = await say("mod", "!colorroles");
  assert(out.includes("Blue"));
  assert(out.includes("#3498DB"));
});

test("colorroles preview creates roles", async () => {
  const { say, guild } = setup(`leveling:\n  color_roles:\n    enabled: true\n    tiers:\n      - { min: 1, name: "Blue", color: "#3498DB" }\n`);
  const [out] = await say("mod", "!colorroles preview");
  assert(out.includes("created/found"), out);
  assert(guild.roles.cache.has("role-Blue"));
});

function xpForLevel(level) {
  let t = 0;
  for (let n = 0; n < level; n++) t += 5 * n * n + 50 * n + 100;
  return t;
}
