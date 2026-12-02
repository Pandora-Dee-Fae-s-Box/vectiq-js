import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./fake.js";
import { newer, changedFiles } from "../src/updates.js";

async function started(yaml) {
  const t = setup(yaml);
  await t.bot.applySettings();
  return t;
}
const text = (r) => r.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join("\n");

test("restore points: make one, change things, roll back, undo", async () => {
  const t = await started("backup:\n  every_hours: 0\n");
  assert.match(text(await t.say("owner", "!restorepoint")), /No restore points yet/);
  await t.say("alice", "!daily");
  const bal = (await t.say("alice", "!balance")).join();
  assert.match(text(await t.say("owner", "!restorepoint create before the wipe")), /Made a restore point: \*\*before the wipe\*\*/);
  t.bot.db.execute("DELETE FROM wallets");
  assert.notEqual((await t.say("alice", "!balance")).join(), bal);
  assert.match(text(await t.say("owner", "!restorepoint rollback 1")), /confirm/);
  assert.match(text(await t.say("owner", "!restorepoint rollback 1 confirm")), /Rolled back to .* To undo, roll back to the newest point/);
  assert.equal((await t.say("alice", "!balance")).join(), bal);
  const list = text(await t.say("owner", "!restorepoint"));
  assert.match(list, /automatic[\s\S]*Before rolling back[\s\S]*manual[\s\S]*before the wipe/);
  assert.match(text(await t.say("alice", "!restorepoint")), /owner/i);
});

test("updates: says what's new, and installs after a restore point", async () => {
  const t = await started();
  let applied = 0, restarted = 0;
  t.bot.updateCheck = async () => ({ kind: "git", current: "0.1.0", latest: "abc1234", behind: 2, changes: ["Add music", "Fix polls"], checkedAt: Date.now() / 1000, error: "", canUpdate: true, how: "" });
  t.bot.updateApply = async () => (applied++, [true, "Updated."]);
  t.bot.restart = () => restarted++;
  assert.match(text(await t.say("owner", "!update")), /A newer Vectiq is available[\s\S]*Add music/);
  assert.match(text(await t.say("owner", "!update now")), /Updated\. Restarting/);
  assert.equal(applied, 1);
  t.bot.updateCheck = async () => ({ kind: "git", current: "0.1.0", latest: "", behind: 0, changes: [], checkedAt: Date.now() / 1000, error: "" });
  assert.match(text(await t.say("owner", "!update")), /You're up to date \(0\.1\.0\)/);
  assert.ok(newer("0.2.0", "0.1.9") && !newer("0.1.0", "0.1.0") && newer("1.0", "0.9.9"));
  assert.deepEqual(changedFiles(" M config.yaml\nM  src/bot.js\n"), ["config.yaml", "src/bot.js"]);
});
