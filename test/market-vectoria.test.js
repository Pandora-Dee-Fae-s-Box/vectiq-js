import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setup } from "./fake.js";
import { store } from "../src/modules/market/vectoria/index.js";
import { rateArgs, sayable } from "../src/modules/market/vectoria/video.js";

const FILE = fileURLToPath(new URL("../src/modules/market/vectoria/index.js", import.meta.url));
const ANSWER = "Call sendUpdate with a payload. That updates the mini app.";

async function started({ channels = null } = {}) {
  const t = setup(`modules:\n  vectoria: true\nvectoria:\n  model: test-model\n  ollama_host: http://127.0.0.1:9\n  compact_after: 8\n${channels ? `  channels: ${JSON.stringify(channels)}\n` : ""}`);
  t.bot.registry.push({ name: "vectoria", label: "Vectoria", group: "Fun", help: "", default: false, provides: "", ported: true, builtin: false, file: FILE });
  t.bot.fetch = async () => ({ status: 200, text: async () => JSON.stringify({ message: { content: ANSWER } }) });
  await t.bot.applySettings();
  return t;
}

test("vectoria: !vec answers in text, remembers the exchange and takes votes", async () => {
  const t = await started();
  assert.deepEqual(await t.say("alice", "!vec"), ["Ask me something! `!vec <question>` for text, `!vectoria <question>` for video."]);
  const replies = await t.say("alice", "!vec How do I send a message from a mini app?");
  assert.equal(replies.at(-1), ANSWER);
  const sent = t.messages.at(-1);
  assert.ok(t.reacts.includes("👍") && t.reacts.includes("👎"));

  const [memory, turns] = store(t.bot).context("npub1alice");
  assert.equal(memory, "");
  assert.deepEqual(turns.map((x) => x[0]), ["user", "assistant"]);
  assert.equal(store(t.bot).replyMode(sent.id), "text");

  assert.match((await t.say("alice", "!vecmemory")).join("\n"), /We've talked 1 time; I remember all of it, most recently “How do I send a message from a mini app\?”/);
  await t.react("alice", sent.id, "👍");
  assert.equal(store(t.bot).stats().up, 1);
  await t.react("alice", sent.id, "👍", false);
  assert.equal(store(t.bot).stats().up, 0);

  assert.deepEqual(await t.say("alice", "!vecforget"), ["Memory wiped. Hello, stranger."]);
  assert.deepEqual(store(t.bot).context("npub1alice")[1], []);
  assert.deepEqual(await t.say("alice", "!vecforget"), ["We haven't even talked yet."]);
});

test("vectoria: !vectoria falls back to text when videos can't be made, and says why", async () => {
  const t = await started();
  const replies = await t.say("alice", "!vectoria Say hi");
  assert.match(replies.at(-1), /Call sendUpdate with a payload\./);
  assert.match(replies.at(-1), /-# No video: .+\./);
  assert.ok(!t.reacts.includes("💻"), "no video means no 💻 reaction, like the Rust bot")
});

test("vectoria: replying to her answer keeps talking, in the same mode", async () => {
  const t = await started();
  await t.say("alice", "!vec How do I send a message?");
  const answer = t.messages.at(-1);
  const replies = [];
  const message = {
    id: "m-reply", content: "And with a file?", author: t.people.alice.user, member: t.people.alice,
    guild: t.guild, channel: t.channel, reference: { messageId: answer.id },
    reply: async (text) => (replies.push(text), { id: "m-answer2", react: async () => {} }),
  };
  await t.bot.onMessage(message);
  assert.equal(replies.at(-1), ANSWER);
  assert.equal(store(t.bot).context("npub1alice")[1].filter((x) => x[0] === "user").length, 2);
});

test("vectoria: only the configured channels and owners are served", async () => {
  const t = await started({ channels: ["elsewhere"] });
  assert.deepEqual(await t.say("alice", "!vec hi"), []);
  const t2 = await started();
  assert.deepEqual(await t2.say("alice", "!vecprofile"), ["Only the bot's owners can change its profile."]);
  assert.deepEqual(await t2.say("mod", "!vecvoice"), ["Only the bot's owners can build my voice."]);
  assert.deepEqual(await t2.say("owner", "!vecprofile"), ["✅ I'm Vectoria now: name, about text and picture. It can take a minute to show everywhere."]);
  assert.equal(t2.bot.config.get("profile.name"), "Vectoria");
  assert.equal(t2.bot.stores.overrides.all()["profile.about"], "Vector SDK and WebXDC expert. Ask me with !vec (text) or !vectoria (a short video).");
  assert.ok(existsSync(join(t2.bot.config.dataDir, "vectoria", "avatar.webp")));
});

test("vectoria: her sprite is sent as a file and the model's errors are reported", async () => {
  const t = await started();
  await t.say("alice", "!vecface");
  assert.ok(t.sent.at(-1).files?.[0]?.attachment);
  t.bot.fetch = async () => ({ status: 500, text: async () => "down" });
  const replies = await t.say("alice", "!vec anything");
  assert.deepEqual(replies, ["My brain's offline right now (I can't reach the model). Try again in a bit."]);
});

test("vectoria: SAM gets plain ASCII and the rate keeps the clip under the limit", () => {
  assert.equal(sayable("`webxdc` & npub — ok"), "web ex dee cee and en pub , ok");
  assert.deepEqual(rateArgs(10, 450), ["-crf", "31", "-maxrate", "318k", "-bufsize", "636k"]);
  assert.deepEqual(rateArgs(0, 450), ["-crf", "31"]);
});
