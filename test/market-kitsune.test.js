import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { setup, ALICE } from "./fake.js";
import { Store } from "../src/modules/market/kitsune/store.js";
import { guess, moodEmoji, splitLines, punctSplit } from "../src/modules/market/kitsune/text.js";
import { srtTime, srtText, frameRms, mouthFrom, blinkTrack, escapeFilterPath } from "../src/modules/market/kitsune/video.js";

const MOODS = ["happy", "mad", "neutral", "sad", "shy"];
const FRAMES = ["open_closed", "open_talk", "blink_closed", "blink_talk"];
let SPRITES;

before(async () => {
  SPRITES = mkdtempSync(join(tmpdir(), "kitsune-sprites-"));
  for (const mood of MOODS) {
    mkdirSync(join(SPRITES, mood), { recursive: true });
    for (const name of FRAMES) {
      await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 210, g: 80, b: 90, alpha: 1 } } })
        .webp()
        .toFile(join(SPRITES, mood, `${name}.webp`));
    }
  }
});

async function started(extra = "") {
  const t = setup(`modules:\n  kitsune: true\nkitsune:\n  sprites_url: ${JSON.stringify(SPRITES)}\n  ollama_host: http://ollama.test\n  model: test-model\n${extra}`);
  t.bot.registry.push({ name: "kitsune", label: "Kitsune", group: "Fun", help: "", default: false, provides: "", ported: true, builtin: true, source: "built-in", file: new URL("../src/modules/market/kitsune/index.js", import.meta.url).pathname });
  await t.bot.applySettings();
  assert.equal(t.bot.problems.kitsune, undefined, `kitsune didn't load: ${t.bot.problems.kitsune}`);
  return t;
}

const answerWith = (t, text) => {
  t.bot.fetch = async () => ({ status: 200, ok: true, text: async () => JSON.stringify({ message: { content: text } }) });
};
const text = (r) => r.filter(Boolean).join("\n");

test("kitsune: moods, sentences and subtitle times", () => {
  assert.equal(guess("Haha that's great, love it!"), "happy");
  assert.equal(guess("I hate spoilers, so annoying"), "mad");
  assert.equal(guess("that's sad, sorry"), "sad");
  assert.equal(guess("you're too nice, I blush"), "shy");
  assert.equal(guess("the weather is fine"), "neutral");
  assert.equal(guess("happy and angry"), "neutral"); // a tie between two moods
  assert.equal(moodEmoji("happy"), "😄");
  assert.equal(moodEmoji("shy"), "😳");
  assert.deepEqual(punctSplit("One. Two! Three?"), ["One.", "Two!", "Three?"]);
  assert.deepEqual(splitLines("Hi"), ["Hi"]);
  assert.ok(splitLines("word ".repeat(40)).every((l) => l.length <= 81));
  assert.equal(srtTime(3_723_004_000), "01:02:03,004");
  assert.equal(srtText([[0, 1_500_000, "Hi"]]), "1\n00:00:00,000 --> 00:00:01,500\nHi\n\n");
  assert.equal(escapeFilterPath("/tmp/a:b's.srt"), "/tmp/a\\:b\\'s.srt");
  // lip-sync tracks: loud samples open the mouth, held two frames, closing one frame in seven
  const rms = [0, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0];
  const mouth = mouthFrom(rms, 0.02);
  assert.equal(mouth.length, rms.length);
  assert.equal(mouth[0], false);
  assert.ok(mouth.some(Boolean));
  assert.equal(frameRms(new Array(22050).fill(0.5), 24).length, 25);
  assert.equal(blinkTrack(48, 16, () => 0).filter(Boolean).length, 3);
});

test("kitsune: memory, votes and modes in kitsune.db", () => {
  const dir = mkdtempSync(join(tmpdir(), "kitsune-db-"));
  const st = Store.open(join(dir, "kitsune.db"));
  st.append("npub1a", [["user", "hello"], ["assistant", "hi kit"]], "chan1");
  assert.equal(st.context("npub1a").exchanges, 1);
  assert.equal(st.context("npub1a").turns.length, 2);
  const turns = st.uncompacted("npub1a");
  assert.equal(st.compact("npub1a", "Likes foxes", turns[1].id), 2);
  assert.equal(st.memory("npub1a"), "Likes foxes");
  assert.equal(st.uncompacted("npub1a").length, 0);
  assert.equal(st.replyText("msg1"), null);
  st.rate("msg1", "npub1b", 1); // no logged reply yet: refused
  st.logReply("msg1", "npub1a", "hello", "hi kit", "happy", "chan1");
  assert.equal(st.replyText("msg1"), "hi kit");
  assert.ok(st.rate("msg1", "npub1b", 1));
  st.setMode("msg1", "video");
  assert.equal(st.mode("msg1"), "video");
  assert.deepEqual(st.stats(), { people: 1, text: 0, video: 1, up: 1, down: 0 });
  assert.equal(st.recent(5)[0].prompt, "hello");
  assert.equal(st.forget("npub1a"), 3);
  assert.equal(st.context("npub1a").exchanges, 0);
  st.close();
});

test("kitsune: talking, remembering and forgetting", async () => {
  const t = await started();
  assert.match(text(await t.say("alice", "!kit")), /Hm\? Say something, kit/);
  answerWith(t, "Haha, nice to see you, kit!");
  const reply = text(await t.say("alice", "!kit hello there"));
  assert.equal(reply, "Haha, nice to see you, kit!");
  assert.ok(t.reacts.includes("👍") && t.reacts.includes("👎"), "the answer gets vote buttons");
  const db = Store.open(join(t.config.dataDir, "kitsune", "kitsune.db"));
  assert.equal(db.context(ALICE).exchanges, 1);
  assert.equal(db.mode(t.messages.at(-1).id), "text");
  db.compact(ALICE, "Alice likes foxes.", 999);
  assert.match(text(await t.say("alice", "!kitmemory")), /What I remember about you:\n> Alice likes foxes\./);
  assert.match(text(await t.say("alice", "!kitforget")), /Forgotten\. Who are you again\?/);
  assert.match(text(await t.say("alice", "!kitforget")), /We haven't even talked yet, kit\./);
  db.close();
});

test("kitsune: !kitsune falls back to text when it can't make a video", async () => {
  const t = await started();
  answerWith(t, "Great to meet you!");
  const out = text(await t.say("alice", "!kitsune hello"));
  assert.match(out, /Great to meet you!/);
  assert.match(out, /-# No video: .+\./);
  const db = Store.open(join(t.config.dataDir, "kitsune", "kitsune.db"));
  assert.equal(db.mode(t.messages.at(-1).id), "text");
  db.close();
});

test("kitsune: chat channels, the channel filter and !kitprofile", async () => {
  const t = await started("  chat_channels: [general]\n  chat_mode: text\n");
  answerWith(t, "hey kit");
  assert.equal(text(await t.say("alice", "hello there")), "hey kit");
  assert.equal((await t.say("alice", "!ping")).length, 1); // commands stay commands

  const quiet = await started("  channels: [somewhere-else]\n");
  answerWith(quiet, "should not answer");
  assert.deepEqual(await quiet.say("alice", "!kit hello"), []);
  assert.deepEqual(await quiet.say("alice", "hello"), []);

  const profile = await started();
  assert.match(text(await profile.say("alice", "!kitprofile")), /Only the bot's owners can change the bot's profile\./);
  assert.match(text(await profile.say("owner", "!kitprofile")), /Done, I'm Kitsune now/);
  assert.equal(profile.bot.config.get("profile.name"), "Kitsune");
  assert.equal(profile.bot.stores.overrides.all()["profile.name"], "Kitsune");
});

test("kitsune: a reply carries on in the same mode, and !kitface sends a picture", async () => {
  const t = await started();
  answerWith(t, "Sure thing, kit.");
  await t.say("alice", "!kit tell me a story");
  const sent = t.messages.at(-1);
  answerWith(t, "And that's the end.");
  const again = t.sent.length;
  await t.bot.onMessage({ content: "go on", author: t.people.alice.user, member: t.people.alice, guild: t.guild, channel: t.channel, reference: { messageId: sent.id }, delete: async () => {} });
  assert.equal(t.sent.length, again + 1);
  assert.equal(text(t.sent.slice(again).map((p) => (typeof p === "string" ? p : p.content ?? ""))), "And that's the end.");

  const face = await t.say("alice", "!kitface happy");
  assert.match(text(face), /-# happy/);
});

test("kitsune: 👍 and 👎 votes are kept on her answers", async () => {
  const t = await started();
  answerWith(t, "Haha, glad you like it!");
  await t.say("alice", "!kit hello");
  const sent = t.messages.at(-1);
  const db = Store.open(join(t.config.dataDir, "kitsune", "kitsune.db"));
  await t.react("alice", sent.id, "👍");
  assert.equal(db.stats().up, 1);
  await t.react("alice", sent.id, "👍", false);
  assert.equal(db.stats().up, 0);
  await t.react("mod", sent.id, "👎");
  assert.equal(db.stats().down, 1);
  db.close();
});
