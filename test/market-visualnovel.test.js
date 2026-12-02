import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { setup } from "./fake.js";
import { MOODS, PLACES, clean, paginate, placeFrom, splitMood, systemPrompt } from "../src/modules/market/visualnovel/story.js";

const VN = fileURLToPath(new URL("../src/modules/market/visualnovel/index.js", import.meta.url));

/** The module's pictures, made here so nothing is downloaded: every background, expression and the chat overlay. */
async function pictures() {
  const dir = mkdtempSync(join(tmpdir(), "vn-assets-"));
  for (const sub of ["backgrounds", "sprites", "ui"]) mkdirSync(join(dir, sub), { recursive: true });
  const solid = (path, color, width = 8, height = 6, alpha = 1) =>
    sharp({ create: { width, height, channels: 4, background: { ...color, alpha } } }).png().toFile(path);
  for (const [place] of PLACES) await solid(join(dir, "backgrounds", `${place}.png`), { r: 20, g: 40, b: 20 }, 720, 540);
  for (const mood of MOODS) await solid(join(dir, "sprites", `${mood}.png`), { r: 80, g: 80, b: 90 }, 100, 140, 0.8);
  await solid(join(dir, "ui", "chat.png"), { r: 0, g: 0, b: 0 }, 720, 540, 0.5);
  return dir;
}

async function started(extra = "") {
  const assets = await pictures();
  const t = setup(`modules:\n  visualnovel: true\nvisualnovel:\n  assets_url: ${JSON.stringify(assets)}\n${extra}`);
  if (!t.bot.module("visualnovel")) {
    t.bot.registry.push({ name: "visualnovel", label: "Visual Novel", group: "Fun", help: "", default: false, provides: "", ported: true, builtin: true, file: VN, source: "built-in" });
  }
  await t.bot.applySettings();
  t.calls = [];
  t.reply = "[smile] Hello, Senpai.";
  t.bot.fetch = async (url, options = {}) => {
    t.calls.push({ url: String(url), body: options.body ? JSON.parse(options.body) : null });
    return { ok: true, status: 200, json: async () => ({ message: { content: t.reply } }) };
  };
  return t;
}

const lastCard = (t) => t.messages.at(-1)?.payload?.embeds?.[0] ?? null;
const lastPayload = (t) => t.messages.at(-1)?.payload ?? null;
const lastText = (t) => {
  const p = t.sent.at(-1);
  return typeof p === "string" ? p : p.content;
};

test("visualnovel: the story helpers match story.py", () => {
  assert.deepEqual(splitMood("[smug] Of course."), ["smug", "Of course."]);
  assert.equal(splitMood("Haha, that's funny!")[0], "laugh");
  assert.deepEqual(splitMood("[unknown] Really? no way"), ["shocked", "Really? no way"]);
  assert.equal(placeFrom("3"), "grove");
  assert.equal(placeFrom("take me to the greenhouse please"), "greenhouse");
  assert.equal(placeFrom("nowhere"), null);
  assert.equal(clean("*hi*  _there_ #tag"), "hi there tag");
  const pages = paginate(Array.from({ length: 12 }, (_, i) => `line ${i} of a long speech.`).join(" "));
  assert.ok(pages.length >= 2, "long answers are paged");
  assert.ok(pages.every((p) => p.split("\n").length <= 4), "no page holds more than four lines");
  assert.match(systemPrompt("Gwen", "She is kind.", "bridge", "Senpai"), /You are Gwen, a character in a visual novel/);
  assert.match(systemPrompt("Gwen", "She is kind.", "bridge", "Senpai"), /an old iron bridge in a park/);
});

test("visualnovel: !vn starts a conversation and stores the scene", async () => {
  const t = await started();
  const out = await t.say("alice", "!vn hi there");
  assert.equal(out.length, 1, "the card is the only reply");
  const card = lastCard(t);
  assert.equal(card.title, "🎀 Gwen · Bridge");
  assert.equal(card.description, "Hello, Senpai.");
  assert.match(card.footer.text, /Visual Novel · 🗺️ map · reply to keep talking/);
  assert.equal(card.image.url, "attachment://vn-bridge-smile.jpg");
  assert.equal(lastPayload(t).files[0].name, "vn-bridge-smile.jpg");
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].body.messages.at(-1).content, "hi there");
  assert.match(t.calls[0].body.messages[0].content, /You are Gwen/);
  const state = t.bot.loaded.get("visualnovel").state;
  const scene = state.store.scene(`guild1|${t.people.alice.id}`, "bridge");
  assert.equal(scene.mood, "smile");
  assert.deepEqual(scene.pages, ["Hello, Senpai."]);
  assert.equal(state.store.history(`guild1|${t.people.alice.id}`).length, 2);
  assert.deepEqual(t.reacts, ["🗺️"]);
});

test("visualnovel: !vn without a message shows the scene again, and !vnface previews an expression", async () => {
  const t = await started();
  await t.say("alice", "!vn hello");
  const before = t.calls.length;
  await t.say("alice", "!vn");
  assert.equal(t.calls.length, before, "it shows the stored scene without asking the model");
  assert.equal(lastCard(t).description, "Hello, Senpai.");

  await t.say("alice", "!vnface angry");
  assert.equal(lastCard(t).description, "(This is my angry face.)");
  const bad = await t.say("alice", "!vnface whatever");
  assert.deepEqual(bad, [`❌ Expressions: ${MOODS.join(", ")}`]);
});

test("visualnovel: going somewhere asks the model to walk there", async () => {
  const t = await started();
  const bad = await t.say("alice", "!vngo somewhere");
  assert.match(bad[0], /^❌ Where to\? 1\. bridge, 2\. swing, 3\. grove/);

  await t.say("alice", "!vngo grove");
  assert.match(t.calls.at(-1).body.messages.at(-1).content, /^\(We walk together to the grove: a quiet grove of tall red trees\.\)$/);
  assert.equal(lastCard(t).title, "🎀 Gwen · Grove");

  const again = await t.say("alice", "!vngo grove");
  assert.deepEqual(again, ["❌ You're already at the grove."]);
  await t.say("alice", "!vngo 2");
  assert.equal(lastCard(t).title, "🎀 Gwen · Swing");
});

test("visualnovel: the map, its reactions and page reactions", async () => {
  const t = await started();
  t.reply = "[laugh] " + Array.from({ length: 14 }, (_, i) => `This is line ${i} of a very long answer.`).join(" ");
  await t.say("alice", "!vn tell me a story");
  const card = lastCard(t);
  assert.match(card.footer.text, /◀️ ▶️ pages/);
  const chatId = t.messages.at(-1).id;

  await t.react("alice", chatId, "▶️");
  const page2 = t.bot.loaded.get("visualnovel").state.store.scene(`guild1|${t.people.alice.id}`, "bridge");
  assert.equal(page2.page, 1);

  await t.react("alice", chatId, "🗺️");
  const map = lastCard(t);
  assert.equal(map.title, "🗺️ Where to?");
  assert.equal(map.description, "You're at the bridge.");
  assert.match(map.footer.text, /react 1️⃣-7️⃣ to go · or !vngo <place>/);
  assert.deepEqual(t.reacts.slice(-7), ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣"]);
  const mapId = t.messages.at(-1).id;

  await t.react("alice", mapId, "5️⃣");
  assert.match(t.calls.at(-1).body.messages.at(-1).content, /walk together to the greenhouse/);
  assert.equal(lastCard(t).title, "🎀 Gwen · Greenhouse");

  // Somebody else's reaction on her screen is ignored.
  const calls = t.calls.length;
  await t.react("mod", mapId, "2️⃣");
  assert.equal(t.calls.length, calls);
});

test("visualnovel: replying to her screen keeps talking, and !vnreset forgets", async () => {
  const t = await started();
  await t.say("alice", "!vn hello");
  const screenId = t.messages.at(-1).id;
  await t.bot.dispatchEvent("messageCreate", {
    content: "I like it here", author: t.people.alice.user, member: t.people.alice, guild: t.guild, channel: t.channel,
    reference: { messageId: screenId }, delete: async () => {},
  });
  assert.equal(t.calls.at(-1).body.messages.at(-1).content, "I like it here");
  assert.equal(lastCard(t).description, "Hello, Senpai.");

  const reset = await t.say("alice", "!vnreset");
  assert.deepEqual(reset, ["✅ Gwen has forgotten your conversation. `!vn` to meet again."]);
  const state = t.bot.loaded.get("visualnovel").state;
  assert.equal(state.store.history(`guild1|${t.people.alice.id}`).length, 0);
});

test("visualnovel: listed channels chat without the command", async () => {
  const t = await started("  channels: [general]\n");
  await t.say("alice", "hello Gwen");
  assert.equal(t.calls.at(-1).body.messages.at(-1).content, "hello Gwen");
  assert.equal(lastCard(t).title, "🎀 Gwen · Bridge");
});

test("visualnovel: the model being unreachable says so", async () => {
  const t = await started();
  t.bot.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const out = await t.say("alice", "!vn hello");
  assert.deepEqual(out, ["❌ Gwen is lost in thought: I couldn't reach the AI model. An owner can check the Visual Novel settings."]);
  assert.match(t.bot.loaded.get("visualnovel").state.lastError, /HTTP 503/);
  const panel = await t.bot.loaded.get("visualnovel").def.dashboardPanel(t.guild, "npub1owner");
  assert.equal(panel.title, "Visual Novel");
  assert.match(panel.sections.at(-1).text, /Last problem: .*HTTP 503/);
});
