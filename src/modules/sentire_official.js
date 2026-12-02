// cogs/sentire_official.py: invite the Sentire-001 bot VectorPrivacy already runs, instead of running one yourself.
import { embed, fail, ok } from "../utils/embeds.js";
import { OFFICIAL_NPUB, applyRole, findRole, inviteAndGrant, memberOf, permissions } from "./sentire/roles.js";

const DEFAULTS = { role: "Sentire", delete: true, kick: false, ban: false };
let activeBot = null; // the dashboard's panel call has no bot argument; setup remembers it
const bits = (p) => {
  try { return BigInt(p?.bitfield ?? p ?? 0); } catch { return 0n; }
};

export class SentireOfficial {
  constructor(bot) {
    this.bot = bot;
  }
  get cfg() {
    return { ...DEFAULTS, ...(this.bot.config.get("sentire_official", {}) ?? {}) };
  }
  perms() {
    const c = this.cfg;
    return permissions(c.delete, c.kick, c.ban);
  }
  state(guild) {
    const member = memberOf(guild, OFFICIAL_NPUB);
    const role = findRole(guild, this.cfg.role);
    const hasRole = !!(member && role && member.roles?.cache?.has?.(role.id));
    const c = this.cfg;
    const allowed = [["delete", c.delete], ["kick", c.kick], ["ban", c.ban]].filter(([, on]) => on).map(([w]) => w);
    return { joined: !!member, role: hasRole, allowed, upToDate: !!(role && bits(role.permissions) === bits(this.perms())) };
  }
  async invite(guild) {
    if (memberOf(guild, OFFICIAL_NPUB)) return await applyRole(guild, OFFICIAL_NPUB, this.cfg.role, this.perms());
    await inviteAndGrant(guild, OFFICIAL_NPUB, this.cfg.role, this.perms());
    return "invited it";
  }
}

const officialFor = (bot) => (bot.sentireOfficial ??= new SentireOfficial(bot));

export default {
  name: "sentire_official",
  setup(bot) { activeBot = bot; },
  teardown(bot) { if (activeBot === bot) activeBot = null; },
  dashboardPage: { label: "Sentire", icon: "⛨", scope: "community" },
  async dashboardPanel(guild) {
    const bot = activeBot;
    if (!bot) return { title: "Sentire (official)", refresh: 15, sections: [] };
    if (!guild) return { title: "Sentire (official)", subtitle: "The Sentire-001 moderation bot, run by VectorPrivacy.", refresh: 15, sections: [{ type: "text", text: "Pick a community to see what Sentire-001 may do there." }] };
    const o = officialFor(bot);
    const st = o.state(guild);
    const items = [
      { label: "Sentire-001", value: st.joined ? "In this community" : "Not invited", tone: st.joined ? "green" : "yellow" },
      { label: "Its role", value: st.role ? o.cfg.role : "Not given", tone: st.role ? "green" : "yellow" },
      { label: "May", value: st.allowed.join(", ") || "Only watch and report" },
      { label: "Vector ID", value: OFFICIAL_NPUB, mono: true },
    ];
    const actions = [];
    if (!st.joined) actions.push({ id: "invite", label: "Invite Sentire here", kind: "primary", confirm: "Sentire-001 is run by VectorPrivacy, not by you. It gets a role that lets it do what Settings → Sentire (official) allows." });
    else if (!(st.role && st.upToDate)) actions.push({ id: "invite", label: "Update its role", kind: "primary" });
    return { title: "Sentire (official)", subtitle: "The Sentire-001 moderation bot, run by VectorPrivacy.", refresh: 15, sections: [
      { type: "status", items },
      actions.length ? { type: "actions", items: actions } : { type: "text", text: "All set." },
      { type: "text", title: "Its rules", text: "Sentire-001 keeps its own settings. In the community, try /help, /status, /words, /links and /ladder. What it may do is set by its role: Settings → Sentire (official)." },
    ] };
  },
  async dashboardAction(action, guild) {
    const bot = activeBot;
    if (!bot) throw new Error("Sentire (official) isn't running");
    if (action !== "invite") throw new Error("unknown action");
    const what = await officialFor(bot).invite(guild);
    return what === "invited it" ? "Invited. I'll give it its role when it joins." : `Done: ${what}.`;
  },
  events: {
    /** It joined: give it the role its settings allow, without waiting for the invite poll. */
    async guildMemberAdd(bot, member) {
      if (String(member.id) !== OFFICIAL_NPUB || !bot.serves(member.guild)) return;
      const o = officialFor(bot);
      await applyRole(member.guild, OFFICIAL_NPUB, o.cfg.role, o.perms()).catch(() => {});
    },
  },
  commands: [
    {
      name: "sentire",
      help: "Is the official Sentire here, and what may it do?",
      guildOnly: true,
      perms: ["ManageGuild"],
      async run(ctx) {
        const o = officialFor(ctx.bot);
        const st = o.state(ctx.guild);
        const lines = [
          `**Sentire-001:** ${st.joined ? "here" : "not in this community"}`,
          `**Vector ID:** \`${OFFICIAL_NPUB}\``,
          `**Its role:** ${o.cfg.role} ` + (st.role ? "✅" : "(not given yet)"),
          `**May:** ${st.allowed.join(", ") || "only watch and report"}`,
          "",
          "Its rules are set with its own commands: `/help`, `/status`, `/words`, `/links`, `/ladder`.",
          "`sentire invite` brings it here or updates its role.",
        ];
        await ctx.send({ embed: embed("Sentire (official)", lines.join("\n")) });
      },
      subcommands: [
        {
          name: "invite",
          aliases: ["role"],
          help: "Invite the official Sentire, or update its role to match the settings.",
          async run(ctx) {
            const o = officialFor(ctx.bot);
            let what;
            try {
              what = await o.invite(ctx.guild);
            } catch (e) {
              return ctx.send(fail(e.message));
            }
            if (what === "invited it") return ctx.send(ok(`Invited Sentire-001. When it joins I'll give it the **${o.cfg.role}** role.`));
            await ctx.send(ok(`Sentire is here; I ${what}.`));
          },
        },
      ],
    },
  ],
};
