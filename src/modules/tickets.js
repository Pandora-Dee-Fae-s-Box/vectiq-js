// cogs/tickets.py: private support channels with claim, close and a stored transcript.
import { embed, fail, nameOf, ok } from "../utils/embeds.js";
import { CheckFailure } from "../commands.js";
import { reactionInfo } from "../utils/reactions.js";

function isStaff(bot, member) {
  const p = member?.permissions;
  if (p?.has?.("ManageChannels") || p?.has?.("Administrator")) return true;
  const ref = bot.config.get("tickets.support_role", "");
  const role = ref ? bot.findRole(member.guild, ref) : null;
  return !!(role && member.roles?.cache?.has(role.id));
}

async function close(bot, channel, guild, closer, reason, reply) {
  const t = bot.stores.tickets.byChannel(String(channel.id));
  if (!t) return reply(fail("This isn't a ticket channel."));
  if (String(closer.id) !== t.user_id && !isStaff(bot, closer)) return reply(fail("Only the opener or staff can close this."));
  if (!bot.stores.tickets.close(t.id, String(closer.id))) return reply(fail("Already closed."));
  const lines = bot.stores.tickets.transcript(t.id);
  bot.emitEvent(guild, "tickets", `Ticket #${t.id} closed`, `${lines.length} message(s). ${reason}`);
  if (bot.config.get("tickets.log_channel")) {
    await bot.logTo(guild, bot.config.get("tickets.log_channel"), `Ticket #${t.id} closed`, `**By:** ${nameOf(closer)}\n**Messages saved:** ${lines.length}\n**Reason:** ${reason || "none"}\nRead it with \`tickets transcript ${t.id}\`.`);
  }
  await reply(ok(`Ticket #${t.id} closed. ${lines.length} message(s) were saved.`));
  await channel.delete().catch(() => {});
}

export default {
  name: "tickets",
  check(ctx) {
    if (!ctx.guild) throw new CheckFailure("Tickets work inside a community.");
  },
  events: {
    async messageCreate(bot, message) {
      if (message.author?.bot || !message.guild || !bot.config.get("tickets.transcripts", true)) return;
      const t = bot.stores.tickets.byChannel(String(message.channel.id));
      if (t && t.status === "open" && message.content) bot.stores.tickets.log(t.id, String(message.author.id), message.content);
    },
    /** React with the close emoji (default 🔒) inside a ticket to close it. */
    async messageReactionAdd(bot, reaction, user) {
      const emoji = bot.config.get("tickets.close_emoji", "🔒");
      const r = reactionInfo(reaction, user);
      if (!emoji || r.emoji !== emoji || !r.guild || r.userId === String(bot.client.user?.id)) return;
      const member = r.guild.members.resolve(r.userId);
      if (!r.channel || !member || !bot.stores.tickets.byChannel(String(r.channel.id))) return;
      await close(bot, r.channel, r.guild, member, "closed by reaction", (t) => r.channel.send(t));
    },
  },
  commands: [
    {
      name: "tickets", aliases: ["ticket"], help: "Support tickets.",
      run: (ctx) => ctx.send("`ticket open <subject>` · `ticket close` · `ticket claim` · `ticket list`"),
      subcommands: [
        {
          name: "open", aliases: ["new", "create"], help: "Open a private ticket channel.", args: ["subject:rest=Support"],
          async run(ctx, subject) {
            const bot = ctx.bot;
            const gid = String(ctx.guild.id);
            const uid = String(ctx.author.id);
            const limit = bot.config.get("tickets.max_open_per_user", 2);
            if (bot.stores.tickets.openCount(gid, uid) >= limit) return ctx.send(fail(`You already have ${limit} open ticket(s).`));
            const role = bot.findRole(ctx.guild, bot.config.get("tickets.support_role", ""));
            const catName = bot.config.get("tickets.category", "");
            const category = catName ? [...ctx.guild.channels.cache.values()].find((c) => c.type === 4 && c.name?.toLowerCase() === catName.toLowerCase()) : null;
            const t = bot.stores.tickets.create(gid, uid, subject.slice(0, 100));
            const name = `ticket-${String(t.id).padStart(4, "0")}`;
            let channel;
            try {
              // Vector private channels: only people given access (and admins) see them.
              channel = await ctx.guild.channels.create({ name, topic: subject.slice(0, 100), private: true, parent: category?.id });
              for (const who of [ctx.author, ...(role?.members?.values?.() ?? [])]) await channel.grantAccess(who).catch(() => {});
            } catch (e) {
              bot.stores.tickets.close(t.id, String(bot.client.user?.id));
              return ctx.send(fail(`I couldn't create the ticket channel (${e.message}). Give me a role with Manage Channels.`));
            }
            bot.stores.tickets.setChannel(t.id, String(channel.id));
            const closeEmoji = bot.config.get("tickets.close_emoji", "🔒");
            const hint = closeEmoji ? `\`ticket close\` or react ${closeEmoji} ends it.` : "`ticket close` ends it.";
            const welcome = await channel.send({ embeds: [embed(`Ticket #${t.id}`, `<@${uid}> opened: **${subject}**\nStaff will be with you soon. ${hint}`, { footer: "staff: `ticket claim`" })] });
            if (closeEmoji) await welcome.react(closeEmoji).catch(() => {});
            bot.emitEvent(ctx.guild, "tickets", `Ticket #${t.id} opened`, `${nameOf(ctx.author)}: ${subject}`);
            if (bot.config.get("tickets.log_channel")) await bot.logTo(ctx.guild, bot.config.get("tickets.log_channel"), `Ticket #${t.id} opened`, `**By:** ${nameOf(ctx.author)}\n**Subject:** ${subject || "none"}`);
            await ctx.send(ok(`Ticket #${t.id} created: #${channel.name}`));
          },
        },
        {
          name: "claim", help: "Staff: take this ticket.",
          async run(ctx) {
            const t = ctx.bot.stores.tickets.byChannel(String(ctx.channel.id));
            if (!t) return ctx.send(fail("This isn't a ticket channel."));
            if (!isStaff(ctx.bot, ctx.author)) return ctx.send(fail("Only staff can claim tickets."));
            if (!ctx.bot.stores.tickets.claim(t.id, String(ctx.author.id))) return ctx.send(fail("Already claimed or closed."));
            await ctx.send(ok(`${nameOf(ctx.author)} is handling this ticket.`));
          },
        },
        { name: "close", help: "Close the ticket (the opener or staff).", args: ["reason:rest?"], run: (ctx, reason) => close(ctx.bot, ctx.channel, ctx.guild, ctx.author, reason, (t) => ctx.send(t)) },
        {
          name: "list", help: "Open tickets.",
          async run(ctx) {
            if (!isStaff(ctx.bot, ctx.author)) return ctx.send(fail("Staff only."));
            const rows = ctx.bot.stores.tickets.openTickets(String(ctx.guild.id));
            await ctx.send({ embed: embed("Open tickets", rows.map((t) => `\`#${t.id}\` ${t.subject}` + (t.claimed_by ? " · claimed" : "")).join("\n") || "None 🎉") });
          },
        },
        {
          name: "transcript", help: "Staff: print a stored transcript.", args: ["ticket_id:int"],
          async run(ctx, id) {
            if (!isStaff(ctx.bot, ctx.author)) return ctx.send(fail("Staff only."));
            const t = ctx.bot.stores.tickets.get(id);
            if (!t || t.guild_id !== String(ctx.guild.id)) return ctx.send(fail("No such ticket."));
            const text = ctx.bot.stores.tickets.transcript(id).map((r) => `${r.author_id.slice(0, 10)}: ${r.content}`).join("\n") || "(empty)";
            await ctx.send(`**Ticket #${t.id}: ${t.subject}**\n\`\`\`\n${text.slice(0, 1800)}\n\`\`\``);
          },
        },
      ],
    },
  ],
};
