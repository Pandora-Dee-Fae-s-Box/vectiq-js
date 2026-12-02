// cogs/giveaways.py: timed giveaways; react 🎉 to enter, winners are drawn automatically.
import { embed, fail, ok } from "../utils/embeds.js";
import { DurationError, formatDuration, parseDuration } from "../utils/durations.js";
import { CheckFailure } from "../commands.js";
import { reactionInfo } from "../utils/reactions.js";

const JOIN = "🎉";
const now = () => Math.floor(Date.now() / 1000);
const mention = (guild, id) => (guild?.members.resolve(id) ? `<@${id}>` : id.slice(0, 12));

/** Post a giveaway in channel. */
export async function launch(bot, guild, channel, host, seconds, winners, prize) {
  const w = Math.min(Math.max(winners, 1), bot.config.get("giveaways.max_winners", 10));
  const g = bot.stores.giveaways.create(String(guild.id), String(channel.id), String(host.id), prize, w, now() + seconds);
  const msg = await channel.send({ embeds: [embed(`🎁 ${prize}`, `React with ${JOIN} to enter!\nEnds in **${formatDuration(seconds)}** · ${w} winner(s)\nHosted by <@${host.id}>`, { footer: `giveaway #${g.id}` })] });
  bot.stores.giveaways.setMessage(g.id, String(msg.id));
  await msg.react(JOIN);
  bot.emitEvent(guild, "giveaways", `Giveaway #${g.id}`, prize);
  return g;
}

async function announce(bot, g, winners) {
  const guild = bot.client.guilds.cache.get(g.guild_id);
  const ch = guild?.channels.resolve(g.channel_id);
  if (!ch) return;
  await ch.send(winners.length ? `🎉 Congratulations ${winners.map((w) => mention(guild, w)).join(" ")}! You won **${g.prize}**.` : `😢 Nobody entered the **${g.prize}** giveaway.`);
  bot.emitEvent(guild, "giveaways", `Giveaway #${g.id} ended`, g.prize);
}

function entry(bot, reaction, user, joining) {
  const r = reactionInfo(reaction, user);
  if (r.emoji !== JOIN || r.userId === String(bot.client.user?.id)) return;
  const g = bot.stores.giveaways.byMessage(r.messageId);
  if (!g || g.ended) return;
  joining ? bot.stores.giveaways.enter(g.id, r.userId) : bot.stores.giveaways.leave(g.id, r.userId);
}

const manage = (c) => ({ perms: ["ManageMessages"], ...c });

export default {
  name: "giveaways",
  check(ctx) {
    if (!ctx.guild) throw new CheckFailure("Giveaways work inside a community.");
  },
  setup(bot, state) {
    state.timer = setInterval(async () => {
      for (const g of bot.stores.giveaways.due()) await announce(bot, g, bot.stores.giveaways.finish(g.id)).catch(() => {});
    }, 15_000);
    state.timer.unref?.();
  },
  teardown: (bot, state) => clearInterval(state.timer),
  events: {
    messageReactionAdd: (bot, reaction, user) => entry(bot, reaction, user, true),
    messageReactionRemove: (bot, reaction, user) => entry(bot, reaction, user, false),
  },
  commands: [
    {
      name: "giveaway", aliases: ["gw"], help: "Timed giveaways.",
      run: (ctx) => ctx.send("`giveaway start <time> <winners> <prize>` · `end <id>` · `reroll <id>` · `cancel <id>` · `list`"),
      subcommands: [
        manage({
          name: "start", help: "`giveaway start 1h 2 Nitro` (time: 30m, 2h, 1d)", args: ["duration", "winners:int", "prize:rest"],
          async run(ctx, duration, winners, prize) {
            let seconds;
            try {
              seconds = parseDuration(duration);
            } catch (e) {
              if (e instanceof DurationError) return ctx.send(fail(e.message));
              throw e;
            }
            if (seconds < ctx.bot.config.get("giveaways.min_minutes", 1) * 60) return ctx.send(fail("That is too short."));
            await launch(ctx.bot, ctx.guild, ctx.channel, ctx.author, seconds, winners, prize);
          },
        }),
        manage({
          name: "end", help: "End a giveaway now.", args: ["giveaway_id:int"],
          async run(ctx, id) {
            const g = ctx.bot.stores.giveaways.get(id);
            if (!g || g.guild_id !== String(ctx.guild.id) || g.ended) return ctx.send(fail("No running giveaway with that id."));
            await announce(ctx.bot, g, ctx.bot.stores.giveaways.finish(g.id));
          },
        }),
        manage({
          name: "reroll", help: "Draw a new winner.", args: ["giveaway_id:int"],
          async run(ctx, id) {
            const g = ctx.bot.stores.giveaways.get(id);
            if (!g || g.guild_id !== String(ctx.guild.id) || !g.ended) return ctx.send(fail("That giveaway hasn't ended."));
            const pool = ctx.bot.stores.giveaways.entries(g.id);
            if (!pool.length) return ctx.send(fail("Nobody entered."));
            await ctx.send(`🎉 New winner: ${mention(ctx.guild, pool[Math.floor(Math.random() * pool.length)])}`);
          },
        }),
        manage({
          name: "cancel", help: "Cancel a giveaway.", args: ["giveaway_id:int"],
          async run(ctx, id) {
            const g = ctx.bot.stores.giveaways.get(id);
            if (!g || g.guild_id !== String(ctx.guild.id) || !ctx.bot.stores.giveaways.cancel(id)) return ctx.send(fail("No running giveaway with that id."));
            await ctx.send(ok("Cancelled."));
          },
        }),
        {
          name: "list", help: "Running giveaways.",
          run: (ctx) => ctx.send({ embed: embed("Running giveaways", ctx.bot.stores.giveaways.active(String(ctx.guild.id)).map((g) => `\`#${g.id}\` ${g.prize} · ends in ${formatDuration(Math.max(g.ends_at - now(), 0))}`).join("\n") || "None right now.") }),
        },
      ],
    },
  ],
};
