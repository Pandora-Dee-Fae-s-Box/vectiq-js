import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setup } from "./fake.js";
import {
  CATALOG, CATEGORIES, Matcher, addPhrase, chooseFile, norm, parseRules, removePhrase, resolveCategory,
} from "../src/modules/market/reactions/engine.js";

const REACTIONS = fileURLToPath(new URL("../src/modules/market/reactions/index.js", import.meta.url));

/** The module with one local picture in the happy folder, so no test touches the network. */
async function started({ yaml = "", picture = true } = {}) {
  const t = setup(`modules:\n  reactions: true\nreactions:\n  chance: 100\n  category_chance: 100\n${yaml}`);
  if (!t.bot.module("reactions")) {
    t.bot.registry.push({ name: "reactions", label: "Anime reactions", group: "Fun", help: "", default: false, provides: "", ported: true, builtin: true, file: REACTIONS, source: "built-in" });
  }
  await t.bot.applySettings();
  if (picture) {
    for (const category of CATEGORIES) {
      const dir = join(t.config.dataDir, "reactions", "images", category);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${category}-1.png`), Buffer.from("png"));
    }
  }
  return t;
}

const payload = (t, i = -1) => t.messages.at(i)?.payload;
const def = (t) => t.bot.loaded.get("reactions").def;

test("reactions: the rule engine matches engine.py", () => {
  assert.equal(norm("  Yay   GOOD news "), "yay good news");
  assert.equal(CATEGORIES.length, 15);
  assert.equal(Object.values(CATALOG).reduce((n, files) => n + files.length, 0), 210);
  assert.equal(resolveCategory("emb"), "embarrassed-nervous");
  assert.equal(resolveCategory("lunch break"), "lunch-break-time");
  assert.equal(resolveCategory("random"), "any");
  assert.equal(resolveCategory("*"), "any");
  assert.equal(resolveCategory("nope"), null);

  const [rules, problems] = parseRules("happy: yay, hooray\nsad@80: rip\n# off: x\nnope: hi\nbad line");
  assert.equal(rules.length, 2);
  assert.equal(rules[1].chance, 80);
  assert.deepEqual(rules[0].phrases, ["yay", "hooray"]);
  assert.deepEqual(problems, ["line 4: no category called “nope”", "line 5: expected “category: word, phrase”"]);

  assert.equal(addPhrase("happy: yay", "happy", "Good News"), "happy: yay, good news");
  assert.equal(addPhrase("sad@80: rip", "sad", "f in chat"), "sad@80: rip, f in chat");
  assert.equal(addPhrase("", "sad", "rip"), "sad: rip");
  assert.deepEqual(removePhrase("happy: yay, hooray", "happy", "yay"), ["happy: hooray", true]);
  assert.deepEqual(removePhrase("happy: yay", "happy", "yay"), ["", true]);
  assert.deepEqual(removePhrase("happy: yay", "happy", "nope"), ["happy: yay", false]);

  const words = new Matcher("happy: yay", { mode: "words", chance: 100 });
  assert.deepEqual(words.pick("yay!"), { category: "happy", why: "yay", source: "words", chance: 100 });
  assert.equal(words.pick("yayyy"), null);
  assert.equal(new Matcher("happy: yay", { mode: "words", chance: 100, wholeWords: false }).pick("yayyy").category, "happy");
  assert.equal(new Matcher("happy: yay", { mode: "words", chance: 0 }).pick("yay"), null);

  const mood = new Matcher("", { mode: "category", categoryChance: 100 });
  assert.equal(mood.pick("I am so sad today").category, "sad");
  assert.equal(new Matcher("", { mode: "category", categoryChance: 100, categories: ["angry"] }).pick("i am sad"), null);

  assert.equal(chooseFile("happy", ["happy-1.png"], { names: ["happy-1.png", "happy-2.png"] }), "happy-2.png");
  assert.equal(chooseFile("happy", [], { names: [] }), null);
});

test("reactions: a trigger word posts the picture, with the wording and footer", async () => {
  const t = await started();
  await t.say("alice", "yay");
  const p = payload(t);
  assert.equal(p.embeds[0].title, "😄 Happy");
  assert.equal(p.embeds[0].image.url, "attachment://happy-1.png");
  assert.match(p.embeds[0].footer.text, /^Anime reactions · “yay” · 100% chance$/);
  assert.equal(p.files[0].name, "happy-1.png");
  assert.equal(p.files[0].attachment.toString(), "png");
  assert.equal(t.bot.loaded.get("reactions").state.last, "happy (happy-1.png)");
  assert.equal(t.bot.loaded.get("reactions").state.sent, 1);
});

test("reactions: cooldown, length, prefix and channel filters", async () => {
  const t = await started();
  await t.say("alice", "yay");
  assert.equal(t.messages.length, 1);
  await t.say("alice", "yay");
  assert.equal(t.messages.length, 1, "the channel cooldown holds");

  const long = await started({ yaml: "  max_length: 20\n" });
  await long.say("alice", "yay ".repeat(10));
  assert.equal(long.messages.length, 0, "long messages are ignored");

  await long.say("alice", "!yay");
  assert.equal(long.messages.length, 0, "commands never trigger a reaction");

  const filtered = await started({ yaml: "  channels: [other]\n" });
  await filtered.say("alice", "yay");
  assert.equal(filtered.messages.length, 0, "only the configured channels");

  const here = await started({ yaml: "  channels: [general]\n" });
  await here.say("alice", "yay");
  assert.equal(here.messages.length, 1);
});

test("reactions: DMs only when allow_dms is on, and only in random/category mode", async () => {
  const t = await started();
  const dm = { id: "dm1", name: "dm", send: async (p) => dms.push(p) };
  const dms = [];
  await t.bot.onMessage({ content: "yay", author: t.people.alice.user, member: null, guild: null, channel: dm });
  assert.equal(dms.length, 0);

  const open = await started({ yaml: "  allow_dms: true\n" });
  const dm2 = { id: "dm2", name: "dm", send: async (p) => dms.push(p) };
  await open.bot.onMessage({ content: "yay", author: open.people.alice.user, member: null, guild: null, channel: dm2 });
  assert.equal(dms.length, 1);
  assert.equal(dms[0].embeds[0].title, "😄 Happy");
});

test("reactions: !react, !reactions and their wording", async () => {
  const t = await started();
  await t.say("alice", "!react happy");
  assert.equal(payload(t).embeds[0].title, "😄 Happy");
  assert.match(payload(t).embeds[0].footer.text, /asked for by alice$/);

  const bad = await t.say("alice", "!react nonsense");
  assert.match(bad[0], /^Categories: angry, calm-down,/);

  await t.say("alice", "!react emb");
  assert.equal(payload(t).embeds[0].title, "😅 Embarrassed Nervous");

  const info = (await t.say("alice", "!reactions")).join("\n");
  assert.match(info, /\*\*Reactions\*\* — mode both, words 100%, categories 100%, cooldown 20s/);
  assert.match(info, /Categories: angry, calm-down, confused/);
  assert.match(info, /• happy: yay, hooray, good news/);
});

test("reactions: owners add and remove trigger words, saved as overrides", async () => {
  const t = await started();
  assert.deepEqual(await t.say("alice", "!reactadd happy good vibes"), ["Only the bot's owners can change the triggers."]);
  assert.deepEqual(await t.say("owner", "!reactadd happy good vibes"), ["✅ Saved."]);
  assert.match(t.bot.config.get("reactions.triggers"), /happy: yay, hooray, good news, good vibes/);
  assert.match(t.bot.stores.overrides.all()["reactions.triggers"], /good vibes/);

  assert.deepEqual(await t.say("owner", "!reactremove happy good vibes"), ["✅ Saved."]);
  assert.doesNotMatch(t.bot.config.get("reactions.triggers"), /good vibes/);
  assert.deepEqual(await t.say("owner", "!reactremove sad nothere"), ["Nothing to change there."]);
  assert.deepEqual(await t.say("owner", "!reactadd"), [
    "Use `!reactadd happy good news`. Categories: angry, calm-down, confused, dance, embarrassed-nervous, happy, lunch-break-time, misc, no, pre-exercise, sad, smug, surprised, thinking, yes",
  ]);
});

test("reactions: online pictures are downloaded once and cached", async () => {
  const t = await started({ yaml: "  source: online\n  base_url: https://pics.test/base\n", picture: false });
  const real = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode("img").buffer };
  };
  try {
    await t.say("alice", "yay");
  } finally {
    globalThis.fetch = real;
  }
  const p = payload(t);
  assert.match(urls[0], /^https:\/\/pics\.test\/base\/happy\/[A-Za-z0-9._-]+$/);
  assert.equal(p.files[0].attachment.toString(), "img");
  assert.equal(t.bot.loaded.get("reactions").state.last.split(" (")[0], "happy");
});

test("reactions: the module meta and dashboard panel describe the settings", async () => {
  const t = await started();
  const meta = def(t).meta();
  assert.equal(meta.name, "reactions");
  assert.equal(meta.label, "Anime reactions");
  assert.equal(meta.group, "Fun");
  assert.equal(meta.fields.length, 16);
  assert.equal(meta.fields[0].path, "reactions.mode");
  assert.deepEqual(meta.fields[0].options, ["both", "words", "category"]);
  assert.equal(meta.fields.at(-1).type, "number");
  assert.equal(meta.fields.find((f) => f.path === "reactions.base_url").private, true);

  await t.say("alice", "yay");
  assert.equal(def(t).dashboardPage.scope, "bot");
  const panel = await def(t).dashboardPanel(t.guild, "npub1owner");
  assert.equal(panel.title, "Anime reactions");
  assert.equal(panel.refresh, 30);
  assert.equal(panel.sections[0].items[0].value, "both");
  assert.match(panel.sections[0].items[2].value, /15 on this computer/);
  assert.equal(panel.sections.at(-1).items[0].title, "happy");
});
