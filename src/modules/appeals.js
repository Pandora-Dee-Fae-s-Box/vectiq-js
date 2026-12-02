// cogs/appeals.py: a banned person DMs `!appeal`, answers the questions, and moderators vote in a staff channel.
import { embed, fail, nameOf, ok, short } from "../utils/embeds.js";
import { reactionInfo } from "../utils/reactions.js";
import { liftBan } from "./moderation.js";

const YES = "✅";
const NO = "❌";
const SEP = "␞"; // separates saved answers in a draft
const nowS = () => Date.now() / 1000;

const v = (bot, key, dflt) => bot.config.get(`appeals.${key}`, dflt);
function channelOf(bot, guild) {
  const ref = v(bot, "channel", "") || bot.config.get("moderation.log_channel", "");
  return ref ? bot.findChannel(guild, ref) : null;
}
const canVote = (member) => !!(member?.permissions?.has?.("BanMembers") || member?.permissions?.has?.("Administrator"));
function questions(bot) {
  const qs = (v(bot, "questions", []) ?? []).map((q) => String(q).trim()).filter(Boolean);
  return qs.length ? qs : ["Why should the ban be lifted?"];
}
function inviteText(bot, guild) {
  const qs = questions(bot);
  return `**You were banned from ${guild.name}.** If you think that was a mistake, you can appeal. I'll ask ${qs.length} question${qs.length !== 1 ? "s" : ""}, one at a time, and the moderators will read your answers and vote. Send \`!appeal cancel\` to stop.\n\n**1/${qs.length}** ${qs[0]}`;
}

async function bannedIn(bot, uid) {
  const out = [];
  for (const guild of bot.client.guilds.cache.values()) {
    if (!bot.serves(guild)) continue;
    const bans = await guild.bans.fetch().catch(() => null);
    if (bans && [...bans.values()].some((b) => String(b.user?.id ?? b.id) === uid)) out.push(guild);
  }
  return out;
}

/** Open a draft and say how to fill it in. Returns why not, or "". */
async function begin(bot, guild, uid, send) {
  const gid = String(guild.id);
  const open = bot.stores.appeals.latest(gid, uid, "pending");
  if (open) return `Your appeal (#${open.id}) is already with the moderators.`;
  const denied = bot.stores.appeals.latest(gid, uid, "denied");
  const days = Number(v(bot, "cooldown_days", 7) || 0);
  if (denied?.decided_at && nowS() < denied.decided_at + days * 86400) {
    return `Your last appeal was denied. You can appeal again in ${Math.floor((denied.decided_at + days * 86400 - nowS()) / 86400) + 1} day(s).`;
  }
  if (!channelOf(bot, guild)) return `${guild.name} hasn't set up a place for appeals, so I can't pass one on.`;
  bot.stores.appeals.start(gid, uid);
  await send(inviteText(bot, guild));
  return "";
}

async function finish(bot, guild, appeal, approved, yes, no) {
  if (!bot.stores.appeals.decide(appeal.id, approved ? "approved" : "denied")) return; // someone else's vote closed it
  let note = "";
  if (approved) {
    try {
      const who = { id: appeal.user_id, displayName: short(appeal.user_id) };
      if (bot.loaded.has("moderation")) await liftBan(bot, guild, who, bot.client.user, `appeal #${appeal.id}`);
      else await guild.bans.remove(appeal.user_id);
    } catch (e) {
      note = `\n⚠️ The vote passed but lifting the ban failed: ${e.message}`;
    }
  }
  const ch = guild.channels.resolve(appeal.channel_id) ?? channelOf(bot, guild);
  await ch?.send(ok(`Appeal #${appeal.id} ${approved ? "approved. The ban is lifted" : "denied"} (${yes} for, ${no} against).${note}`)).catch(() => {});
  const user = await bot.client.users.fetch(appeal.user_id).catch(() => null);
  await user?.send?.(`Your appeal to ${guild.name} was ${approved ? "approved. You can join again." : "denied."}`).catch(() => {});
}

function vote(bot, guild, appeal, voter, approve) {
  const [yes, no] = bot.stores.appeals.vote(appeal.id, String(voter.id), approve);
  const need = Number(v(bot, "votes_needed", 2));
  const done = yes >= need ? finish(bot, guild, appeal, true, yes, no) : no >= need ? finish(bot, guild, appeal, false, yes, no) : null;
  return [yes, no, done];
}

export default {
  name: "appeals",
  events: {
    /** Someone was banned: invite them to appeal without them having to ask. */
    async guildBanAdd(bot, ban) {
      const uid = String(ban.user?.id ?? ban.user);
      if (uid === String(bot.client.user?.id) || !bot.serves(ban.guild)) return;
      const user = await bot.client.users.fetch(uid).catch(() => null);
      if (user?.send) await begin(bot, ban.guild, uid, (t) => user.send(t)).catch(() => {}); // closed DMs are normal
    },
    async messageCreate(bot, message) {
      if (message.guild || message.author?.bot) return;
      const text = String(message.content ?? "").trim();
      if (!text || text.startsWith(bot.config.prefix)) return;
      const uid = String(message.author.id);
      const draft = bot.stores.appeals.draftOf(uid);
      if (!draft) return;
      const lo = Number(v(bot, "min_chars", 5));
      const hi = Number(v(bot, "max_chars", 1000));
      if (text.length < lo) return message.channel.send(fail(`Say a little more (at least ${lo} characters).`));
      if (text.length > hi) return message.channel.send(fail(`That's ${text.length - hi} characters too long. Shorten it.`));
      const qs = questions(bot);
      const answers = [...(draft.text ? draft.text.split(SEP) : []), text];
      if (answers.length < qs.length) {
        bot.stores.appeals.saveDraft(draft.id, answers.join(SEP));
        return message.channel.send(`**${answers.length + 1}/${qs.length}** ${qs[answers.length]}`);
      }
      const guild = bot.client.guilds.cache.get(draft.guild_id);
      const channel = guild ? channelOf(bot, guild) : null;
      if (!channel) {
        bot.stores.appeals.cancel(draft.id);
        return message.channel.send(fail("That community can't receive appeals right now."));
      }
      const need = Number(v(bot, "votes_needed", 2));
      const card = embed(`Ban appeal #${draft.id}`, `From ${nameOf(message.author)} (\`${short(draft.user_id)}\`)`, {
        fields: [...qs.map((q, i) => [q.slice(0, 250), (answers[i] ?? "").slice(0, 1000), false]), ["Votes needed", String(need), true]],
        footer: `React ${YES} to lift the ban or ${NO} to deny. Staff with Ban Members can vote.`, timestamp: true,
      });
      const sent = await channel.send({ embeds: [card] });
      for (const e of [YES, NO]) await sent.react(e).catch(() => {});
      bot.stores.appeals.submit(draft.id, qs.map((q, i) => `${q}\n${answers[i] ?? ""}`).join("\n\n"), String(channel.id), String(sent.id));
      await message.channel.send(ok(`Sent. Appeal #${draft.id} is with the moderators. I'll message you when they decide.`));
    },
    async messageReactionAdd(bot, reaction, user) {
      const r = reactionInfo(reaction, user);
      if (![YES, NO].includes(r.emoji) || !r.guild || r.userId === String(bot.client.user?.id)) return;
      const appeal = bot.stores.appeals.byMessage(r.messageId);
      if (!appeal) return;
      const voter = r.guild.members.resolve(r.userId);
      if (!voter || !canVote(voter)) return;
      await vote(bot, r.guild, appeal, voter, r.emoji === YES)[2];
    },
  },
  commands: [
    {
      name: "appeal", help: "In a DM to the bot: appeal your ban. `!appeal cancel` stops a draft.", args: ["community:rest?"],
      async run(ctx, community) {
        if (ctx.guild) return ctx.send(fail("Send this to me in a private message, not in the community."));
        const bot = ctx.bot;
        const uid = String(ctx.author.id);
        if (community.trim().toLowerCase() === "cancel") {
          const d = bot.stores.appeals.draftOf(uid);
          if (d) bot.stores.appeals.cancel(d.id);
          return ctx.send(ok("Appeal cancelled."));
        }
        let guilds = await bannedIn(bot, uid);
        if (community.trim()) {
          const want = community.trim().toLowerCase();
          guilds = guilds.filter((g) => String(g.id) === want || g.name.toLowerCase() === want);
        }
        if (!guilds.length) return ctx.send(fail("I can't find a ban on you in a community I serve." + (community.trim() ? " Check the name." : "")));
        if (guilds.length > 1) return ctx.send(`You are banned in more than one community: ${guilds.map((g) => `\`${g.name}\``).join(", ")}.\nSay which: \`!appeal <community name>\``);
        const problem = await begin(bot, guilds[0], uid, (t) => ctx.send(t));
        if (problem) await ctx.send(fail(problem));
      },
    },
    {
      name: "appealvote", help: "Vote on an appeal without reactions: `!appealvote 3 yes` or `no`.", args: ["appeal_id:int", "choice"],
      async run(ctx, id, choice) {
        if (!ctx.guild) return ctx.send(fail("Vote inside the community."));
        if (!canVote(ctx.member)) return ctx.send(fail("You need the Ban Members permission to vote on appeals."));
        const appeal = ctx.bot.stores.appeals.get(id);
        if (!appeal || appeal.guild_id !== String(ctx.guild.id) || appeal.status !== "pending") return ctx.send(fail("No open appeal with that number."));
        const c = choice.toLowerCase();
        if (!["yes", "no", "approve", "deny"].includes(c)) return ctx.send(fail("Say `yes` or `no`."));
        const [yes, no, done] = vote(ctx.bot, ctx.guild, appeal, ctx.member, c === "yes" || c === "approve");
        await done;
        await ctx.send(ok(`Vote counted. Appeal #${appeal.id}: ${yes} for, ${no} against.`));
      },
    },
    {
      name: "appeals", help: "Open appeals and their votes.",
      async run(ctx) {
        if (!ctx.guild || !canVote(ctx.member)) return ctx.send(fail("Staff with Ban Members only."));
        const rows = ctx.bot.stores.appeals.pending(String(ctx.guild.id));
        if (!rows.length) return ctx.send(ok("No open appeals."));
        const need = Number(v(ctx.bot, "votes_needed", 2));
        await ctx.send({ embed: embed(`Open appeals (${rows.length})`, rows.map((a) => { const [y, n] = ctx.bot.stores.appeals.tally(a.id); return `\`#${a.id}\` ${short(a.user_id)}: ${y} for, ${n} against (need ${need})`; }).join("\n")) });
      },
    },
  ],
};
