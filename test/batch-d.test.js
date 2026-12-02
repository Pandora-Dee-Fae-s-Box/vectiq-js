import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setup, ALICE } from "./fake.js";
import { domainsIn, parseList, listed } from "../src/modules/linksafety.js";
import { TicTacToe, Connect4, Slots, Trivia, payout } from "../src/games/index.js";
import { referee, gameOf } from "../src/modules/games.js";
import { dhash, hamming } from "../src/imagecheck.js";

async function started(yaml) {
  const t = setup(yaml);
  await t.bot.applySettings();
  return t;
}
/** Post a message as someone with attachments; true if it was deleted. */
async function post(t, who, content, attachments = []) {
  let deleted = false;
  const m = t.people[who];
  const atts = new Map(attachments.map((a, i) => [`a${i}`, a]));
  await t.bot.onMessage({ content, author: m.user, member: m, guild: t.guild, channel: t.channel, attachments: atts, delete: async () => (deleted = true) });
  return deleted;
}

test("link safety: lists, allow and block", async () => {
  assert.deepEqual(domainsIn("see https://www.Evil.example.com/x and good.org."), ["evil.example.com", "good.org"]);
  const list = parseList("# c\n0.0.0.0 ads.bad.net\n||track.io^\n*.scam.biz\nnot a domain\n");
  assert.deepEqual([...list].sort(), ["ads.bad.net", "scam.biz", "track.io"]);
  assert.equal(listed("x.y.scam.biz", list), "scam.biz");
  const t = await started("modules:\n  linksafety: true\nlinksafety:\n  lists: [https://lists.test/a]\n  block: [blocked.example]\n  allow: [ok.scam.biz]\n");
  t.bot.fetch = async () => new Response("scam.biz\n");
  await t.bot.linkSafety.ready;
  t.people.mod.permissions.has = (p) => ["ManageGuild", "ManageMessages"].includes(p);
  assert.match((await t.say("mod", "!linksafety update")).join("\n"), /1 blocked sites loaded/);
  assert.equal(await post(t, "alice", "free coins at http://login.scam.biz now"), true);
  assert.match(JSON.stringify(t.sent.at(-1)), /alice: that link isn't safe/);
  assert.equal(await post(t, "alice", "ok.scam.biz is fine"), false);
  assert.equal(await post(t, "alice", "blocked.example"), true);
  assert.equal(await post(t, "mod", "http://scam.biz"), false, "staff aren't checked");
  assert.match((await t.say("mod", "!linksafety check scam.biz")).join(), /Blocked: scam\.biz is on a blocklist/);
});

test("image guard: block a picture and its resized copy goes", async () => {
  const sharp = (await import("sharp")).default;
  const png = readFileSync(new URL("../src/games/apps/trivia/icon.png", import.meta.url));
  const big = await sharp(png).resize(400, 400).jpeg().toBuffer();
  assert.ok(hamming(await dhash(png), await dhash(big)) <= 6);
  const t = await started("modules:\n  imageguard: true\n");
  const att = (data, name) => ({ name, extension: name.split(".").pop(), download: async () => data });
  t.people.mod.permissions.has = (p) => p === "ManageMessages";
  const before = t.sent.length;
  await t.bot.onMessage({ content: "!imageguard block spam", author: t.people.mod.user, member: t.people.mod, guild: t.guild, channel: t.channel, attachments: new Map([["a", att(png, "x.png")]]), delete: async () => {} });
  assert.match(JSON.stringify(t.sent.slice(before)), /Blocked 1 picture\(s\): #1/);
  assert.equal(await post(t, "alice", "look", [att(big, "y.jpg")]), true);
  assert.match(JSON.stringify(t.sent.at(-1)), /that picture isn't allowed here/);
});

test("games: the rules, and the referee pays the winner", async () => {
  const set = { winner_coins: 50, draw_coins: 10, trivia_coins_per_point: 10, slots_max_bet: 1000 };
  const a = { npub: "npub1a", name: "A", addr: "a" }, b = { npub: "npub1b", name: "B", addr: "b" };
  const g = new TicTacToe(null, set);
  await g.handle(a, { t: "join" });
  assert.equal((await g.handle(a, { t: "move", i: 0 })).error, "Waiting for an opponent.");
  await g.handle(b, { t: "join" });
  for (const [p, i] of [[a, 0], [b, 3], [a, 1], [b, 4]]) await g.handle(p, { t: "move", i });
  const won = await g.handle(a, { t: "move", i: 2 });
  assert.equal(won.state.winner, "X");
  assert.deepEqual(won.state.line, [0, 1, 2]);
  assert.deepEqual(won.outcomes.map((o) => [o.player.npub, o.won, o.coins]), [["npub1a", true, 50], ["npub1b", false, 0]]);
  const c = new Connect4(null, set);
  await c.handle(a, { t: "join" }), await c.handle(b, { t: "join" });
  for (const col of [0, 1, 0, 1, 0, 1]) await c.handle(c.turn === "R" ? a : b, { t: "move", col });
  assert.equal((await c.handle(a, { t: "move", col: 0 })).state.winner, "R");
  assert.equal(payout(["💎", "💎", "💎"], 10), 300);
  assert.equal(payout(["🍒", "🍒", "🍋"], 10), 12);
  let coins = 100;
  const bank = { balance: async () => coins, adjust: async (_, n) => (coins += n) };
  const s = new Slots(bank, set, { rng: () => 5 });
  const spin = await s.handle(a, { t: "spin", bet: 10 });
  assert.deepEqual(spin.state.reels, ["💎", "💎", "💎"]);
  assert.equal(coins, 390);
  let now = 0;
  const tr = new Trivia(null, set, { rng: () => 0, clock: () => now });
  await tr.handle(a, { t: "join" });
  await tr.handle(a, { t: "start" });
  await tr.handle(a, { t: "answer", i: tr.current.answer });
  for (let r = 0; r < 8; r++) { now += 20; await tr.tick(now); now += 20; await tr.tick(now); }
  assert.equal(tr.finished, true);
  assert.equal(gameOf({ file_name: "vectiq-connect4.xdc" }), "connect4");

  const t = await started();
  const ref = referee(t.bot);
  const sent = [];
  const events = [
    { type: "data", verified_sender: ALICE, json: () => ({ t: "join", addr: "x" }) },
    { type: "data", verified_sender: null, json: () => ({ t: "move", i: 0 }) },
  ];
  const session = { app: { message_id: "m1", chat_id: "chan1" }, send: async (p) => sent.push(p), async *[Symbol.asyncIterator]() { yield* events; } };
  await ref.host(session, "tictactoe");
  assert.equal(sent[1].seats.X.addr, "x");
  assert.match(sent.at(-1).msg, /Verifying your identity/);
  await ref.settle({ name: "tictactoe", title: "Tic-Tac-Toe" }, "guild1", { player: { npub: ALICE }, won: true, coins: 50, note: "won" });
  assert.match((await t.say("alice", "!gamestats")).join(), /tictactoe/);
  assert.match((await t.say("alice", "!balance")).join(), /50/);
  let shared = null;
  t.channel.sendMiniApp = async (path) => ((shared = path), { message_id: "m2", chat_id: "chan1" });
  t.bot.client.miniApps = { join: async () => ({ app: { message_id: "m2" }, send: async () => {}, async *[Symbol.asyncIterator]() {} }) };
  assert.match((await t.say("alice", "!game c4")).join("\n"), /Connect Four\*\* is ready/);
  assert.match(shared, /vectiq-connect4\.xdc$/);
  assert.match((await t.say("alice", "!game tictacto")).join("\n"), /Tic-Tac-Toe/);
});
