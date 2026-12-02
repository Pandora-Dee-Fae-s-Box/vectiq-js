// cogs/moderation.py: warnings, timeouts, kicks, bans, softbans, cleanup and slowmode.
import { embed, fail, nameOf, ok, short, table } from "../utils/embeds.js";
import { DurationError, formatDuration, parseDuration } from "../utils/durations.js";
import { CheckFailure } from "../commands.js";

const now = () => Math.floor(Date.now() / 1000);
const gidOf = (ctx) => String(ctx.guild.id);

export function isStaff(member) {
  try {
    if (member?.isOwner) return true;
    const p = member?.permissions;
    return !!(p?.has?.("ManageMessages") || p?.has?.("Administrator"));
  } catch {
    return false;
  }
}

/** Strip roles, kick, and escalate to a real ban when the count is reached (utils/softban.py). */
export async function kickOnSight(bot, guild, member, { count = true } = {}) {
  const gid = String(guild.id);
  const uid = String(member.id);
  const roles = [...(member.roles?.cache?.values?.() ?? [])].filter((r) => r.id !== guild.roles.everyone?.id);
  if (roles.length) await member.roles.remove(roles, "softbanned").catch(() => {});
  try {
    await member.kick("softbanned");
  } catch {
    return "failed";
  }
  if (!count) return "kicked";
  const kicks = bot.stores.gate.addKick(gid, uid);
  const limit = Number(bot.config.get("verification.softban_escalate", 3) || 0);
  if (limit && kicks >= limit) {
    try {
      await member.ban({ reason: `softbanned and came back ${kicks} times` });
      const text = `${member.displayName ?? uid} came back ${kicks} times`;
      bot.emitEvent(guild, "mod", "Softban became a ban", text);
      if (bot.config.get("moderation.log_channel")) await bot.logTo(guild, bot.config.get("moderation.log_channel"), "⛔ Softban became a ban", text);
      return "banned";
    } catch { /* keep the kick */ }
  }
  return "kicked";
}

/** Store a case and mirror it to the mod log. Used by every punishment. */
export async function record(bot, guild, user, moderator, action, reason, { expiresAt = null } = {}) {
  const c = bot.stores.moderation.add(String(guild.id), String(user.id), String(moderator.id), action, reason, { expiresAt });
  bot.emitEvent(guild, "mod", `Case #${c.id}`, `${nameOf(user)} · ${action} · ${reason || "no reason"}`);
  // vector-sdk-js has no ban event: say so ourselves (appeals invites the person to appeal)
  if (action === "ban" || action === "tempban") void bot.dispatchEvent("guildBanAdd", { guild, user });
  const ref = bot.config.get("moderation.log_channel", "");
  if (ref) await bot.logTo(guild, ref, `Case #${c.id}: ${action}`, `**User:** ${nameOf(user)}\n**Moderator:** ${nameOf(moderator)}\n**Reason:** ${reason || "none"}`);
  return c;
}

function canActOn(ctx, target) {
  if (String(target.id) === String(ctx.author.id)) return "You can't do that to yourself.";
  if (String(target.id) === String(ctx.bot.client.user?.id)) return "Nice try.";
  if (String(target.id) === String(ctx.guild.ownerId)) return "You can't do that to the community owner.";
  return null;
}

/** Apply moderation.warn_action when a member reaches the warning threshold. */
export async function escalate(bot, guild, member, count, moderator, reply) {
  const limit = bot.config.get("moderation.warn_threshold", 3);
  const action = bot.config.get("moderation.warn_action", "none");
  if (action === "none" || count < limit || count % limit) return;
  const minutes = bot.config.get("moderation.warn_action_minutes", 60);
  try {
    if (action === "timeout") {
      await member.timeout(minutes * 60_000, "warning threshold");
      await record(bot, guild, member, moderator, "timeout", `${count} warnings`, { expiresAt: now() + minutes * 60 });
    } else if (action === "kick") {
      await member.kick("warning threshold");
      await record(bot, guild, member, moderator, "kick", `${count} warnings`);
    } else if (action === "ban") {
      await member.ban({ reason: "warning threshold" });
      await record(bot, guild, member, moderator, "ban", `${count} warnings`);
    }
    await reply(`⚠️ ${nameOf(member)} reached ${count} warnings: ${action}.`);
  } catch (e) {
    await reply(fail(`Could not ${action} ${nameOf(member)}: ${e.message}`));
  }
}

/** Lift a ban or softban and close its cases. */
export async function liftBan(bot, guild, user, moderator, reason = "") {
  const gid = String(guild.id);
  const uid = String(user.id);
  const soft = bot.stores.gate.unsoftban(gid, uid);
  try {
    await guild.bans.remove(uid);
  } catch (e) {
    if (!soft) throw e;
  }
  for (const action of ["ban", "tempban"]) for (const c of bot.stores.moderation.forUser(gid, uid, { action, activeOnly: true })) bot.stores.moderation.deactivate(gid, c.id);
  return record(bot, guild, user, moderator, "unban", reason);
}

async function hide(message) {
  await message.delete().catch(() => {});
}

const mod = (perm, c) => ({ perms: [perm], guildOnly: true, ...c });

export default {
  name: "moderation",
  check(ctx) {
    if (!ctx.guild) throw new CheckFailure("Moderation commands only work inside a community.");
  },
  setup(bot, state) {
    state.lastPost = new Map();
    // Lift temporary bans and close out finished timeouts.
    state.timer = setInterval(async () => {
      for (const c of bot.stores.moderation.dueExpiries()) {
        const guild = bot.client.guilds.cache.get(c.guild_id);
        if (c.action === "tempban" && guild) await guild.bans.remove(c.user_id).catch(() => {});
        bot.stores.moderation.deactivate(c.guild_id, c.id);
      }
    }, 30_000);
    state.timer.unref?.();
  },
  teardown(bot, state) {
    clearInterval(state.timer);
  },
  events: {
    /** A softbanned member came back: take their roles and kick them again. */
    async guildMemberAdd(bot, member) {
      if (!bot.serves(member.guild) || isStaff(member)) return;
      if (bot.stores.gate.isSoftbanned(String(member.guild.id), String(member.id))) await kickOnSight(bot, member.guild, member);
    },
    async messageCreate(bot, message, state) {
      if (message.author?.bot || !message.guild || !bot.serves(message.guild)) return;
      const gid = String(message.guild.id);
      if (!isStaff(message.member) && bot.stores.gate.isSoftbanned(gid, String(message.author.id))) {
        await hide(message); // joined while the bot was offline
        return kickOnSight(bot, message.guild, message.member ?? message.author);
      }
      if (message.member?.permissions?.has?.("ManageMessages")) return;
      const cid = String(message.channel.id);
      const delay = bot.stores.settings.get(gid, `slowmode:${cid}`, 0);
      if (delay) {
        const key = `${cid}|${message.author.id}`;
        const t = performance.now() / 1000;
        if (t - (state.lastPost.get(key) ?? -Infinity) < delay) return hide(message);
        state.lastPost.set(key, t);
      }
    },
  },
  commands: [
    mod("ModerateMembers", {
      name: "warn",
      help: "Warn a member. Enough warnings trigger the action set in config.yaml.",
      args: ["member:member", "reason:rest?"],
      async run(ctx, member, reason) {
        const problem = canActOn(ctx, member);
        if (problem) return ctx.send(fail(problem));
        const c = await record(ctx.bot, ctx.guild, member, ctx.author, "warn", reason);
        const count = ctx.bot.stores.moderation.warnings(gidOf(ctx), String(member.id)).length;
        await ctx.send(ok(`Warned ${nameOf(member)} (case #${c.id}, warning ${count}).`));
        await escalate(ctx.bot, ctx.guild, member, count, ctx.author, (t) => ctx.send(t));
      },
    }),
    mod("ModerateMembers", {
      name: "warnings",
      aliases: ["infractions"],
      help: "List a member's active warnings.",
      args: ["member:member"],
      async run(ctx, member) {
        const rows = ctx.bot.stores.moderation.warnings(gidOf(ctx), String(member.id));
        if (!rows.length) return ctx.send(`${nameOf(member)} has no warnings.`);
        const body = rows.map((c) => `\`#${c.id}\` ${formatDuration(now() - c.created_at)} ago · ${c.reason || "no reason"}`).join("\n");
        await ctx.send({ embed: embed(`Warnings for ${nameOf(member)}`, body, { footer: `${rows.length} active` }) });
      },
    }),
    mod("ModerateMembers", {
      name: "delwarn",
      help: "Remove one warning by case number.",
      args: ["case_id:int"],
      async run(ctx, id) {
        const c = ctx.bot.stores.moderation.get(gidOf(ctx), id);
        if (!c || c.action !== "warn") return ctx.send(fail("No warning with that case number."));
        ctx.bot.stores.moderation.deactivate(gidOf(ctx), id);
        await ctx.send(ok(`Removed warning #${id}.`));
      },
    }),
    mod("ModerateMembers", {
      name: "clearwarns",
      help: "Clear all of a member's warnings.",
      args: ["member:member"],
      async run(ctx, member) {
        const n = ctx.bot.stores.moderation.clearWarnings(gidOf(ctx), String(member.id));
        await ctx.send(ok(`Cleared ${n} warning(s) for ${nameOf(member)}.`));
      },
    }),
    mod("ModerateMembers", {
      name: "timeout",
      aliases: ["mute"],
      help: "Time a member out: `timeout @user 30m spamming`.",
      args: ["member:member", "duration", "reason:rest?"],
      async run(ctx, member, duration, reason) {
        const problem = canActOn(ctx, member);
        if (problem) return ctx.send(fail(problem));
        let seconds;
        try {
          seconds = parseDuration(duration);
        } catch (e) {
          if (e instanceof DurationError) return ctx.send(fail(e.message));
          throw e;
        }
        const longest = ctx.bot.config.get("moderation.mute_max_days", 28) * 86400;
        if (seconds > longest) return ctx.send(fail(`The longest timeout is ${formatDuration(longest)}.`));
        await member.timeout(seconds * 1000, reason || undefined);
        const c = await record(ctx.bot, ctx.guild, member, ctx.author, "timeout", reason, { expiresAt: now() + seconds });
        await ctx.send(ok(`${nameOf(member)} timed out for ${formatDuration(seconds)} (case #${c.id}).`));
      },
    }),
    mod("ModerateMembers", {
      name: "untimeout",
      aliases: ["unmute"],
      help: "Lift a timeout.",
      args: ["member:member"],
      async run(ctx, member) {
        await member.timeout(null);
        for (const c of ctx.bot.stores.moderation.forUser(gidOf(ctx), String(member.id), { action: "timeout", activeOnly: true })) ctx.bot.stores.moderation.deactivate(gidOf(ctx), c.id);
        await ctx.send(ok(`Lifted the timeout on ${nameOf(member)}.`));
      },
    }),
    mod("KickMembers", {
      name: "kick",
      help: "Remove a member (they can rejoin with an invite).",
      args: ["member:member", "reason:rest?"],
      async run(ctx, member, reason) {
        const problem = canActOn(ctx, member);
        if (problem) return ctx.send(fail(problem));
        await member.kick(reason || undefined);
        const c = await record(ctx.bot, ctx.guild, member, ctx.author, "kick", reason);
        await ctx.send(ok(`Kicked ${nameOf(member)} (case #${c.id}).`));
      },
    }),
    mod("BanMembers", {
      name: "ban",
      help: "Ban a member.",
      args: ["member:member", "reason:rest?"],
      async run(ctx, member, reason) {
        const problem = canActOn(ctx, member);
        if (problem) return ctx.send(fail(problem));
        await member.ban({ reason: reason || undefined });
        const c = await record(ctx.bot, ctx.guild, member, ctx.author, "ban", reason);
        await ctx.send(ok(`Banned ${nameOf(member)} (case #${c.id}).`));
      },
    }),
    mod("KickMembers", {
      name: "softban",
      help: "Take their roles and kick them, and kick them again whenever they come back.",
      args: ["member:member", "reason:rest?"],
      async run(ctx, member, reason) {
        const problem = canActOn(ctx, member);
        if (problem) return ctx.send(fail(problem));
        const bot = ctx.bot;
        bot.stores.gate.softban(gidOf(ctx), String(member.id), reason || "softbanned", String(ctx.author.id));
        bot.emitEvent(ctx.guild, "mod", "Softbanned", `${member.displayName ?? member.id}: ${reason || "softbanned"}`);
        await kickOnSight(bot, ctx.guild, member, { count: false });
        const c = await record(bot, ctx.guild, member, ctx.author, "softban", reason);
        const limit = Number(bot.config.get("verification.softban_escalate", 3) || 0);
        await ctx.send(ok(`Softbanned ${nameOf(member)} (case #${c.id}).${limit ? ` After ${limit} returns it becomes a real ban.` : ""}`));
      },
    }),
    mod("BanMembers", {
      name: "tempban",
      help: "Ban for a while; Vectiq lifts it automatically.",
      args: ["member:member", "duration", "reason:rest?"],
      async run(ctx, member, duration, reason) {
        const problem = canActOn(ctx, member);
        if (problem) return ctx.send(fail(problem));
        let seconds;
        try {
          seconds = parseDuration(duration);
        } catch (e) {
          if (e instanceof DurationError) return ctx.send(fail(e.message));
          throw e;
        }
        await member.ban({ reason: reason || undefined });
        const c = await record(ctx.bot, ctx.guild, member, ctx.author, "tempban", reason, { expiresAt: now() + seconds });
        await ctx.send(ok(`Banned ${nameOf(member)} for ${formatDuration(seconds)} (case #${c.id}).`));
      },
    }),
    mod("BanMembers", {
      name: "unban",
      help: "Lift a ban or a softban.",
      args: ["user:user", "reason:rest?"],
      async run(ctx, user, reason) {
        await liftBan(ctx.bot, ctx.guild, user, ctx.author, reason);
        await ctx.send(ok(`Unbanned ${nameOf(user)}.`));
      },
    }),
    mod("BanMembers", {
      name: "bans",
      help: "List who is banned, with the reason.",
      async run(ctx) {
        const bans = [...(await ctx.guild.bans.fetch()).values()].slice(0, 50);
        if (!bans.length) return ctx.send(ok("Nobody is banned."));
        const rows = bans.map((b) => [nameOf(b.user ?? b), short(b.reason || "no reason")]);
        await ctx.send({ embed: embed(`Bans (${rows.length})`, table(rows), { footer: "!unban <user> lifts one" }) });
      },
    }),
    mod("Administrator", {
      name: "unbanall",
      help: "Lift every ban (type !unbanall confirm).",
      args: ["confirm?="],
      async run(ctx, confirm) {
        if (String(confirm).toLowerCase() !== "confirm") return ctx.send(fail("This lifts every ban. Run `!unbanall confirm` to do it."));
        const users = [...(await ctx.guild.bans.fetch()).values()].map((b) => b.user ?? b);
        let done = 0;
        for (const u of users) {
          try {
            await liftBan(ctx.bot, ctx.guild, u, ctx.author, "unbanall");
            done++;
          } catch { /* counted as not lifted */ }
        }
        await ctx.send(ok(`Lifted ${done} of ${users.length} bans.`));
      },
    }),
    mod("ModerateMembers", {
      name: "case",
      help: "Show one case.",
      args: ["case_id:int"],
      async run(ctx, id) {
        const c = ctx.bot.stores.moderation.get(gidOf(ctx), id);
        if (!c) return ctx.send(fail("No such case."));
        await ctx.send({ embed: embed(`Case #${c.id}: ${c.action}`, c.reason || "no reason given", { fields: [["User", short(c.user_id), true], ["Moderator", short(c.moderator), true], ["Active", c.active ? "yes" : "no", true]] }) });
      },
    }),
    mod("ModerateMembers", {
      name: "history",
      help: "Every case against a member.",
      args: ["member:member"],
      async run(ctx, member) {
        const rows = ctx.bot.stores.moderation.forUser(gidOf(ctx), String(member.id));
        if (!rows.length) return ctx.send(`${nameOf(member)} has a clean record.`);
        await ctx.send({ embed: embed(`History: ${nameOf(member)}`, table(rows.slice(0, 15).map((c) => [`#${c.id}`, c.action, (c.reason || "-").slice(0, 30)]), ["case", "action", "reason"])) });
      },
    }),
    mod("ModerateMembers", {
      name: "modlog",
      help: "The latest cases in this community.",
      args: ["limit:int=10"],
      async run(ctx, limit) {
        const rows = ctx.bot.stores.moderation.recent(gidOf(ctx), Math.min(Math.max(limit, 1), 25));
        await ctx.send({ embed: embed("Recent cases", rows.length ? table(rows.map((c) => [`#${c.id}`, c.action, short(c.user_id)]), ["case", "action", "user"]) : "Nothing yet.") });
      },
    }),
    mod("ManageMessages", {
      name: "purge",
      aliases: ["clear"],
      help: "Delete the last N messages here (max 100).",
      args: ["amount:int"],
      async run(ctx, amount) {
        const n = Math.min(Math.max(amount, 1), 100);
        const removed = await ctx.channel.bulkDelete(n + 1);
        await ctx.send({ content: ok(`Cleared ${Math.max((removed?.size ?? 0) - 1, 0)} message(s).`), deleteAfter: 8 });
      },
    }),
    mod("ManageChannels", {
      name: "lock",
      help: "Stop everyone from sending messages in this channel.",
      async run(ctx) {
        await ctx.channel.permissionOverwrites.edit(ctx.guild.roles.everyone, { SendMessages: false });
        await ctx.send("🔒 Channel locked.");
      },
    }),
    mod("ManageChannels", {
      name: "unlock",
      help: "Allow messages again.",
      async run(ctx) {
        await ctx.channel.permissionOverwrites.edit(ctx.guild.roles.everyone, { SendMessages: null });
        await ctx.send("🔓 Channel unlocked.");
      },
    }),
    mod("ManageChannels", {
      name: "slowmode",
      help: "Soft slowmode: Vectiq hides messages posted faster than this (0 turns it off).",
      args: ["seconds:int=0"],
      async run(ctx, seconds) {
        const s = Math.min(Math.max(seconds, 0), 21600);
        const key = `slowmode:${ctx.channel.id}`;
        if (s) {
          ctx.bot.stores.settings.set(gidOf(ctx), key, s);
          await ctx.send(ok(`Slowmode is ${s}s in this channel.`));
        } else {
          ctx.bot.stores.settings.unset(gidOf(ctx), key);
          await ctx.send(ok("Slowmode is off."));
        }
      },
    }),
  ],
};
