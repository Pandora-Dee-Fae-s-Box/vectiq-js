import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, member } from "./fake.js";
import { build, problems, write } from "../src/modules/sentire/config.js";
import { OFFICIAL_NPUB } from "../src/modules/sentire/roles.js";
import { Sentire } from "../src/modules/sentire.js";

async function started(yaml) {
  const t = setup(yaml);
  for (const name of ["sentire", "sentire_official"]) if (t.bot.module(name)) t.bot.module(name).ported = true;
  await t.bot.applySettings();
  return t;
}

test("sentire: sentinel.toml from the settings", () => {
  const toml = build(
    {
      name: "Sentinel", mod_channel: "mod-log", banned_words: ["spam", "*bad*"], blocked_links: ["*.Evil.example"],
      arm: { delete: true, raid: true }, ladder: { warn_at: 1, kick_at: 10, ban_at: 20, decay_half_life_hours: 24 },
      vision: { enabled: true, provider: "openai", model: "llava" }, extra: { dashboard: { port: 9 } },
    },
    { communities: ["guild1"], modChannel: "logs" },
  );
  assert.equal(toml.bot.nsec_env, "SENTINEL_NSEC");
  assert.deepEqual(toml.bot.communities, ["guild1"]);
  assert.equal(toml.bot.mod_channel, "logs");
  assert.equal(toml.bot.profile.name, "Sentinel");
  assert.equal(toml.arm.delete, true);
  assert.equal(toml.arm.warn, false);
  assert.deepEqual(toml.rules.words[0].patterns, ["spam", "*bad*"]);
  assert.deepEqual(toml.rules.links[0].domains, ["evil.example"]);
  assert.deepEqual(toml.ladder.steps.map((s) => [s.at, s.response]), [[1, "warn"], [10, "kick"], [20, "ban"]]);
  assert.deepEqual(toml.vision.communities, ["guild1"]);
  assert.equal(toml.extra, undefined);
  assert.equal(toml.dashboard.port, 9);

  const text = build({ vision: { enabled: false } }, { communities: ["*"], modChannel: "" });
  assert.deepEqual(text.vision, { enabled: false });
  assert.equal(text.bot.mod_channel, undefined);

  const dir = mkdtempSync(join(tmpdir(), "sentire-"));
  const path = join(dir, "sentinel.toml");
  assert.equal(write(path, toml), true);
  assert.match(readFileSync(path, "utf8"), /^# Written by Vectiq[\s\S]*\[\[rules\.words\]\]\nid = "vectiq-words"/);
  assert.equal(write(path, toml), false, "unchanged files aren't rewritten");
});

test("sentire: settings Sentire would refuse are explained", () => {
  const bad = problems({
    ladder: { warn_at: 0, kick_at: 1, ban_at: 2 }, raid: { response: "yeet" },
    word_gravity: "bad", vision: { provider: "nope" },
  });
  assert.deepEqual(bad, [
    "sentire.ladder: warn_at < kick_at < ban_at, all above 0",
    "sentire.raid.response must be one of report, kick, ban",
    "sentire.word_gravity must be one of note, minor, serious, grave",
    "sentire.vision.provider must be openai or tee",
  ]);
  assert.deepEqual(problems({}), []);
});

test("sentire: status, log and invite without a binary", async () => {
  const t = await started("modules:\n  sentire: true\nsentire:\n  binary: /nonexistent/sentinel\n");
  assert.equal(t.bot.problems.sentire, undefined);
  t.people.mod.permissions.has = (p) => p === "ManageGuild";

  const status = (await t.say("mod", "!sentire")).join("\n");
  assert.match(status, /Sentire[\s\S]*\*\*State:\*\* 🔴 not running/);
  assert.match(status, /\*\*Armed:\*\* nothing \(it only watches and reports\)/);
  assert.match(status, /\*\*Pictures:\*\* not checked/);
  assert.match(status, /\*\*This community:\*\* watched/);
  assert.doesNotMatch(status, /\*\*Vector ID:\*\*/);
  assert.match((await t.say("mod", "!sentire invite")).join("\n"), /Sentire isn't running yet, so I don't know its Vector ID/);

  // The dashboard page: the same status, with its buttons.
  const def = t.bot.loaded.get("sentire").def;
  assert.deepEqual(def.dashboardPage, { label: "Sentire", icon: "⛨", scope: "community" });
  const panel = await def.dashboardPanel(t.guild, "npub1owner");
  assert.equal(panel.title, "Sentire");
  assert.equal(panel.sections[0].items[0].value, "Not running");
  assert.equal(panel.sections[0].items[2].value, "Yes");
  assert.ok(panel.sections.some((s) => s.type === "actions" && s.items.some((a) => a.id === "restart")));
  assert.ok(panel.sections.some((s) => s.type === "log" && Array.isArray(s.lines)));
  assert.equal((await t.say("mod", "!sentire log")).join("\n"), "```\nnothing yet\n```");
  assert.match((await t.say("alice", "!sentire")).join("\n"), /missing Manage Server permission/);

  const s = new Sentire(t.bot);
  await s.boot();
  assert.match(s.note, /Sentire isn't installed yet\. Run `vectiq --install-sentire`/);
  const st = s.status();
  assert.equal(st.running, false);
  assert.equal(st.binary, "");
  assert.match(st.error, /isn't installed yet/);
  assert.deepEqual(st.armed, []);
  assert.deepEqual(st.communities, ["guild1"]);
  assert.match((await t.say("owner", "!sentire restart")).join("\n"), /❌ Sentire isn't installed yet/);
});

test("sentire (official): invite, role and permissions", async () => {
  const t = await started("modules:\n  sentire_official: true\nsentire_official:\n  role: Sentinel\n  delete: true\n  kick: true\n  ban: false\n");
  assert.equal(t.bot.problems.sentire_official, undefined);
  t.people.mod.permissions.has = (p) => p === "ManageGuild";

  const status = (await t.say("mod", "!sentire")).join("\n");
  assert.match(status, /Sentire-001:\*\* not in this community/);
  assert.match(status, new RegExp(`Vector ID:\\*\\* \`${OFFICIAL_NPUB}\``));
  assert.match(status, /Its role:\*\* Sentinel \(not given yet\)/);
  assert.match(status, /May:\*\* delete, kick/);

  // The dashboard page: not here yet, so it offers the invite button.
  const def = t.bot.loaded.get("sentire_official").def;
  assert.deepEqual(def.dashboardPage, { label: "Sentire", icon: "⛨", scope: "community" });
  const panel = await def.dashboardPanel(t.guild, "npub1owner");
  assert.equal(panel.title, "Sentire (official)");
  assert.equal(panel.sections[0].items[0].value, "Not invited");
  assert.equal(panel.sections[1].items[0].id, "invite");

  let invited = null;
  t.guild.invite = async (npub) => (invited = npub);
  assert.match((await t.say("mod", "!sentire invite")).join("\n"), /Invited Sentire-001\. When it joins I'll give it the \*\*Sentinel\*\* role\./);
  assert.equal(invited, OFFICIAL_NPUB);

  // It joins: a role exists but with the wrong powers, so it is updated and given to the member.
  const official = member(t.guild, OFFICIAL_NPUB, "Sentire-001");
  let edited = null;
  const role = {
    id: "r-sentinel", name: "Sentinel", permissions: { bitfield: 0n },
    edit: async (options) => { edited = options.permissions; role.permissions = options.permissions; return role; },
  };
  t.guild.roles.cache.set(role.id, role);
  assert.match((await t.say("mod", "!sentire invite")).join("\n"), /Sentire is here; I updated the \*\*Sentinel\*\* role\./);
  assert.ok(edited, "the role's permissions were updated");
  assert.equal(edited.has("ManageMessages"), true);
  assert.equal(edited.has("KickMembers"), true);
  assert.equal(edited.has("BanMembers"), false);
  assert.equal(official.roles.cache.has(role.id), true);
  assert.match((await t.say("mod", "!sentire")).join("\n"), /Its role:\*\* Sentinel ✅/);
});
