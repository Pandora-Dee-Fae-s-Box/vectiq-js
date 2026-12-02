import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setup } from "./fake.js";
import { fill, heard } from "../src/jsonmods/runtime.js";

const enc = (o) => new TextEncoder().encode(JSON.stringify(o));
const sha = (b) => createHash("sha256").update(b).digest("hex");

function marketplace(modules) {
  const files = Object.fromEntries(modules.map((m) => [`${m.id}.module.json`, enc(m)]));
  const catalog = { format: "vectiq-catalog", repo: "test/market", modules: modules.map((m) => ({ id: m.id, name: m.name, summary: m.summary, kind: m.code || m.wasm ? "code" : "data", runs: [m.code && "python", m.wasm && "wasm"].filter(Boolean), file: `${m.id}.module.json`, sha256: sha(files[`${m.id}.module.json`]) })) };
  return async (url) => {
    const name = url.split("/modules/")[1];
    if (name === "catalog.json") return enc(catalog);
    if (files[name]) return files[name];
    throw new Error(`404 ${name}`);
  };
}

const GREET = {
  format: "vectiq-module", id: "greeter", name: "Greeter", summary: "Says hi", release: "1.0.0",
  settings: [{ key: "greeting", default: "Hello" }],
  commands: [{ name: "hi", help: "Say hi", reply: "{settings.greeting}, {user}! You said: {args}" }],
  autoresponders: [{ match: "word", phrases: ["good morning"], replies: ["☀️ Morning, {user}!"], cooldown: 0 }],
};

test("placeholders and matching work like runtime.py", () => {
  assert.equal(fill("{user} in {community} {settings.x} {settings.none} {nope}", { user: "a", community: "C" }, { x: [1, 2] }), "a in C 1, 2 {settings.none} {nope}");
  assert.ok(heard("word", ["good morning"], "well GOOD   morning all"));
  assert.ok(!heard("word", ["morn"], "good morning"));
  assert.ok(heard("startswith", ["hey"], "hey you"));
});

test("browse, install, use, update and remove a marketplace module", async () => {
  const t = setup();
  await t.bot.applySettings();
  t.bot.marketGet = marketplace([GREET, { format: "vectiq-module", id: "rusty", name: "Rusty", summary: "plugin", wasm: { file: "x.wasm", sha256: "a".repeat(64) } }]);
  const list = (await t.say("owner", "!module market"))[0];
  assert.match(list, /`greeter` \*\*Greeter\*\*: Says hi/);
  assert.match(list, /`rusty` \*\*Rusty\*\* · Rust bot: plugin/);
  assert.deepEqual(await t.say("owner", "!module get rusty"), ["❌ This module is a WebAssembly plugin, which runs on the Rust version of Vectiq. This bot runs JavaScript."]);
  assert.deepEqual(await t.say("owner", "!module get greeter"), ["✅ Installed Greeter 1.0.0 and switched it on."]);
  assert.deepEqual(await t.say("alice", "!hi there"), ["Hello, alice! You said: there"]);
  assert.deepEqual(await t.say("alice", "good morning everyone"), ["☀️ Morning, alice!"]);
  assert.match((await t.say("owner", "!module market"))[0], /Greeter\*\* \(installed\)/);
  assert.deepEqual(await t.say("owner", "!module get moderation"), ["❌ There is already a module called moderation (built-in). Change the id to install this one."]);
  assert.deepEqual(await t.say("owner", "!module remove greeter"), ["🗑️ Removed Greeter."]);
  assert.deepEqual(await t.say("alice", "!hi"), []);
  assert.equal(t.bot.library.all().length, 0);
});

test("the marketplace's code modules are built in: get switches one on", async () => {
  const t = setup();
  await t.bot.applySettings();
  t.bot.marketGet = async (url) => (url.endsWith("catalog.json")
    ? enc({ format: "vectiq-catalog", repo: "test/market", modules: [{ id: "vectoria", name: "Vectoria", summary: "built in", release: "1.2.3", kind: "code", runs: ["python"], file: "vectoria.module.json", sha256: "a".repeat(64) }] })
    : Promise.reject(new Error("no download for a built-in module")));
  const list = (await t.say("owner", "!module market"))[0];
  assert.match(list, /`vectoria` \*\*Vectoria\*\* \(built in\) · built in here/);
  assert.deepEqual(await t.say("owner", "!module get vectoria"), ["✅ Installed Vectoria 1.2.3 and switched it on. It's built into this version of Vectiq."]);
  assert.ok(t.bot.loaded.has("vectoria"));
  assert.deepEqual(await t.say("owner", "!module remove vectoria"), ["❌ Vectoria is built into this version of Vectiq, so it can't be removed. Switch it off with `module off vectoria`."]);
});

test("a checksum mismatch is refused", async () => {
  const t = setup();
  await t.bot.applySettings();
  const real = marketplace([GREET]);
  t.bot.marketGet = async (url) => (url.endsWith("greeter.module.json") ? enc({ ...GREET, summary: "tampered" }) : real(url));
  assert.deepEqual(await t.say("owner", "!module get greeter"), ["❌ greeter doesn't match the catalog's checksum; not installed"]);
});
