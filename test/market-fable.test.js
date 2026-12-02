import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { setup, ALICE, MOD } from "./fake.js";
import { Catalog, mergeGroup, stars, stealChance, wait, window } from "../src/modules/market/fable/engine.js";

const CATALOG = new Catalog();
const FABLE = fileURLToPath(new URL("../src/modules/market/fable/index.js", import.meta.url));

/** Fable's commands run without a picture download: the network is off, so cards fall back to text. */
async function offline(fn) {
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

async function started({ mods = "", fable = "  claim_cooldown_hours: 0\n" } = {}) {
  const t = setup(`modules:\n  fable: true\n${mods}fable:\n${fable}`);
  if (!t.bot.module("fable")) {
    t.bot.registry.push({ name: "fable", label: "Fable", group: "Fun", help: "", default: false, provides: "", ported: true, builtin: true, file: FABLE, source: "built-in" });
  }
  await t.bot.applySettings();
  return t;
}

const storeOf = (t) => t.bot.loaded.get("fable").state.store;
const cardOf = (t) => t.messages.at(-1).payload.embeds[0];
const textOf = (t, i = -1) => {
  const p = t.sent.at(i);
  return typeof p === "string" ? p : [p.embeds?.[0]?.title, p.embeds?.[0]?.description, ...(p.embeds?.[0]?.fields ?? []).map((f) => `${f.name}: ${f.value}`)].filter(Boolean).join("\n");
};

test("fable: the rules match engine.py", () => {
  assert.equal(stars(3), "★★★☆☆");
  assert.equal(CATALOG.chars.length, 2500);
  assert.equal(CATALOG.find("satoru gojou")[0].name, "Satoru Gojou");
  assert.equal(CATALOG.find("levi")[0].name, "Levi");
  assert.deepEqual(CATALOG.find(""), []);
  const rng = (x) => () => x;
  assert.equal(CATALOG.rollStars(rng(0), 1), 1);
  assert.equal(CATALOG.rollStars(rng(0.99), 1), 5);
  assert.equal(CATALOG.rollStars(rng(0), 5), 5);
  assert.equal(stealChance(1, 0), 50);
  assert.equal(stealChance(5, 31), 90);
  assert.deepEqual(window(1000, 0, 1), [true, 0]);
  assert.deepEqual(window(1000, 100, 1), [false, 2700]);
  assert.equal(wait(3660), "1h 01m");
  assert.equal(wait(75), "1m 15s");
  const oneStar = CATALOG.chars.filter((c) => c.stars === 1).slice(0, 5);
  assert.equal(mergeGroup(oneStar, 2).length, 5);
  assert.equal(mergeGroup(oneStar, 2, new Set([oneStar[0].id])), null);
  assert.equal(mergeGroup(oneStar, 1), null);
});

test("fable: !roll posts a claimable card and a reaction claims it", async () => {
  const t = await started();
  await offline(async () => {
    const out = (await t.say("alice", "!roll")).join("\n");
    assert.match(out, /★/);
    assert.match(out, /React here to claim/);
    const card = cardOf(t);
    assert.ok(CATALOG.find(card.title, 1).length);
    assert.equal(storeOf(t).ownedBy("guild1", ALICE).length, 0);

    await t.react("alice", t.messages.at(-1).id, "💖");
    assert.match(textOf(t), /✅ .*claimed .* from /);
    const owned = storeOf(t).ownedBy("guild1", ALICE);
    assert.deepEqual(owned, [CATALOG.find(card.title, 1)[0].id]);

    // the same roll cannot be claimed twice
    await t.react("mod", t.messages.at(-1).id, "💖");
    assert.equal(storeOf(t).ownedBy("guild1", MOD).length, 0);
  });
});

test("fable: the hourly allowance and !claim report cooldowns", async () => {
  const t = await started({ fable: "  rolls_per_hour: 1\n  claim_cooldown_hours: 3\n" });
  await offline(async () => {
    await t.say("alice", "!roll");
    await t.react("alice", t.messages.at(-1).id, "💖");
    assert.match((await t.say("alice", "!roll")).join("\n"), /No rolls left\. They come back in/);
    await t.say("mod", "!roll");
    assert.match((await t.say("alice", "!claim")).join("\n"), /can claim again in \*\*\d+h \d+m\*\*/);
    assert.match((await t.say("alice", "!tu")).join("\n"), /Rolls: \*\*0\/1\*\* · renew in /);
  });
});

test("fable: collection commands", async () => {
  const t = await started();
  const id = 127691;
  storeOf(t).claim("guild1", id, ALICE);
  await offline(async () => {
    assert.match((await t.say("alice", "!harem")).join("\n"), /🎴 alice's characters \(1\)[\s\S]*Satoru Gojou/);
    assert.match((await t.say("alice", "!harem 2")).join("\n"), /Satoru Gojou/);
    assert.match((await t.say("alice", "!im Satoru Gojou")).join("\n"), /Satoru Gojou|JUJUTSU/);
    assert.match((await t.say("mod", "!harem")).join("\n"), /has no characters yet/);
    assert.match((await t.say("alice", "!wish add Levi")).join("\n"), /✅ Wishing for \*\*Levi\*\*\. You get first pick/);
    assert.match((await t.say("alice", "!wish")).join("\n"), /💫 Your wishes[\s\S]*Levi/);
    assert.match((await t.say("alice", "!wish remove Levi")).join("\n"), /✅ No longer wishing for \*\*Levi\*\*\./);
    assert.match((await t.say("alice", "!party 1 Satoru Gojou")).join("\n"), /⚔️ Your party[\s\S]*1\. ★+ \*\*Satoru Gojou\*\*/);
    assert.match((await t.say("alice", "!party clear 1")).join("\n"), /1\. —/);
  });
});

test("fable: giving, trading and releasing", async () => {
  const t = await started({ mods: "  economy: true\n" });
  const store = storeOf(t);
  store.claim("guild1", 127691, ALICE); // Satoru Gojou
  store.claim("guild1", 45627, MOD); // Levi
  await offline(async () => {
    assert.match((await t.say("alice", `!givechar nostr:${MOD} Satoru Gojou`)).join("\n"), /✅ \*\*Satoru Gojou\*\* now belongs to mod\. 🎁/);
    assert.equal(store.owner("guild1", 127691), MOD);

    store.claim("guild1", 40, ALICE); // Luffy Monkey
    await t.say("alice", `!trade nostr:${MOD} Luffy Monkey / Levi`);
    assert.match(textOf(t), /🔁 Trade offer[\s\S]*Luffy Monkey[\s\S]*Levi[\s\S]*do you accept\?/);
    await t.react("mod", t.messages.at(-1).id, "✅");
    assert.match(textOf(t), /✅ Traded \*\*Luffy Monkey\*\* ↔ \*\*Levi\*\*\. 🔁/);
    assert.equal(store.owner("guild1", 40), MOD);
    assert.equal(store.owner("guild1", 45627), ALICE);

    await t.say("alice", "!divorce Levi");
    assert.match(textOf(t), /👋 Release[\s\S]*Levi[\s\S]*🪙 400/);
    await t.react("alice", t.messages.at(-1).id, "✅");
    assert.match(textOf(t), /✅ \*\*Levi\*\* is free again\. You got \*\*🪙 400\*\*/);
    assert.equal(store.owner("guild1", 45627), null);
  });
});

test("fable: stealing and merging", async () => {
  const t = await started({ fable: "  claim_cooldown_hours: 0\n  steal_cost: 0\n  steal_cooldown_hours: 0\n  allow_shop: false\n" });
  const store = storeOf(t);
  t.bot.loaded.get("fable").state.rng = () => 0; // always the lowest roll and a successful steal
  store.claim("guild1", 27, MOD); // Killua Zoldyck, 5★
  await offline(async () => {
    assert.match((await t.say("alice", "!steal Killua")).join("\n"), /✅ Stolen! \(\*\*\d+%\*\* chance\) \*\*Killua Zoldyck\*\* is yours now\. 🥷/);
    assert.equal(store.owner("guild1", 27), ALICE);

    for (const c of CATALOG.chars.filter((c) => c.stars === 1).slice(0, 5)) store.claim("guild1", c.id, MOD);
    t.bot.loaded.get("fable").state.pending.clear();
    await t.say("mod", "!merge 2");
    assert.match(textOf(t), /🧬 Merge[\s\S]*into a random \*\*2★\*\* character\?/);
    await t.react("mod", t.messages.at(-1).id, "✅");
    assert.match(textOf(t), /Merged from /);
    assert.equal(store.ownedBy("guild1", MOD).filter((id) => CATALOG.byId.get(id)?.stars === 2).length, 1);
  });
});

test("fable: coins, shop and daily", async () => {
  const t = await started({ mods: "  economy: true\n", fable: "  claim_cooldown_hours: 0\n" });
  t.bot.stores.economy.adjust("guild1", ALICE, 500, "test", { start: 0 });
  await offline(async () => {
    assert.match((await t.say("alice", "!fshop")).join("\n"), /🛒 Fable shop[\s\S]*`guarantee3` · \*\*🪙 300\*\*/);
    assert.match((await t.say("alice", "!fbuy guarantee3")).join("\n"), /✅ Bought \*\*guarantee3\*\* for 🪙 300\. You have 🪙 \d+ left\./);
    assert.match((await t.say("alice", "!tu")).join("\n"), /Next roll: \*\*3★ or better\*\*/);
    assert.match((await t.say("alice", "!fdaily")).join("\n"), /Fable uses your wallet/);
    assert.match((await t.say("alice", "!fbuy nope")).join("\n"), /No such item\. See `!fshop`\./);
  });

  const off = await started({ mods: "  economy: false\n", fable: "  claim_cooldown_hours: 0\n  daily_coins: 500\n" });
  await offline(async () => {
    assert.match((await off.say("alice", "!fdaily")).join("\n"), /✅ You got \*\*🪙 500\*\*\. You have 🪙 500\./);
    assert.match((await off.say("alice", "!fdaily")).join("\n"), /⏳ Come back in \*\*\d+h \d+m\*\* for more\./);
  });
});

test("fable: only in the configured channels, and the dashboard panel", async () => {
  const t = await started({ fable: "  claim_cooldown_hours: 0\n  channels: [announcements]\n" });
  await offline(async () => {
    assert.deepEqual(await t.say("alice", "!roll"), []);
    assert.deepEqual(await t.say("alice", "!fable"), []);
  });
  const def = t.bot.loaded.get("fable").def;
  assert.deepEqual(def.dashboardPage, { label: "Fable", icon: "🎴", scope: "bot", owner_only: true });
  const panel = def.dashboardPanel(t.guild, "npub1owner");
  assert.equal(panel.title, "Fable");
  assert.equal(panel.sections[0].type, "status");
  assert.ok(panel.sections[0].items.some((i) => i.label === "Characters"));
});
