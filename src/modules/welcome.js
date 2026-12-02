// cogs/welcome.py: welcome and leave messages.
import { nameOf } from "../utils/embeds.js";

export function render(template, guild, member) {
  return String(template)
    .replaceAll("{mention}", member?.id ? `<@${member.id}>` : nameOf(member))
    .replaceAll("{name}", nameOf(member))
    .replaceAll("{community}", guild.name)
    .replaceAll("{server}", guild.name)
    .replaceAll("{count}", String(guild.memberCount));
}

const channelOf = (bot, guild) => bot.findChannel(guild, bot.config.get("welcome.channel", "")) ?? guild.systemChannel;

export default {
  name: "welcome",
  events: {
    async guildMemberAdd(bot, member) {
      if (!bot.serves(member.guild)) return;
      bot.stores.activity.bump(String(member.guild.id), "", { joins: 1 });
      bot.emitEvent(member.guild, "joins", "Member joined", nameOf(member));
      const w = bot.config.section("welcome");
      const ch = channelOf(bot, member.guild);
      if (w.enabled && ch) await ch.send(render(w.message, member.guild, member));
      if (w.dm_message) await member.send(render(w.dm_message, member.guild, member)).catch(() => {});
    },
    async guildMemberRemove(bot, member) {
      if (!bot.serves(member.guild)) return;
      bot.stores.activity.bump(String(member.guild.id), "", { leaves: 1 });
      bot.emitEvent(member.guild, "leaves", "Member left", nameOf(member));
      const w = bot.config.section("welcome");
      const ch = bot.findChannel(member.guild, w.leave_channel ?? "") ?? channelOf(bot, member.guild);
      if (w.enabled && w.leave_message && ch) await ch.send(render(w.leave_message, member.guild, member));
    },
  },
  commands: [
    {
      name: "testwelcome", help: "Preview the welcome message.", guildOnly: true, perms: ["ManageGuild"],
      run: (ctx) => ctx.send(render(ctx.bot.config.get("welcome.message"), ctx.guild, ctx.author)),
    },
  ],
};
