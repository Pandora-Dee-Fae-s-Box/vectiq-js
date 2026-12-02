// cogs/limits.py: only people with certain roles may use a command (or every command of a module).
import { embed, fail, ok } from "../utils/embeds.js";
import { CheckFailure } from "../commands.js";

const KEY = "command_limits";
const EXEMPT = new Set(["limit", "limits"]); // managing the limits can never be limited away

/** Names a rule can use for this command, most specific first: `tickets list`, `tickets`, then its module. */
function names(ctx) {
  const parts = (ctx.command.qualifiedName ?? ctx.command.name).toLowerCase().split(" ");
  const out = [];
  while (parts.length) {
    out.push(parts.join(" "));
    parts.pop();
  }
  if (ctx.module) out.push(ctx.module.label.toLowerCase(), ctx.module.name);
  return out;
}

const get = (bot, guild) => ({ ...(bot.stores.settings.get(String(guild.id), KEY, {}) ?? {}) });
function save(bot, guild, name, roleIds) {
  const limits = get(bot, guild);
  for (const k of Object.keys(limits)) if (k.toLowerCase() === name.toLowerCase()) delete limits[k];
  if (roleIds.length) limits[name] = roleIds.map(String);
  bot.stores.settings.set(String(guild.id), KEY, limits);
}
const roleNames = (guild, ids) => ids.map((i) => guild.roles.resolve(String(i))?.name ?? `(deleted role ${i})`).join(", ");

function known(bot, target) {
  const low = target.trim().toLowerCase();
  if (EXEMPT.has(low) || EXEMPT.has(low.split(" ")[0])) return null;
  for (const [name] of bot.walkCommands()) if (name.toLowerCase() === low && !EXEMPT.has(name.split(" ")[0])) return name;
  for (const m of bot.registry) if (bot.loaded.has(m.name) && m.name !== "limits" && (m.label.toLowerCase() === low || m.name === low)) return m.label;
  const f = bot.findCommand(low);
  return f ? f.cmd.name : null;
}

export async function check(ctx) {
  const guild = ctx.guild;
  if (!guild || !ctx.command || EXEMPT.has(ctx.command.root ?? ctx.command.name)) return;
  const limits = Object.fromEntries(Object.entries(get(ctx.bot, guild)).map(([k, v]) => [k.toLowerCase(), v]));
  const hit = names(ctx).find((n) => n in limits);
  if (!hit) return;
  const me = String(ctx.author.id);
  if (ctx.bot.config.owners.includes(me) || me === String(guild.ownerId) || ctx.member?.isOwner || ctx.member?.permissions?.has?.("Administrator")) return;
  const roles = limits[hit].map(String);
  if ([...(ctx.member?.roles?.cache?.keys?.() ?? [])].some((r) => roles.includes(String(r)))) return;
  const named = roles.map((r) => guild.roles.resolve(r)?.name).filter(Boolean);
  throw new CheckFailure(`\`${hit}\` is limited to: ${(named.length ? named : ["a role you don't have"]).join(", ")}.`);
}

export default {
  name: "limits",
  setup(bot, state) {
    state.check = async (ctx) => {
      try {
        await check(ctx);
      } catch (e) {
        if (e instanceof CheckFailure) throw e; // a bug here must never silence every command
      }
    };
    bot.checks.push(state.check);
  },
  teardown(bot, state) {
    bot.checks = bot.checks.filter((c) => c !== state.check);
  },
  commands: [
    {
      name: "limit", guildOnly: true, perms: ["ManageGuild"], args: ["target?=", "roles:rest?"],
      help: "Limit a command or module to roles: `!limit ban Moderator, Admin`. `!limit clear ban` removes it.",
      async run(ctx, target, roles) {
        if (!target || !roles.trim()) return ctx.send(fail(`Say what and who: \`${ctx.prefix}limit <command or module> <role>, <role>\`. \`${ctx.prefix}limits\` lists what is limited.`));
        const name = known(ctx.bot, target);
        if (!name) return ctx.send(fail(`I don't know a command or module called \`${target}\`.`));
        const refs = (roles.includes(",") ? roles.split(",") : roles.split(/\s+/)).map((r) => r.trim()).filter(Boolean);
        const found = [];
        const missing = [];
        for (const ref of refs) {
          const role = ctx.bot.findRole(ctx.guild, ref);
          role ? found.push(role) : missing.push(ref);
        }
        if (missing.length) return ctx.send(fail(`No role called ${missing.map((m) => `\`${m}\``).join(", ")}.`));
        save(ctx.bot, ctx.guild, name, found.map((r) => r.id));
        await ctx.send(ok(`\`${name}\` is now limited to ${found.map((r) => r.name).join(", ")}. Admins and the owner can always use it.`));
      },
      subcommands: [
        {
          name: "clear", aliases: ["remove", "off"], perms: ["ManageGuild"], help: "Remove a limit.", args: ["target:rest"],
          async run(ctx, target) {
            const name = Object.keys(get(ctx.bot, ctx.guild)).find((k) => k.toLowerCase() === target.trim().toLowerCase());
            if (!name) return ctx.send(fail(`\`${target}\` isn't limited.`));
            save(ctx.bot, ctx.guild, name, []);
            await ctx.send(ok(`\`${name}\` is open to everyone again.`));
          },
        },
      ],
    },
    {
      name: "limits", guildOnly: true, perms: ["ManageGuild"], help: "Everything that is limited to roles.",
      async run(ctx) {
        const limits = get(ctx.bot, ctx.guild);
        const keys = Object.keys(limits).sort();
        if (!keys.length) return ctx.send(ok("Nothing is limited. Use `!limit <command or module> <role>`."));
        await ctx.send({ embed: embed(`Command limits (${keys.length})`, keys.map((k) => `\`${k}\`: ${roleNames(ctx.guild, limits[k])}`).join("\n")) });
      },
    },
  ],
};
