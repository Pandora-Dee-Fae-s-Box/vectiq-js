// cogs/leveling.py: XP for chatting, levels, role rewards and a leaderboard. (The Python bot also draws rank
// cards as images; vectiq-js sends the text version it falls back to.)
import { embed, fail, nameOf, ok } from "../utils/embeds.js";
import { CheckFailure } from "../commands.js";
import { xpForLevel } from "../stores/index.js";

export const bar = (done, total, width = 14) => {
  const filled = total <= 0 ? 0 : Math.round((width * done) / total);
  return "█".repeat(filled) + "░".repeat(width - filled);
};

/** Default level tiers and their color role settings. Colors are hex strings. */
const DEFAULT_COLOR_TIERS = [
  { min: 1, name: "Novice", color: "#99AAB5" },
  { min: 5, name: "Regular", color: "#3498DB" },
  { min: 10, name: "Veteran", color: "#2ECC71" },
  { min: 20, name: "Elite", color: "#F1C40F" },
  { min: 30, name: "Legend", color: "#9B59B6" },
  { min: 50, name: "Ascended", color: "#E74C3C" },
];

const MANAGED_KEY = "leveling.color_roles.managed_role_ids";

function colorTiers(bot) {
  const tiers = bot.config.get("leveling.color_roles.tiers", DEFAULT_COLOR_TIERS);
  return [...tiers].sort((a, b) => a.min - b.min);
}

function colorRoleEnabled(bot) {
  return bot.config.get("leveling.color_roles.enabled", false);
}

function colorRoleName(tier) {
  return tier.name;
}

function colorRoleColor(tier) {
  const raw = String(tier.color ?? "#99AAB5").replace(/^#/, "");
  const n = parseInt(raw, 16);
  return Number.isNaN(n) ? 0x99aab5 : n;
}

function managedRoleMap(bot, guild) {
  const raw = bot.stores.settings.get(guild.id, MANAGED_KEY, {});
  // Legacy format was a flat array of IDs; it only lived on main briefly and
  // was likely never deployed. Treat it as empty so we do not adopt random
  // roles by ID.
  if (Array.isArray(raw)) return {};
  if (!raw || typeof raw !== "object") return {};
  return { ...raw };
}

function setManagedRoleMap(bot, guild, map) {
  bot.stores.settings.set(guild.id, MANAGED_KEY, map);
}

function trackManagedRoleForTier(bot, guild, min, roleId) {
  const map = managedRoleMap(bot, guild);
  map[min] = roleId;
  setManagedRoleMap(bot, guild, map);
}

function tierForLevel(level, tiers) {
  const sorted = [...tiers].sort((a, b) => a.min - b.min);
  let match = null;
  for (const t of sorted) if (level >= t.min) match = t;
  return match;
}

async function ensureColorRole(bot, guild, tier) {
  const name = colorRoleName(tier);
  const color = colorRoleColor(tier);
  const disambiguatedName = `${name} · Lv${tier.min}`;
  const map = managedRoleMap(bot, guild);

  // 1. Prefer the role we already manage for this exact tier.
  const managedId = map[tier.min];
  if (managedId) {
    const role = bot.findRole(guild, managedId);
    if (role) {
      if (role.color !== color) {
        try {
          await role.edit({ color });
        } catch { /* keep existing color if we can't edit */ }
      }
      return role;
    }
    // Managed role was deleted; clean up the stale entry and fall through.
    delete map[tier.min];
    setManagedRoleMap(bot, guild, map);
  }

  // 2. If a same-named role already exists, do not adopt or recolor it.
  // Create a disambiguated role that we own instead.
  if (bot.findRole(guild, name)) {
    try {
      const role = await guild.roles.create({ name: disambiguatedName, color });
      trackManagedRoleForTier(bot, guild, tier.min, role.id);
      return role;
    } catch {
      return null;
    }
  }

  // 3. No conflict; create the clean role.
  try {
    const role = await guild.roles.create({ name, color });
    trackManagedRoleForTier(bot, guild, tier.min, role.id);
    return role;
  } catch {
    return null;
  }
}

async function applyColorRole(bot, guild, member, level) {
  if (!colorRoleEnabled(bot) || !member) return;
  const tiers = colorTiers(bot);
  const target = tierForLevel(level, tiers);

  let targetRole = null;
  if (target) targetRole = await ensureColorRole(bot, guild, target);

  const managedIds = new Set(Object.values(managedRoleMap(bot, guild)));
  const toRemove = [];
  for (const role of member.roles?.cache?.values?.() ?? []) {
    if (managedIds.has(role.id) && (!targetRole || role.id !== targetRole.id)) toRemove.push(role);
  }

  try {
    if (toRemove.length) await member.roles.remove(toRemove, `level ${level} color tier`);
    if (targetRole && !member.roles?.cache?.has(targetRole.id)) await member.roles.add(targetRole, `level ${level} color tier`);
  } catch { /* never lose a level-up over a role problem */ }
}

async function grantRewards(bot, guild, member, level) {
  const wanted = new Map(Object.entries(bot.config.get("leveling.rewards") ?? {}).map(([k, v]) => [Number(k), String(v)]));
  for (const [lvl, rid] of bot.stores.levels.rewards(String(guild.id))) wanted.set(lvl, rid);
  for (const [lvl, ref] of [...wanted].sort((a, b) => a[0] - b[0])) {
    if (lvl > level) break;
    try {
      let role = bot.findRole(guild, ref);
      if (!role && ref && !/^[a-z0-9]+$/i.test(ref)) continue;
      role = role ?? (await bot.ensureRole(guild, ref));
      if (!member.roles?.cache?.has(role.id)) await member.roles.add(role, `level ${lvl} reward`);
    } catch { /* never lose the level-up over a role problem */ }
  }
  await applyColorRole(bot, guild, member, level);
}

export default {
  name: "leveling",
  setup(bot) {
    for (const guild of bot.client.guilds?.cache?.values?.() ?? []) {
      const raw = bot.stores.settings.get(guild.id, MANAGED_KEY, {});
      // Legacy format was a flat array of IDs; it only lived on main briefly and
      // was likely never deployed. Treat it as empty and reset it to the new
      // map format so we do not adopt random roles by ID.
      if (Array.isArray(raw)) {
        console.log(`[leveling] discarded legacy flat-array managed_role_ids for guild ${guild.id}; re-create color roles to adopt the new format.`);
        setManagedRoleMap(bot, guild, {});
        continue;
      }
    }
  },
  check(ctx) {
    if (!ctx.guild) throw new CheckFailure("Leveling works inside a community.");
  },
  events: {
    async messageCreate(bot, message) {
      if (message.author?.bot || !message.guild || !bot.serves(message.guild)) return;
      if ((message.content ?? "").startsWith(bot.config.prefix)) return;
      const skip = new Set((bot.config.get("leveling.no_xp_channels", []) ?? []).map((c) => String(c).replace(/^#/, "").toLowerCase()));
      if (skip.has(String(message.channel.id)) || skip.has(String(message.channel.name ?? "").toLowerCase())) return;
      const lv = bot.config.section("leveling");
      const result = bot.stores.levels.award(String(message.guild.id), String(message.author.id), { xpMin: lv.xp_min, xpMax: lv.xp_max, cooldown: lv.cooldown_seconds });
      if (!result || !result[1]) return;
      const r = result[0];
      bot.emitEvent(message.guild, "levels", "Level up", `${nameOf(message.member ?? message.author)} reached level ${r.level}`);
      if (message.member) await grantRewards(bot, message.guild, message.member, r.level);
      if (lv.announce) {
        const target = bot.findChannel(message.guild, lv.announce_channel) ?? message.channel;
        await target.send(`🎉 <@${message.author.id}> reached **level ${r.level}**!`);
      }
    },
  },
  commands: [
    {
      name: "rank", aliases: ["level", "xp"], help: "Your level and XP.", args: ["member:member?"],
      async run(ctx, member) {
        const m = member ?? ctx.author;
        const r = ctx.bot.stores.levels.rank(String(ctx.guild.id), String(m.id));
        await ctx.send({ embed: embed(`${nameOf(m)}: level ${r.level}`, `\`${bar(r.intoLevel, r.levelSpan)}\` ${r.intoLevel}/${r.levelSpan} XP`, {
          fields: [["Rank", `#${r.position}`, true], ["Total XP", String(r.xp), true], ["Messages", String(r.messages), true]] }) });
      },
    },
    {
      name: "leaderboard", aliases: ["lb", "top"], help: "The most active members.", args: ["page:int=1"],
      async run(ctx, page) {
        const p = Math.max(page, 1);
        const rows = ctx.bot.stores.levels.leaderboard(String(ctx.guild.id), 8, (p - 1) * 8);
        if (!rows.length) return ctx.send("Nobody has any XP yet. Start chatting!");
        const lines = rows.map((r) => {
          const m = ctx.guild.members.resolve(r.userId);
          return `\`${String(r.position).padStart(2)}.\` ${m ? nameOf(m) : r.userId.slice(0, 12) + "…"}: level ${r.level} · ${r.xp} XP`;
        });
        await ctx.send({ embed: embed("Leaderboard", lines.join("\n"), { footer: `page ${p}` }) });
      },
    },
    {
      name: "givexp", help: "Give (or take) XP.", perms: ["ManageRoles"], args: ["member:member", "amount:int"],
      async run(ctx, member, amount) {
        const r = ctx.bot.stores.levels.addXp(String(ctx.guild.id), String(member.id), amount);
        await ctx.send(ok(`${nameOf(member)} now has ${r.xp} XP (level ${r.level}).`));
        await applyColorRole(ctx.bot, ctx.guild, member, r.level);
      },
    },
    {
      name: "resetxp", help: "Reset a member's XP.", perms: ["ManageRoles"], args: ["member:member"],
      async run(ctx, member) {
        ctx.bot.stores.levels.reset(String(ctx.guild.id), String(member.id));
        await ctx.send(ok(`Reset ${nameOf(member)}.`));
        await applyColorRole(ctx.bot, ctx.guild, member, 0);
      },
    },
    {
      name: "levelreward", help: "Roles given at levels.",
      async run(ctx) {
        const lines = [...ctx.bot.stores.levels.rewards(String(ctx.guild.id))].map(([lvl, rid]) => `level ${lvl}: ${ctx.guild.roles.resolve(rid)?.name ?? rid}`);
        await ctx.send(lines.join("\n") || "No role rewards yet. `levelreward add <level> <role>`");
      },
      subcommands: [
        {
          name: "add", help: "Give a role at a level.", perms: ["ManageRoles"], args: ["level:int", "role:rest"],
          async run(ctx, level, role) {
            const r = await ctx.bot.ensureRole(ctx.guild, role);
            ctx.bot.stores.levels.setReward(String(ctx.guild.id), level, String(r.id));
            await ctx.send(ok(`Level ${level} now grants **${r.name}**.`));
          },
        },
        {
          name: "remove", help: "Stop giving a role at a level.", perms: ["ManageRoles"], args: ["level:int"],
          run: (ctx, level) => ctx.send(ctx.bot.stores.levels.removeReward(String(ctx.guild.id), level) ? ok("Removed.") : fail("No reward at that level.")),
        },
      ],
    },
    {
      name: "colorroles",
      help: "Show or preview the automatic level color roles.",
      perms: ["ManageRoles"],
      args: ["action:str?"],
      async run(ctx, action) {
        const tiers = colorTiers(ctx.bot);
        const lines = tiers.map((t) => `Lv ${String(t.min).padStart(2)}+ → **${colorRoleName(t)}** (${t.color})`);
        if (action === "preview") {
          const preview = [];
          for (const t of tiers) {
            const role = await ensureColorRole(ctx.bot, ctx.guild, t);
            preview.push(`${role ? role.name : colorRoleName(t)}: ${role ? "created/found" : "could not create"}`);
          }
          return ctx.send({ embed: embed("Color roles preview", [...lines, "", "Status:", ...preview].join("\n")) });
        }
        await ctx.send({ embed: embed("Level color roles", lines.join("\n")) });
      },
    },
    { name: "levelcurve", help: "How much XP each level takes.", run: (ctx) => ctx.send([1, 5, 10, 20, 30, 50].map((n) => `level ${n}: ${xpForLevel(n)} XP`).join("\n")) },
  ],
};

export { applyColorRole, ensureColorRole, tierForLevel };
