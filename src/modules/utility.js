// cogs/utility.py: user and community info, polls and activity analytics.
import { embed, fail, nameOf, short } from "../utils/embeds.js";

const NUMBERS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣"];

export default {
  name: "utility",
  events: {
    async messageCreate(bot, message) {
      if (message.guild && !message.author?.bot && bot.serves(message.guild)) bot.stores.activity.bump(String(message.guild.id), String(message.channel.id), { messages: 1 });
    },
  },
  commands: [
    {
      name: "userinfo", aliases: ["whois"], help: "Who someone is.", guildOnly: true, args: ["member:member?"],
      async run(ctx, member) {
        const m = member ?? ctx.author;
        const roles = [...(m.roles?.cache?.values?.() ?? [])].filter((r) => r.id !== ctx.guild.roles.everyone?.id).map((r) => r.name);
        await ctx.send({ embed: embed(nameOf(m), "", { fields: [["ID", short(m.id), true], ["Bot", m.user?.bot ? "yes" : "no", true], ["Roles", roles.join(", ") || "none", false]] }) });
      },
    },
    {
      name: "communityinfo", aliases: ["serverinfo", "community"], help: "About this community.", guildOnly: true,
      async run(ctx) {
        const g = ctx.guild;
        const text = [...g.channels.cache.values()].filter((c) => c.isTextBased?.()).length;
        await ctx.send({ embed: embed(g.name, "", { fields: [["Members", String(g.memberCount), true], ["Channels", String(text), true], ["Roles", String(g.roles.cache.size), true], ["ID", `\`${g.id}\``, false]] }) });
      },
    },
    {
      name: "poll", help: "`poll Best colour? | Red | Green | Blue` (up to 9 options).", guildOnly: true, args: ["spec:rest"],
      async run(ctx, spec) {
        const [question, ...options] = spec.split("|").map((p) => p.trim());
        if (options.length < 2 || options.length > 9 || !question) return ctx.send(fail("A question and 2 to 9 options, separated by |."));
        const msg = await ctx.send({ embed: embed(`📊 ${question}`, options.map((o, i) => `${NUMBERS[i]} ${o}`).join("\n")) });
        for (let i = 0; i < options.length; i++) await msg.react(NUMBERS[i]);
      },
    },
    {
      name: "analytics", aliases: ["activity"], help: "Messages, joins and leaves per day.", guildOnly: true, args: ["days:int=7"],
      async run(ctx, days) {
        const gid = String(ctx.guild.id);
        const rows = ctx.bot.stores.activity.daily(gid, Math.min(Math.max(days, 1), 30));
        if (!rows.length) return ctx.send("No activity recorded yet.");
        const busiest = ctx.bot.stores.activity.topChannels(gid).map((r) => `#${ctx.guild.channels.resolve(r.channel_id)?.name ?? short(r.channel_id)}: ${r.m}`);
        const peak = Math.max(...rows.map((r) => r.m || 0)) || 1;
        const lines = [...rows].reverse().map((r) => `\`${r.day}\` ${"▇".repeat(Math.max(1, Math.round((10 * (r.m || 0)) / peak)))} ${r.m || 0} msgs (+${r.j || 0}/-${r.l || 0})`);
        await ctx.send({ embed: embed(`Activity: last ${rows.length} day(s)`, lines.join("\n"), { fields: [["Busiest channels", busiest.join("\n") || "-", false]] }) });
      },
    },
  ],
};
