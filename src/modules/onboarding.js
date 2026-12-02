// cogs/onboarding.py: new members go through verification, the rules and a role menu, in the order
// config.yaml lists them. Progress is kept per member in SQLite; finishing emits an `onboarding` event.
import { embed, nameOf } from "../utils/embeds.js";
import { reactionInfo } from "../utils/reactions.js";

const RULES_KEY = "onboarding:rules_message";
const mention = (member) => member?.mention ?? `<@${member?.id}>`;
const log = (...a) => console.log("[onboarding]", ...a);

/** In memory state: where the role menus are and who has been asked to pick a role. */
const stateOf = (bot) => (bot.onboarding ??= { menuMessage: new Map(), prompted: new Set(), ensured: false });

function steps(bot) {
  const list = [...(bot.config.get("onboarding.steps", []) ?? [])];
  return bot.config.enabled("verification") ? list : list.filter((s) => s !== "verify");
}
const channelOf = (bot, guild) => bot.findChannel(guild, bot.config.get("onboarding.channel", "")) ?? guild?.systemChannel ?? null;
const rulesChannel = (bot, guild) => bot.findChannel(guild, bot.config.get("onboarding.rules_channel", "")) ?? channelOf(bot, guild);

function render(text, guild, member) {
  return String(text)
    .replaceAll("{mention}", mention(member))
    .replaceAll("{name}", nameOf(member))
    .replaceAll("{community}", guild.name);
}

/** A message we posted earlier, from the channel's message cache or a fetch. */
async function messageById(guild, channelId, messageId) {
  const ch = guild?.channels?.resolve?.(channelId);
  if (!ch) return null;
  const known = ch.messages?.get?.(messageId) ?? ch.messages?.cache?.get?.(messageId);
  if (known) return known;
  if (ch.messages?.fetch) return ch.messages.fetch(messageId).catch(() => null);
  return null;
}

/** Create (or top up) the configured role menu. Safe to call as often as you like. */
export async function ensureMenu(bot, guild) {
  if (!steps(bot).includes("pick_roles")) return null;
  const pairs = Object.entries(bot.config.get("onboarding.role_menu", {}) ?? {}).map(([e, n]) => [String(e), String(n)]);
  const channel = channelOf(bot, guild);
  if (!channel || !pairs.length) return null;
  const title = bot.config.get("onboarding.title", "Pick your interests");
  const gid = String(guild.id);
  // Resolve every role first: if one can't be created (missing permission), nothing is posted half-built.
  const roles = {};
  for (const [emoji, name] of pairs) roles[emoji] = await bot.ensureRole(guild, name);
  let menu = bot.stores.roleMenus.menus(gid).find((m) => m.title === title) ?? null;
  let message = null;
  if (!menu) {
    const lines = pairs.map(([emoji, name]) => `${emoji}  **${name}**`).join("\n");
    message = await channel.send({ embeds: [embed(title, `${bot.config.get("onboarding.prompt", "")}\n\n${lines}`)] });
    menu = bot.stores.roleMenus.create(gid, String(channel.id), String(message.id), title);
  }
  const have = new Set(bot.stores.roleMenus.options(menu.id).map((r) => r.emoji));
  for (const [emoji, name] of pairs) {
    if (have.has(emoji)) continue;
    bot.stores.roleMenus.addOption(menu.id, emoji, String(roles[emoji].id), name);
    if (!message) message = await messageById(guild, menu.channel_id, menu.message_id);
    if (message) {
      try {
        await message.react?.(emoji);
      } catch (e) {
        log("couldn't add the role reaction:", e?.message);
      }
    }
  }
  stateOf(bot).menuMessage.set(gid, String(menu.message_id));
  return menu.message_id;
}

/** Post the rules once (with the agree reaction) and remember where. Returns the message id. */
export async function ensureRules(bot, guild) {
  const gid = String(guild.id);
  const known = bot.stores.settings.get(gid, RULES_KEY, "");
  if (known) return String(known);
  const channel = rulesChannel(bot, guild);
  const rules = (bot.config.get("onboarding.rules", []) ?? []).map(String).filter((r) => r.trim());
  if (!channel || !rules.length) return null;
  const emoji = bot.config.get("onboarding.rules_emoji", "✅");
  const lines = rules.map((r, i) => `**${i + 1}.** ${r}`).join("\n");
  const message = await channel.send({
    embeds: [embed(bot.config.get("onboarding.rules_title", "Community rules"), `${lines}\n\nReact with ${emoji} (or type \`${bot.config.prefix}agree\`) to say you've read and accept them.`)],
  });
  try {
    await message.react?.(emoji);
  } catch (e) {
    log("couldn't add the agree reaction:", e?.message);
  }
  bot.stores.settings.set(gid, RULES_KEY, String(message.id));
  return String(message.id);
}

/** The welcome tour, one page per message, by DM (posted in the channel if their DMs are closed). */
export async function sendTutorial(bot, guild, member) {
  const pages = (bot.config.get("onboarding.tutorial", []) ?? []).map(String).filter((p) => p.trim());
  if (!pages.length) return;
  const title = bot.config.get("onboarding.tutorial_title", "Welcome tour");
  try {
    for (const [i, page] of pages.entries()) await member.send({ embeds: [embed(`${title} (${i + 1}/${pages.length})`, render(page, guild, member))] });
  } catch (e) {
    log("tutorial DM failed:", e?.message);
    const channel = channelOf(bot, guild);
    if (channel) {
      const all = pages.map((p, i) => `**${i + 1}.** ${render(p, guild, member)}`).join("\n");
      await channel.send({ content: mention(member), embeds: [embed(title, all)] });
    }
  }
}

async function askRoles(bot, guild, member) {
  const channel = channelOf(bot, guild);
  if (channel) await channel.send(`${mention(member)} one more thing: ${bot.config.get("onboarding.prompt", "pick your roles above.")} (react in #${channel.name})`);
}

async function askRules(bot, guild, member) {
  if ((await ensureRules(bot, guild)) === null) {
    bot.stores.onboarding.mark(String(guild.id), String(member.id), "rules_at"); // nothing to accept: skip the step
    return advance(bot, guild, member);
  }
  const channel = rulesChannel(bot, guild);
  if (channel) {
    const emoji = bot.config.get("onboarding.rules_emoji", "✅");
    await channel.send(`${mention(member)} please read the rules above and react ${emoji} to accept them (or type \`${bot.config.prefix}agree\`).`);
  }
}

/** Record that they accepted; `ack` runs before the next step, so replies read in order. */
export async function acceptRules(bot, guild, member, ack = null) {
  if (!bot.stores.onboarding.mark(String(guild.id), String(member.id), "rules_at")) return false;
  if (ack) await ack();
  await advance(bot, guild, member);
  return true;
}

/** Do the next step this member hasn't done, in the configured order, and finish when none are left. */
async function advance(bot, guild, member) {
  const gid = String(guild.id), uid = String(member.id);
  const s = stateOf(bot);
  const row = bot.stores.onboarding.get(gid, uid);
  if (!row || row.completed_at != null) return;
  for (const step of steps(bot)) {
    if (step === "verify") {
      if (row.verified_at == null) return; // verification calls us again when they pass
    } else if (step === "rules") {
      if (row.rules_at == null) return askRules(bot, guild, member);
    } else if (step === "pick_roles") {
      if (row.picked_at == null) {
        const key = `${gid}|${uid}`;
        if (!s.prompted.has(key)) {
          s.prompted.add(key);
          await askRoles(bot, guild, member);
        }
        if (bot.config.get("onboarding.required", false)) return;
      }
    } else if (step === "tutorial") {
      if (row.tutorial_at == null) {
        bot.stores.onboarding.mark(gid, uid, "tutorial_at");
        await sendTutorial(bot, guild, member);
      }
    }
  }
  await finish(bot, guild, member);
}

async function finish(bot, guild, member) {
  if (!bot.stores.onboarding.complete(String(guild.id), String(member.id))) return; // only once
  bot.emitEvent(guild, "onboarding", "Onboarding complete", nameOf(member));
  const ref = bot.config.get("onboarding.log_channel", "");
  if (ref) await bot.logTo(guild, ref, "Onboarding complete", nameOf(member));
  const channel = channelOf(bot, guild);
  const text = bot.config.get("onboarding.done_message", "");
  if (channel && text) await channel.send(render(text, guild, member));
}

async function ensureAll(bot) {
  for (const guild of bot.client.guilds?.cache?.values?.() ?? []) {
    if (!bot.serves(guild)) continue;
    try {
      await ensureMenu(bot, guild);
    } catch (e) {
      log(`could not set up the role menu in ${guild.name}:`, e?.message); // a missing permission must not stop onboarding
    }
  }
}

export default {
  name: "onboarding",
  setup(bot, state) {
    const s = (bot.onboarding = state);
    Object.assign(s, { menuMessage: new Map(), prompted: new Set(), ensured: false });
    const once = async () => {
      if (s.ensured) return;
      s.ensured = true;
      await ensureAll(bot);
    };
    if (bot.client.isReady?.()) void once();
    else bot.client.once?.("clientReady", () => void once());
  },
  teardown(bot, state) {
    if (bot.onboarding === state) delete bot.onboarding;
  },
  events: {
    async guildMemberAdd(bot, member) {
      if (member?.user?.bot || !member?.guild || !bot.serves(member.guild)) return;
      const gid = String(member.guild.id), uid = String(member.id);
      bot.stores.onboarding.start(gid, uid);
      stateOf(bot).prompted.delete(`${gid}|${uid}`);
      if (!steps(bot).includes("verify")) bot.stores.onboarding.mark(gid, uid, "verified_at");
      await advance(bot, member.guild, member);
    },
    /** verification.js: someone just passed verification. */
    async vectiqVerified(bot, guild, member) {
      if (!guild || !member || !bot.serves(guild)) return;
      const gid = String(guild.id), uid = String(member.id);
      if (!bot.stores.onboarding.get(gid, uid)) bot.stores.onboarding.start(gid, uid);
      bot.stores.onboarding.mark(gid, uid, "verified_at");
      await advance(bot, guild, member);
    },
    async guildCreate(bot, guild) {
      try {
        await ensureMenu(bot, guild);
      } catch (e) {
        log("role menu setup failed:", e?.message);
      }
    },
    async messageReactionAdd(bot, reaction, user) {
      const r = reactionInfo(reaction, user);
      if (!r.guild || r.userId === String(bot.client.user?.id)) return;
      const gid = r.guild.id;
      const member = r.guild.members?.resolve?.(r.userId) ?? (await r.guild.members?.fetch?.(r.userId).catch(() => null));
      if (!member) return;
      const rulesEmoji = bot.config.get("onboarding.rules_emoji", "✅");
      if (r.emoji === rulesEmoji && r.messageId === String(bot.stores.settings.get(String(gid), RULES_KEY, ""))) {
        await acceptRules(bot, r.guild, member);
        return;
      }
      if (stateOf(bot).menuMessage.get(String(gid)) !== r.messageId) return;
      if (bot.stores.onboarding.mark(String(gid), r.userId, "picked_at")) await advance(bot, r.guild, member);
    },
  },
  commands: [
    {
      name: "agree", guildOnly: true, help: "Accept the community rules.",
      async run(ctx) {
        if (!steps(ctx.bot).includes("rules")) return ctx.send("There's nothing to accept here.");
        const done = await acceptRules(ctx.bot, ctx.guild, ctx.author, () => ctx.send(`✅ Thanks ${nameOf(ctx.author)}, rules accepted.`));
        if (!done) await ctx.send("You've already accepted the rules, or you're not in onboarding.");
      },
    },
    {
      name: "tutorial", guildOnly: true, help: "Send yourself the welcome tour again.",
      run: (ctx) => sendTutorial(ctx.bot, ctx.guild, ctx.author),
    },
    {
      name: "onboarding", guildOnly: true, perms: ["ManageGuild"],
      help: "Show onboarding progress and (re)post the role menu if needed.",
      async run(ctx) {
        await ensureMenu(ctx.bot, ctx.guild);
        const c = ctx.bot.stores.onboarding.counts(String(ctx.guild.id));
        await ctx.send({ embeds: [embed("Onboarding", "", { fields: [
          ["Steps", steps(ctx.bot).join(" → ") || "none", false],
          ["Started", String(c.started), true],
          ["Completed", String(c.completed), true],
        ] })] });
      },
    },
  ],
};
