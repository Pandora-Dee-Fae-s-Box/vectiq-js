import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { setup } from "./fake.js";
import piston, { DEFAULTS, meta, pistonOf } from "../src/modules/market/piston/index.js";
import { addBoilerplate } from "../src/modules/market/piston/parse.js";

const FILE = fileURLToPath(new URL("../src/modules/market/piston/index.js", import.meta.url));
const RUNTIMES = [
  { language: "python", version: "3.10.0", aliases: ["py"] },
  { language: "javascript", version: "18.0.0", aliases: ["js"] },
];

function stub(t, { execute } = {}) {
  const calls = [];
  t.bot.fetch = async (url, opts = {}) => {
    calls.push({ url, body: opts.body ? JSON.parse(opts.body) : null });
    if (url.endsWith("/runtimes")) return { status: 200, text: async () => JSON.stringify(RUNTIMES) };
    const body = execute ? execute(calls.length) : { compile: {}, run: { stdout: "hello\n", stderr: "", output: "hello\n", code: 0 } };
    return { status: 200, text: async () => JSON.stringify(body) };
  };
  return calls;
}

async function started(extra = "", opts = {}) {
  const t = setup(`modules:\n  piston: true\npiston:\n${extra}`);
  t.bot.registry.push({ name: "piston", label: "Run code", group: "Utility", help: "", default: false, provides: "", ported: true, builtin: false, file: FILE });
  t.calls = stub(t, opts);
  await t.bot.applySettings();
  return t;
}

async function sayAs(t, message) {
  const before = t.sent.length;
  await t.bot.onMessage({ guild: t.guild, channel: t.channel, member: t.people.alice, author: t.people.alice.user, ...message });
  return t.sent.slice(before).map((p) => typeof p === "string" ? p : p.embeds?.length ? [p.embeds[0].title, p.embeds[0].description, p.embeds[0].footer?.text].filter(Boolean).join("\n") : (p.content ?? ""));
}

test("piston: !run explains itself, then runs a code block", async () => {
  const t = await started();
  const howto = (await t.say("alice", "!run")).join("\n");
  assert.match(howto, /▶️ Run code/);
  assert.match(howto, /Write `!run` and the language/);
  assert.match(howto, /!langs lists the languages/);

  const out = (await t.say("alice", "!run python\n```py\nprint('hello')\n```")).join("\n");
  assert.match(out, /▶️ python 3.10\.0/);
  assert.match(out, /hello/);
  assert.match(out, /Run code · exit 0 · \d+\.\d+s · edit your message to run it again/);
  const exec = t.calls.find((c) => c.url.endsWith("/execute"));
  assert.equal(exec.body.language, "python");
  assert.equal(exec.body.version, "3.10.0");
  assert.equal(exec.body.files[0].content, "print('hello')\n");
  assert.equal(exec.body.run_timeout, 3000);
});

test("piston: aliases work, unknown languages get a hint, !langs lists them", async () => {
  const t = await started();
  const alias = (await t.say("alice", "!run py\n```\nprint('x')\n```")).join("\n");
  assert.match(alias, /▶️ python 3\.10\.0/);
  assert.equal(t.calls.find((c) => c.url.endsWith("/execute")).body.language, "python");

  const unknown = (await t.say("alice", "!run cobol\n```\ndisplay 'x'.\n```")).join("\n");
  assert.match(unknown, /I don't know \*\*cobol\*\*\. `!langs` lists them all\./);

  const langs = (await t.say("alice", "!langs")).join("\n");
  assert.match(langs, /▶️ 2 languages/);
  assert.match(langs, /javascript, python/);
  assert.match(langs, /aliases work too, like py, js, ts, c\+\+/);
});

test("piston: compile errors, stderr, empty output and the server being down", async () => {
  const t = await started("", { execute: () => ({ compile: { code: 1, stderr: "boom\n" }, run: { output: "boom\n" } }) });
  const compile = (await t.say("alice", "!run python\n```py\nnope\n```")).join("\n");
  assert.match(compile, /didn't compile/);
  assert.match(compile, /boom/);
  assert.match(compile, /exit no exit code|no exit code/);

  const t2 = await started("", { execute: () => ({ compile: {}, run: { stdout: "", stderr: "bad\n", output: "bad\n", code: 2 } }) });
  const stderr = (await t2.say("alice", "!run python\n```py\nnope\n```")).join("\n");
  assert.match(stderr, /· errors/);
  assert.match(stderr, /exit 2/);

  const t3 = await started("", { execute: () => ({ compile: {}, run: { stdout: "", stderr: "", output: "", code: 0 } }) });
  assert.match((await t3.say("alice", "!run python\n```py\npass\n```")).join("\n"), /\*Ran without any output\.\*/);

  const t4 = await started();
  t4.bot.fetch = async () => { throw new Error("connection refused"); };
  assert.deepEqual(await t4.say("alice", "!run python\n```py\nprint(1)\n```"), ["❌ I couldn't reach the code runner. An owner can check Run code → Piston server."]);
});

test("piston: whitelist answers and rate limits use Python's wording", async () => {
  const t = await started();
  t.bot.fetch = async () => ({ status: 403, text: async () => JSON.stringify({ message: "this IP is not whitelisted" }) });
  assert.match((await t.say("alice", "!run python\n```py\nprint(1)\n```")).join("\n"), /Piston's public server only runs code for whitelisted bots since February 2026/);

  const t2 = await started("  runs_per_minute: 1\n");
  assert.match((await t2.say("alice", "!run python\n```py\nprint(1)\n```")).join("\n"), /▶️ python/);
  assert.match((await t2.say("alice", "!run python\n```py\nprint(2)\n```")).join("\n"), /^⏳ That's a lot of runs\. Try again in \d+s\.$/);
});

test("piston: only the configured channels and DMs when allowed", async () => {
  const t = await started('  channels: ["elsewhere"]\n');
  assert.deepEqual(await t.say("alice", "!run python\n```py\nprint(1)\n```"), []);
  const t2 = await started("  allow_dms: false\n");
  const dm = { id: "m-dm", content: "!run python\n```py\nprint(1)\n```", author: t2.people.alice.user, member: null, guild: null, channel: t2.channel };
  assert.deepEqual(await sayAs(t2, dm), []);
});

test("piston: !rundel deletes the last answer, and a missing one says so", async () => {
  const t = await started();
  assert.deepEqual(await t.say("alice", "!rundel"), ["❌ Nothing of yours to delete."]);
  await sayAs(t, { id: "m-input", content: "!run python\n```py\nprint(1)\n```" });
  const answer = t.messages.at(-1);
  assert.equal(pistonOf(t.bot).last.get("npub1alice").input, "m-input");
  assert.deepEqual(await t.say("alice", "!rundel"), []);
  assert.equal(pistonOf(t.bot).last.has("npub1alice"), false);
  assert.equal(t.channel.messages.has(answer.id), false);
});

test("piston: editing the !run message reruns it, deleting it removes the answer", async () => {
  const t = await started("", { execute: (n) => ({ compile: {}, run: { stdout: n > 2 ? "second\n" : "first\n", stderr: "", output: n > 2 ? "second\n" : "first\n", code: 0 } }) });
  const input = { id: "m-edit", content: "!run python\n```py\nprint(1)\n```", author: t.people.alice.user, member: t.people.alice, guild: t.guild, channel: t.channel };
  await t.bot.onMessage(input);
  const answer = t.messages.at(-1);
  assert.match(t.sent.at(-1).embeds[0].description, /first/);

  t.bot.client.emit("messageUpdate", null, { ...input, content: "!run python\n```py\nprint(2)\n```" });
  await new Promise((r) => setTimeout(r, 30));
  assert.match(answer.payload.embeds[0].description, /second/);

  t.bot.client.emit("messageDelete", { id: "m-edit" });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(t.channel.messages.has(answer.id), false);
  assert.equal(pistonOf(t.bot).last.size, 0);
});

test("piston: source files pick the language, and the response cache is reused", async () => {
  const t = await started();
  const file = { name: "main.py", size: 12, read: async () => Buffer.from("print('hi')\n") };
  const out = (await sayAs(t, { id: "m-file", content: "!run", attachments: new Map([["a", file]]), author: t.people.alice.user, member: t.people.alice, guild: t.guild, channel: t.channel })).join("\n");
  assert.match(out, /▶️ python 3\.10\.0/);
  assert.equal(t.calls.filter((c) => c.url.endsWith("/runtimes")).length, 1);

  const bad = { name: "x.py", size: 3, read: async () => Buffer.from([0xff, 0xfe, 0xfd]) };
  const replies = await sayAs(t, { id: "m-bad", content: "!run", attachments: new Map([["b", bad]]), author: t.people.alice.user, member: t.people.alice, guild: t.guild, channel: t.channel });
  assert.deepEqual(replies, ["❌ That file isn't text."]);

  const huge = { name: "big.py", size: 70000, read: async () => Buffer.alloc(0) };
  assert.deepEqual(await sayAs(t, { id: "m-huge", content: "!run", attachments: new Map([["c", huge]]), author: t.people.alice.user, member: t.people.alice, guild: t.guild, channel: t.channel }), ["❌ That file is too big (the limit is 64 KB)."]);
});

test("piston: boilerplate, settings metadata and the dashboard panel", () => {
  assert.match(addBoilerplate("java", "System.out.println(1);"), /public class temp extends Object \{public static void main\(String\[\] args\) \{/);
  assert.match(addBoilerplate("rust", "println!(\"hi\");"), /fn main\(\) \{/);
  assert.match(addBoilerplate("go", "fmt.Println(1)"), /package main[\s\S]*func main\(\) \{/);
  assert.equal(addBoilerplate("python", "print(1)"), "print(1)");

  const m = meta();
  assert.equal(m.name, "piston");
  assert.equal(m.label, "Run code");
  assert.equal(m.group, "Utility");
  assert.equal(m.fields.length, 10);
  assert.deepEqual(DEFAULTS.channels, []);

  const fake = { config: { get: () => ({}), prefix: "!", dataDir: "/tmp" }, fetch: null };
  piston.setup(fake, {});
  const panel = piston.dashboardPanel(null, "npub1owner");
  assert.equal(typeof piston.dashboardPanel, "function");
  assert.deepEqual(piston.dashboardPage, { label: "Run code", icon: "▶️", scope: "bot", owner_only: true });
  assert.equal(panel.title, "Run code");
  assert.equal(panel.refresh, 30);
  assert.ok(panel.sections.some((s) => s.type === "text" && s.text.includes("whitelisted")));
  piston.teardown(fake, {});
});
