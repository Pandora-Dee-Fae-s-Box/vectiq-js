// cogs/leveling.py: XP for chatting, levels, role rewards and a leaderboard. (The Python bot also draws rank
// cards as images; vectiq-js sends the text version it falls back to.)
import { embed, fail, nameOf, ok } from "../utils/embeds.js";
import { CheckFailure } from "../commands.js";
import { xpForLevel } from "../stores/index.js";

export const bar = (done, total, width = 14) => {
  const filled = total <= 0 ? 0 : Math.round((width * done) / total);
  return "█".repeat(filled) + "░".repeat(width - filled);
};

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
}

export default {
  name: "leveling",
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
      },
    },
    {
      name: "resetxp", help: "Reset a member's XP.", perms: ["ManageRoles"], args: ["member:member"],
      async run(ctx, member) {
        ctx.bot.stores.levels.reset(String(ctx.guild.id), String(member.id));
        await ctx.send(ok(`Reset ${nameOf(member)}.`));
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
    { name: "levelcurve", help: "How much XP each level takes.", run: (ctx) => ctx.send([1, 5, 10, 20, 30, 50].map((n) => `level ${n}: ${xpForLevel(n)} XP`).join("\n")) },
  ],
};
