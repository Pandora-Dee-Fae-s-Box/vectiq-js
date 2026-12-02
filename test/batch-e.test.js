import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./fake.js";

test("verification: question mode", async () => {
  const t = setup("verification:\n  mode: question\n");
  await t.bot.applySettings();
  const q = (await t.say("alice", "!verify")).join();
  const [, a, b] = /What is (\d+) \+ (\d+)/.exec(q);
  assert.match((await t.say("alice", "!verify 999")).join(), /That's not it/);
  t.people.alice.roles.add = async () => {};
  assert.match((await t.say("alice", `!verify ${Number(a) + Number(b)}`)).join(), /Welcome in/);
  assert.match((await t.say("alice", "!verify")).join(), /already verified/);
});
