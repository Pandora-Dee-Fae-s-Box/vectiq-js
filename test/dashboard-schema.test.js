import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACTIONS, FIELDS, GROUPS, MODULE_HELP, MODULE_LABEL, OPTION_HELP, WIZARD, WIZARD_ASK, WIZARD_HELLO,
  WIZARD_WHEN, applies, coerce, field, refresh, FieldError,
} from "../src/web/dashboard/schema.js";
import { Access, Actor, AREA_IDS, FULL, cleanLevels, canManage, areaOf, cleanNpub, merge } from "../src/web/dashboard/access.js";

const registry = [
  { name: "core", label: "Core", help: "", group: "Community", always: true, builtin: true, provides: "" },
  { name: "moderation", label: "Moderation", help: "Warnings, timeouts", group: "Safety", builtin: true, provides: "" },
  { name: "sentire", label: "Sentire", help: "Automod", group: "Safety", builtin: true, provides: "automod" },
  { name: "hello", label: "Hello", help: "Says hi", group: "Fun", builtin: false, provides: "", version: "1.2",
    fields: [field("hello.channel", "Channel", "channel"), field("hello.greeting", "Greeting", "text")] },
];

test("schema: the groups and fields match the Python dashboard", () => {
  const ids = GROUPS.map((g) => g.id);
  assert.deepEqual(ids.slice(0, 3), ["general", "profile", "modules"]);
  assert.ok(ids.includes("sentire_official") && ids.includes("verification") && ids.includes("dashboard"));
  assert.equal(FIELDS.prefix.type, "text");
  assert.deepEqual(FIELDS["verification.mode"].options, ["question", "button", "captcha"]);
  assert.equal(FIELDS["verification.mode"].restart, true);
  assert.deepEqual(FIELDS["moderation.warn_action"].options, ["timeout", "kick", "ban", "none"]);
  assert.deepEqual(FIELDS["linksafety.action"].options, ACTIONS);
  assert.equal(FIELDS["music.vote_skip_ratio"].min, 0.05);
  assert.equal(FIELDS["dashboard.port"].max, 65535);
  assert.equal(FIELDS["welcome.message"].type, "longtext");
  assert.equal(FIELDS["onboarding.role_menu"].type, "emoji_map");
});

test("schema: refresh adds module switches, plugin groups and wizard steps", () => {
  refresh(registry);
  assert.equal(MODULE_LABEL.sentire, "Sentire");
  assert.equal(MODULE_HELP.hello, "Says hi (plugin, 1.2)");
  assert.equal(MODULE_HELP.moderation, "Warnings, timeouts");
  assert.equal(FIELDS["modules.core"], undefined, "core parts are not switches");
  const mod = FIELDS["modules.sentire"];
  assert.equal(mod.type, "bool");
  assert.equal(mod.slot, "automod");
  assert.equal(mod.group, "Safety");
  assert.ok(GROUPS.some((g) => g.id === "plugin-hello" && g.plugin));
  assert.deepEqual(FIELDS["hello.channel"].path, "hello.channel");
  const wizard = WIZARD.find((s) => s.id === "plugin-hello");
  assert.deepEqual(wizard.paths, ["hello.channel", "hello.greeting"]);
  assert.deepEqual(Array.prototype.slice.call(WIZARD.find((s) => s.id === "features").paths), ["modules.moderation", "modules.sentire", "modules.hello"]);
  // every wizard path is a real setting
  for (const step of WIZARD) for (const p of step.paths) assert.ok(FIELDS[p], `missing ${p}`);
  for (const p of Object.keys(WIZARD_WHEN)) assert.ok(FIELDS[p], `missing when ${p}`);
  for (const p of Object.keys(OPTION_HELP)) assert.ok(FIELDS[p], `missing option help ${p}`);
  for (const p of Object.keys(WIZARD_ASK)) assert.ok(FIELDS[p], `missing ask ${p}`);
  assert.match(WIZARD_HELLO, /I'm Vectiq/);
  // refreshing again does not duplicate plugin groups
  refresh(registry);
  assert.equal(GROUPS.filter((g) => g.id === "plugin-hello").length, 1);
});

test("schema: applies only asks questions that matter", () => {
  const value = (p) => ({ "modules.verification": true, "verification.mode": "captcha", "verification.gate": "off" })[p];
  assert.equal(applies({ when: { "modules.verification": [true] } }, value), true);
  assert.equal(applies({ when: { "verification.mode": ["question"] } }, value), false);
  assert.equal(applies("verification.spam_kick", value), false);
  assert.equal(applies("verification.channel", value), true);
  assert.equal(applies("unknown.path", value), true);
});

test("schema: coerce every type, with Python's wording", () => {
  refresh(registry);
  assert.equal(coerce("verification.device_check", true), true);
  assert.throws(() => coerce("verification.device_check", "yes"), /Verified: must be on or off|must be on or off/);
  assert.equal(coerce("moderation.warn_threshold", "4"), 4);
  assert.equal(coerce("moderation.warn_threshold", 12.9), 12);
  assert.throws(() => coerce("moderation.warn_threshold", "many"), /must be a whole number/);
  assert.throws(() => coerce("moderation.warn_threshold", 0), /at least 1/);
  assert.throws(() => coerce("dashboard.port", 70000), /at most 65535/);
  assert.equal(coerce("imageguard.threshold", "0.7"), 0.7);
  assert.throws(() => coerce("imageguard.threshold", "high"), /must be a number/);
  assert.throws(() => coerce("imageguard.threshold", 2), /Remove at score: at most 1/);
  assert.equal(coerce("prefix", " ? "), "?");
  assert.equal(coerce("welcome.message", " hi "), " hi ");
  assert.throws(() => coerce("prefix", 5), /Command prefix: must be text/);
  assert.equal(coerce("moderation.warn_action", "kick"), "kick");
  assert.throws(() => coerce("moderation.warn_action", "shout"), /Warnings before action|pick one of timeout, kick, ban, none/);
  assert.deepEqual(coerce("events.reminders", "60\n 15 \n\n"), ["60", "15"]);
  assert.deepEqual(coerce("events.reminders", [60, " 15 "]), ["60", "15"]);
  assert.throws(() => coerce("events.reminders", 5), /must be a list/);
  assert.deepEqual(coerce("onboarding.role_menu", { "🎮": " Gamer ", "": "x", "🎨": "" }), { "🎮": "Gamer" });
  assert.throws(() => coerce("onboarding.role_menu", ["🎮"]), /emoji → role pairs/);
  assert.throws(() => coerce("nope.nope", 1), /not an editable setting/);
  assert.ok(new FieldError("x") instanceof Error);
});

function fakeGuild(ownerId, members) {
  const cache = new Map();
  const guild = {
    id: "g1", name: "Test", ownerId,
    roles: { cache: new Map() },
    members: { resolve: (id) => members.get(id) ?? null, cache },
  };
  for (const [id, m] of members) cache.set(id, m);
  return guild;
}
const person = (id, { admin = false, manage = false, roles = [] } = {}) => ({
  id, npub: id, displayName: id,
  permissions: { has: (p) => (admin && p === "Administrator") || (manage && p === "ManageGuild") },
  roles: { cache: new Map(roles.map((r) => [r, { id: r, name: r }])) },
});
function fakeBot(guild, owners = []) {
  return { config: { owners }, client: { guilds: { cache: new Map([[guild.id, guild]]) } }, serves: () => true };
}

test("access: npubs, presets and the route map", () => {
  const npub = "npub1" + "q".repeat(58);
  assert.equal(cleanNpub("nostr:" + npub.toUpperCase()), npub);
  assert.equal(cleanNpub("@npub1abc"), null);
  assert.equal(cleanNpub("npub1" + "b".repeat(58)), null, "b is not in bech32");
  assert.deepEqual(cleanLevels("moderator"), { overview: "view", members: "manage", moderation: "manage", tickets: "manage", onboarding: "view", audit: "view" });
  assert.deepEqual(cleanLevels({ overview: "manage", nope: "manage", members: "snoop" }), { overview: "manage" });
  assert.deepEqual(merge({ overview: "view" }, { overview: "manage", members: "view" }), { overview: "manage", members: "view" });
  assert.deepEqual(areaOf("GET", []), [null, false]);
  assert.deepEqual(areaOf("POST", ["members", "u1", "action"]), ["moderation", true]);
  assert.deepEqual(areaOf("GET", ["members", "u1", "roles"]), ["members", false]);
  assert.deepEqual(areaOf("GET", ["channels"]), ["", false]);
  assert.deepEqual(areaOf("POST", ["channels"]), ["structure", true]);
  assert.deepEqual(areaOf("POST", ["giveaways"]), ["giveaways", true]);
  assert.deepEqual(areaOf("GET", ["leaderboard.png"]), ["leveling", false]);
});

test("access: owners, community owners, admins and role grants", () => {
  const owner = person("npub1owner");
  const guildOwner = person("npub1guildowner");
  const admin = person("npub1admin", { admin: true, roles: ["r-admin"] });
  const helper = person("npub1helper", { roles: ["r-helper"] });
  const nobody = person("npub1nobody");
  const members = new Map([owner, guildOwner, admin, helper, nobody].map((m) => [m.id, m]));
  const guild = fakeGuild("npub1guildowner", members);
  assert.equal(canManage(guild, guildOwner), true);
  assert.equal(canManage(guild, admin), true);
  assert.equal(canManage(guild, person("npub1mg", { manage: true })), true);
  assert.equal(canManage(guild, nobody), false);

  const bot = fakeBot(guild, ["npub1owner"]);
  const rules = { g1: { admins: "moderator", roles: [
    { role_id: "r-admin", name: "Admin", areas: { structure: "manage" } },
    { role_id: "r-helper", name: "Helper", areas: { tickets: "manage", overview: "view" } },
  ] } };
  const store = { accessRules: () => rules };
  const access = new Access(bot).load(store);
  assert.deepEqual(access.levels(guild, "npub1owner"), FULL);
  assert.deepEqual(access.levels(guild, "npub1guildowner"), FULL);
  // admins get the configured admin preset, plus their role grants
  assert.equal(access.levels(guild, "npub1admin").members, "manage");
  assert.equal(access.levels(guild, "npub1admin").structure, "manage");
  assert.equal(access.levels(guild, "npub1admin").economy, undefined);
  assert.deepEqual(access.levels(guild, "npub1helper"), { tickets: "manage", overview: "view" });
  assert.deepEqual(access.levels(guild, "npub1nobody"), {});
  assert.equal(access.allows(guild, "npub1helper", "tickets", true), true);
  assert.equal(access.allows(guild, "npub1helper", "overview", false), true);
  assert.equal(access.allows(guild, "npub1helper", "overview", true), false);
  assert.equal(access.allows(guild, "npub1helper", "economy", false), false);
  assert.equal(access.allows(guild, "npub1helper", "", false), true, "any access sees the channel list");
  assert.equal(access.allows(guild, "npub1helper", null, false), false, "full access only");
  assert.equal(access.allows(guild, "npub1admin", null, false), false, "the admin preset isn't full");

  assert.deepEqual(access.communities().map((g) => g.id), ["g1"]);
  assert.deepEqual(access.manageable("npub1helper").map((g) => g.id), ["g1"]);
  assert.deepEqual(access.manageable("npub1nobody"), []);
  assert.equal(access.maySignIn("npub1helper"), true);
  assert.equal(access.maySignIn("npub1nobody"), false);
  assert.equal(access.canConfigure(guild, "npub1guildowner"), true);
  assert.equal(access.canConfigure(guild, "npub1admin"), false);
  assert.equal(access.guild("npub1helper", "g1"), guild);
  assert.equal(access.guild("npub1nobody", "g1"), null);
  const actor = access.actor("npub1nowhere");
  assert.ok(actor instanceof Actor);
  assert.equal(actor.id, "npub1nowhere");
  assert.equal(actor.mention, "nostr:npub1nowhere");
  assert.equal(access.actor("npub1helper", guild), helper);
});

test("access: with no owners configured, community owners count", () => {
  const guildOwner = person("npub1guildowner");
  const guild = fakeGuild("npub1guildowner", new Map([[guildOwner.id, guildOwner]]));
  const access = new Access(fakeBot(guild, []));
  assert.equal(access.isOwner("npub1guildowner"), true);
  assert.equal(access.isOwner("npub1stranger"), false);
  assert.deepEqual(access.levels(guild, "npub1guildowner"), FULL);
  assert.equal(access.levels(guild, "npub1guildowner").audit, "manage");
  assert.ok(AREA_IDS.includes("audit"));
});
