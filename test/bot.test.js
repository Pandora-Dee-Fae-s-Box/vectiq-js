import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, ALICE } from "./fake.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { formatDuration, parseDuration } from "../src/utils/durations.js";
import { levelForXp, xpForLevel } from "../src/stores/index.js";
import { tokenize } from "../src/commands.js";

async function started(yaml) {
  const t = setup(yaml);
  await t.bot.applySettings();
  return t;
}

test("the database has the Python bot's schema", () => {
  const { db } = setup();
  assert.equal(db.version, MIGRATIONS.length);
  for (const t of ["mod_cases", "levels", "wallets", "shop_items", "config_overrides", "softbans"]) assert.ok(db.one("SELECT name FROM sqlite_master WHERE name=?", [t]), t);
});

test("config.yaml lays over the defaults", () => {
  const { config } = setup("prefix: '?'\neconomy:\n  daily_amount: 7\n");
  assert.equal(config.prefix, "?");
  assert.equal(config.get("economy.daily_amount"), 7);
  assert.equal(typeof config.get("economy.work_min"), "number", "untouched keys keep their default");
});

test("durations read and print like utils/durations.py", () => {
  assert.equal(parseDuration("1h30m"), 5400);
  assert.equal(parseDuration("15"), 900);
  assert.throws(() => parseDuration("soon"), /can't read 'soon' as a duration/);
  assert.equal(formatDuration(45), "45s");
  assert.equal(formatDuration(90061), "1d1h");
  assert.equal(xpForLevel(1), 100);
  assert.equal(levelForXp(250), 1);
  assert.deepEqual(tokenize('a "b c" d').map((t) => t.value), ["a", "b c", "d"]);
});

test("ping, about and help", async () => {
  const { say } = await started();
  assert.deepEqual(await say("alice", "!ping"), ["🏓 pong"]);
  assert.match((await say("alice", "!about"))[0], /Vectiq 0\.1\.0/);
  assert.match((await say("alice", "!help"))[0], /Economy[\s\S]*`balance`/);
  assert.match((await say("alice", "!help warn"))[0], /!warn <member> \[reason\]/);
  assert.deepEqual(await say("alice", "!nosuchcommand"), []);
});

test("errors read like the Python bot's", async () => {
  const { say } = await started();
  assert.deepEqual(await say("alice", "!warn alice"), ["❌ You are missing Moderate Members permission(s) to run this command."]);
  assert.deepEqual(await say("mod", "!warn"), ["❌ member is a required argument that is missing.\nUsage: `!warn <member> [reason]`"]);
  assert.deepEqual(await say("mod", "!warn nobody"), ['❌ Member "nobody" not found.\nUsage: `!warn <member> [reason]`']);
  assert.deepEqual(await say("alice", "!module on economy"), ["❌ Only a Vectiq owner can do that."]);
});

test("moderation: warn, escalate, cases", async () => {
  const { say, people } = await started("moderation:\n  warn_threshold: 2\n  warn_action: kick\n");
  assert.deepEqual(await say("mod", "!warn alice spam"), ["✅ Warned alice (case #1, warning 1)."]);
  const r = await say("mod", "!warn alice more spam");
  assert.equal(r[0], "✅ Warned alice (case #2, warning 2).");
  assert.equal(r[1], "⚠️ alice reached 2 warnings: kick.");
  assert.deepEqual(people.alice.actions[0], ["kick", "warning threshold"]);
  assert.match((await say("mod", "!warnings alice"))[0], /Warnings for alice[\s\S]*#1[\s\S]*2 active/);
  assert.deepEqual(await say("mod", "!warn mod"), ["❌ You can't do that to yourself."]);
  assert.deepEqual(await say("mod", "!timeout alice 30m flood"), ["✅ alice timed out for 30m (case #4)."]);
  assert.equal(people.alice.actions.at(-1)[1], 30 * 60_000);
  assert.deepEqual(await say("mod", "!timeout alice later"), ["❌ can't read 'later' as a duration (try 30m, 2h, 1d12h)"]);
  assert.match((await say("mod", "!history alice"))[0], /timeout/);
});

test("economy: daily, pay, bank, shop", async () => {
  const { say, bot } = await started();
  const e = bot.config.section("economy");
  assert.equal((await say("alice", "!daily"))[0], `✅ You claimed 🪙 ${e.daily_amount.toLocaleString("en-US")}. Streak: **1** day(s).`);
  assert.match((await say("alice", "!daily"))[0], /^⏳ Come back in 23h59m|^⏳ Come back in 1d/);
  assert.equal((await say("alice", "!pay mod 5"))[0], "✅ Sent 🪙 5 to mod.");
  assert.match((await say("alice", "!pay mod 999999999"))[0], /^❌ You only have/);
  assert.equal((await say("alice", "!deposit 1"))[0], "✅ Deposited 🪙 1.");
  assert.match((await say("alice", "!balance"))[0], /alice's wallet[\s\S]*Bank: 🪙 1/);
  assert.equal((await say("owner", "!shop add 3 Badge | shiny"))[0], "✅ Added **Badge** for 🪙 3.");
  assert.equal((await say("alice", "!buy badge"))[0], "✅ You bought **Badge** for 🪙 3.");
  assert.match((await say("alice", "!inventory"))[0], /1× Badge/);
  assert.equal((await say("alice", "!buy nothing"))[0], "❌ No such item.");
});

test("leveling: chatting earns XP and announces a level", async () => {
  const { say, bot } = await started("leveling:\n  announce: true\n  cooldown_seconds: 0\n  xp_min: 100\n  xp_max: 100\n");
  const r = await say("alice", "hello there");
  assert.match(r.join("\n"), /<@npub1alice> reached \*\*level 1\*\*/);
  assert.equal(bot.stores.levels.rank("guild1", ALICE).level, 1);
  assert.match((await say("alice", "!rank"))[0], /alice: level 1/);
});

test("modules switch live and the choice is kept like a dashboard change", async () => {
  const { say, bot, db } = await started();
  assert.deepEqual(await say("owner", "!module off economy"), ["✅ Economy is off."]);
  assert.deepEqual(await say("alice", "!balance"), []);
  assert.equal(JSON.parse(db.one("SELECT value FROM config_overrides WHERE path='modules.economy'").value), false);
  assert.deepEqual(await say("owner", "!module on economy"), ["✅ Economy is on."]);
  assert.equal(db.one("SELECT value FROM config_overrides WHERE path='modules.economy'"), null, "back to the file's value: override cleared");
  assert.match((await say("owner", "!module on music"))[0], /^⚠️ Music is on but didn't start: it isn't in vectiq-js yet/);
  assert.match((await say("alice", "!modules"))[0], /🟢 \*\*Moderation\*\* `moderation`[\s\S]*not in vectiq-js yet/);
  assert.ok(bot.loaded.has("core"));
});
