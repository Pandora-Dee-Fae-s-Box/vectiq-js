import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { setup } from "./fake.js";
import aiAutomod, { DEFAULTS, fields, meta, parse } from "../src/modules/market/ai_automod/index.js";

const FILE = fileURLToPath(new URL("../src/modules/market/ai_automod/index.js", import.meta.url));
const FLAGGED = '{"flag": true, "rule": "No spam", "reason": "sells coins"}';

/** A bot with only this module loaded, and a stubbed model. */
async function started(yaml = "", answer = FLAGGED) {
  const t = setup(`ai_automod:\n  model: test-model\n  base_url: http://127.0.0.1:9/v1\n${yaml}`);
  t.bot.registry.push({ name: "ai_automod", label: aiAutomod.label, group: aiAutomod.group, help: aiAutomod.help, provides: "automod", default: false, ported: true, builtin: false, file: FILE });
  t.calls = [];
  t.bot.fetch = async (url, options) => {
    t.calls.push([url, options]);
    return { text: async () => JSON.stringify({ choices: [{ message: { content: answer } }] }) };
  };
  await t.bot.loadModule("ai_automod");
  return t;
}

/** A message the fake bot can dispatch, remembering whether it was deleted. */
function post(t, content, who = "alice") {
  const m = {
    id: `m${(t.posted = (t.posted ?? 0) + 1)}`, content, author: t.people[who].user, member: t.people[who],
    guild: t.guild, channel: t.channel, deleted: false,
    delete: async () => { m.deleted = true; },
  };
  t.bot.onMessage(m);
  return m;
}

test("ai_automod: metadata, defaults and settings fields match the marketplace module", () => {
  const m = meta();
  assert.equal(m.name, "ai_automod");
  assert.equal(m.label, "AI automod");
  assert.equal(m.group, "Safety");
  assert.equal(m.provides, "automod");
  assert.deepEqual(fields.map((f) => f.path), ["ai_automod.base_url", "ai_automod.model", "ai_automod.api_key_env", "ai_automod.rules", "ai_automod.action", "ai_automod.min_chars", "ai_automod.max_per_minute"]);
  assert.deepEqual(fields.find((f) => f.path === "ai_automod.action").options, ["delete", "warn", "timeout", "log"]);
  assert.deepEqual([fields.find((f) => f.path === "ai_automod.min_chars").min, fields.find((f) => f.path === "ai_automod.min_chars").max], [1, 2000]);
  assert.equal(DEFAULTS.base_url, "http://localhost:11434/v1");
  assert.equal(DEFAULTS.model, "llama3.2");
  assert.equal(DEFAULTS.action, "delete");
  assert.equal(DEFAULTS.min_chars, 12);
  assert.match(DEFAULTS.rules, /No harassment or hate/);
});

test("ai_automod: the model's JSON is read like the Python and Rust bots", () => {
  assert.deepEqual(parse('\n```json\n{"flag": true, "rule": "No spam", "reason": "ads"}\n```'), { flag: true, rule: "No spam", reason: "ads" });
  assert.deepEqual(parse('{"flag": "yes"}'), { flag: true, rule: "", reason: "" });
  assert.deepEqual(parse('{"flag": ""}'), { flag: false, rule: "", reason: "" });
  assert.deepEqual(parse("not JSON at all"), { flag: false, rule: "", reason: "" });
  assert.deepEqual(parse('{"flag": 0, "rule": null}'), { flag: false, rule: "", reason: "" });
});

test("ai_automod: !aicheck reports the verdict without removing anything", async () => {
  const t = await started();
  t.people.mod.permissions.has = (p) => p === "ManageMessages";
  const out = (await t.say("mod", "!aicheck buy cheap coins here")).join("\n");
  assert.match(out, /AI automod\n🚫 Would remove/);
  assert.match(out, /\*\*Rule:\*\* No spam/);
  assert.match(out, /\*\*Why:\*\* sells coins/);
  assert.equal(t.calls.length, 1);
  const [url, options] = t.calls[0];
  assert.equal(url, "http://127.0.0.1:9/v1/chat/completions");
  assert.equal(options.method, "POST");
  assert.equal(options.headers.authorization, undefined, "no key variable, no Authorization header");
  const body = JSON.parse(options.body);
  assert.equal(body.model, "test-model");
  assert.equal(body.temperature, 0);
  assert.equal(body.messages[0].role, "system");
  assert.match(body.messages[0].content, /Its rules:\nNo harassment or hate/);
  assert.equal(body.messages[1].content, "buy cheap coins here");

  assert.match((await t.say("alice", "!aicheck hi")).join("\n"), /You are missing Manage Messages permission/);
  assert.equal(t.calls.length, 1, "a refused command never asks the model");
});

test("ai_automod: a fine message is reported as fine", async () => {
  const t = await started("", '{"flag": false, "rule": "", "reason": ""}');
  t.people.mod.permissions.has = (p) => p === "ManageMessages";
  assert.deepEqual(await t.say("mod", "!aicheck hello everyone"), ["AI automod\n✅ Fine"]);
});

test("ai_automod: a flagged message is removed with the rule as the reason", async () => {
  const t = await started();
  const m = post(t, "Buy cheap coins at scam.example now");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(m.deleted, true);
  assert.match(JSON.stringify(t.sent.at(-1)), /🧹 alice: No spam/);
  assert.equal(t.calls.length, 1);
});

test("ai_automod: short messages and messages over the budget are not sent to the model", async () => {
  const t = await started("  min_chars: 200\n");
  const short = post(t, "hello there everyone");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(short.deleted, false);
  assert.equal(t.calls.length, 0, "under min_chars never asks");

  const t2 = await started("  max_per_minute: 1\n");
  const first = post(t2, "Buy cheap coins at scam.example now");
  const second = post(t2, "More cheap coins at scam.example now");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(t2.calls.length, 1);
  assert.equal(first.deleted, true);
  assert.equal(second.deleted, false, "past the per-minute budget, messages pass");
});

test("ai_automod: the model being down never removes a message", async () => {
  const t = await started();
  t.bot.fetch = async () => { throw new Error("connection refused"); };
  const m = post(t, "Buy cheap coins at scam.example now");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(m.deleted, false);
  assert.equal(t.calls.length, 0);
});

test("ai_automod: the warn action records a warning case", async () => {
  const t = await started("  action: warn\n");
  post(t, "Buy cheap coins at scam.example now");
  await new Promise((r) => setTimeout(r, 20));
  const warnings = t.bot.stores.moderation.warnings("guild1", "npub1alice");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].reason, "AI automod: No spam");
});

test("ai_automod: an empty rule uses the generic reason", async () => {
  const t = await started("", '{"flag": true, "rule": "", "reason": "looks like advertising"}');
  post(t, "Buy cheap coins at scam.example now");
  await new Promise((r) => setTimeout(r, 20));
  assert.match(JSON.stringify(t.sent.at(-1)), /🧹 alice: that breaks a rule/);
});

test("ai_automod: an API key variable is sent as a bearer token", async () => {
  process.env.TEST_AI_AUTOMOD_KEY = "secret-key";
  try {
    const t = await started("  api_key_env: TEST_AI_AUTOMOD_KEY\n");
    t.people.mod.permissions.has = (p) => p === "ManageMessages";
    await t.say("mod", "!aicheck hello there everyone");
    assert.equal(t.calls[0][1].headers.authorization, "Bearer secret-key");
  } finally {
    delete process.env.TEST_AI_AUTOMOD_KEY;
  }
});
