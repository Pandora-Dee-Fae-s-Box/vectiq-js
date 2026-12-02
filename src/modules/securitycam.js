// cogs/securitycam.py: echoes every message from every channel into one staff channel.
import { fail, nameOf, ok } from "../utils/embeds.js";

const KEY = "securitycam:channel";
const IGNORE_KEY = "securitycam:ignore";
const MAX_FILES = 8;

/** The channel set with `!securitycam set` (or securitycam.channel in config.yaml). */
function camera(bot, guild) {
  const ref = bot.stores.settings.get(String(guild.id), KEY, "") || bot.config.get("securitycam.channel", "");
  return ref ? bot.findChannel(guild, ref) : null;
}
const ignoredChannels = (bot, guild) => [...(bot.stores.settings.get(String(guild.id), IGNORE_KEY, []) ?? []), ...(bot.config.get("securitycam.ignore_channels", []) ?? []).map(String)];

function ignored(bot, message, cam, ignore) {
  if (cam && String(message.channel.id) === String(cam.id)) return true; // never echo the camera's own channel
  if (String(message.author.id) === String(bot.client.user?.id)) return true;
  if (message.author.bot && !bot.config.get("securitycam.include_bots", false)) return true;
  const skip = new Set(ignore.map((c) => String(c).replace(/^#/, "").toLowerCase()));
  return skip.has(String(message.channel.id).toLowerCase()) || skip.has(String(message.channel.name ?? "").toLowerCase());
}

export function remember(bot, state, guild, message) {
  const gid = String(guild.id);
  const size = Math.max(Number(bot.config.get("securitycam.feed_size", 300) || 300), 20);
  const buf = state.feed.get(gid) ?? [];
  state.seq.set(gid, (state.seq.get(gid) ?? 0) + 1);
  const atts = [...(message.attachments?.values?.() ?? [])];
  buf.push({ seq: state.seq.get(gid), at: (message.createdTimestamp ?? Date.now()) / 1000, channel_id: String(message.channel.id), channel: String(message.channel.name ?? ""), author_id: String(message.author.id), author: nameOf(message.member ?? message.author), text: (message.content ?? "").slice(0, 2000), attachments: atts.slice(0, 8).map((a) => String(a.name ?? "file")) });
  state.feed.set(gid, buf.slice(-size));
}

async function echo(message, cam) {
  const text = message.content ?? "";
  const atts = [...(message.attachments?.values?.() ?? [])];
  const e = { description: text.slice(0, 4000) || undefined, author: { name: nameOf(message.member ?? message.author) }, footer: { text: `#${message.channel.name}` }, timestamp: new Date(message.createdTimestamp ?? Date.now()).toISOString(), fields: [] };
  const files = [];
  const extra = [];
  for (const a of atts.slice(0, MAX_FILES)) {
    if (a.url) files.push({ attachment: a.url, name: a.name ?? "file" });
    else extra.push(`📎 ${a.name ?? "file"} (unavailable)`);
  }
  if (atts.length > MAX_FILES) extra.push(`…and ${atts.length - MAX_FILES} more attachments`);
  if (!text && !atts.length) e.description = "*(empty message)*";
  if (extra.length) e.fields.push({ name: "Attachments", value: extra.join("\n"), inline: false });
  else if (files.length && !text) e.description = `📎 ${files.length} attachment${files.length !== 1 ? "s" : ""}`;
  try {
    await cam.send({ embeds: [e], files: files.length ? files : undefined });
  } catch {
    // a file that can't be re-posted: keep the record with links
    e.fields.push({ name: "Attachments", value: files.map((f) => `📎 ${f.name} (${f.attachment})`).join("\n") || "-", inline: false });
    await cam.send({ embeds: [e] });
  }
}

export default {
  name: "securitycam",
  setup(bot, state) {
    state.feed = new Map(); // guild -> latest messages, for a dashboard's live feed (memory only)
    state.seq = new Map();
    state.stats = new Map();
  },
  events: {
    async messageCreate(bot, message, state) {
      const guild = message.guild;
      if (!guild || !bot.serves(guild)) return;
      try {
        const cam = camera(bot, guild);
        const skip = ignored(bot, message, cam, ignoredChannels(bot, guild));
        if (!skip && bot.config.get("securitycam.dashboard_feed", true)) remember(bot, state, guild, message);
        if (!cam || skip) return;
        await echo(message, cam);
        const st = state.stats.get(String(guild.id)) ?? { echoed: 0, last: null };
        st.echoed++;
        st.last = new Date();
        state.stats.set(String(guild.id), st);
      } catch { /* the camera must never break other listeners */ }
    },
  },
  commands: [
    {
      name: "securitycam", aliases: ["seccam", "cam"], guildOnly: true, perms: ["ManageGuild"], help: "Show where messages are being echoed.",
      async run(ctx) {
        const cam = camera(ctx.bot, ctx.guild);
        if (!cam) return ctx.send(`📹 The security cam is off. Turn it on with \`${ctx.prefix}securitycam set #channel\`.`);
        await ctx.send(`📹 Every message from every channel is echoed to #${cam.name}.`);
      },
      subcommands: [
        {
          name: "set", perms: ["ManageGuild"], help: "Pick the channel that receives the echoes (default: this channel).", args: ["channel:rest?"],
          async run(ctx, channel) {
            const target = channel ? ctx.bot.findChannel(ctx.guild, channel) : ctx.channel;
            if (!target) return ctx.send(fail(`I can't find a channel called '${channel}'.`));
            ctx.bot.stores.settings.set(String(ctx.guild.id), KEY, String(target.id));
            await ctx.send(ok(`Security cam on. Everything said in this community is echoed to #${target.name}. Keep that channel private to staff.`));
          },
        },
        {
          name: "off", perms: ["ManageGuild"], help: "Stop echoing messages.",
          async run(ctx) {
            ctx.bot.stores.settings.set(String(ctx.guild.id), KEY, "");
            await ctx.send(ok("Security cam off."));
          },
        },
      ],
    },
  ],
};
