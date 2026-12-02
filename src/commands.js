// A small command framework in the spirit of discord.py's ext.commands (which the Python bot uses), with the
// same argument rules and error wording, so replies match across the three Vectiq bots.
//
// A command:
//   { name, aliases?, help, args?: ["member", "duration", "reason:rest?"], perms?: ["ModerateMembers"],
//     owner?: true, guildOnly?: true, run(ctx, ...values), subcommands?: [command...] }
// Argument spec: "name[:type][?][=default]". Types: str (default), int, member, user, rest (the rest of the line).
// A trailing "?" makes it optional; "=x" gives a default.

export class CommandError extends Error {}
export class CheckFailure extends CommandError {}
export class BadArgument extends CommandError {}
export class MissingArgument extends CommandError {}

const PERM_NAMES = {
  Administrator: "Administrator", ManageGuild: "Manage Server", ManageRoles: "Manage Roles", ManageChannels: "Manage Channels",
  ManageMessages: "Manage Messages", KickMembers: "Kick Members", BanMembers: "Ban Members", ModerateMembers: "Moderate Members",
};

export function parseArgSpec(spec) {
  const m = /^(\w+)(?::(\w+))?(\?)?(?:=(.*))?$/.exec(spec);
  if (!m) throw new Error(`bad argument spec ${spec}`);
  const [, name, type = "str", q, dflt] = m;
  return { name, type, optional: !!q || dflt !== undefined, default: dflt };
}

/** discord.py's signature: <required> [optional]. */
export function signature(cmd) {
  return (cmd.args ?? []).map(parseArgSpec).map((a) => (a.optional ? `[${a.name}]` : `<${a.name}>`)).join(" ");
}

/** Split like discord.py's StringView: whitespace-separated, "quoted words" kept together. */
export function tokenize(text) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(text))) out.push({ value: m[1] ?? m[2], start: m.index, end: re.lastIndex });
  return out;
}

const MENTION = /^<@!?([^>]+)>$/;

async function convert(ctx, arg, raw) {
  switch (arg.type) {
    case "int": {
      if (!/^[-+]?\d+$/.test(raw)) throw new BadArgument(`Converting to "int" failed for parameter "${arg.name}".`);
      return Number(raw);
    }
    case "member": {
      const m = await ctx.bot.findMember(ctx.guild, raw);
      if (!m) throw new BadArgument(`Member "${raw}" not found.`);
      return m;
    }
    case "user": {
      const id = MENTION.exec(raw)?.[1] ?? raw;
      const m = ctx.guild && (await ctx.bot.findMember(ctx.guild, raw));
      if (m) return m.user ?? m;
      if (!id.startsWith("npub1")) throw new BadArgument(`User "${raw}" not found.`);
      return (await ctx.bot.client.users.fetch(id).catch(() => null)) ?? { id, username: null };
    }
    default:
      return raw;
  }
}

/** Turn the text after the command name into values for cmd.run. */
export async function parseArgs(ctx, cmd, text) {
  const specs = (cmd.args ?? []).map(parseArgSpec);
  const tokens = tokenize(text);
  const values = [];
  let i = 0;
  for (const a of specs) {
    if (a.type === "rest") {
      const rest = (i < tokens.length ? text.slice(tokens[i].start) : "").trim();
      i = tokens.length;
      if (!rest && !a.optional) throw new MissingArgument(`${a.name} is a required argument that is missing.`);
      values.push(rest || (a.default ?? ""));
      continue;
    }
    if (i >= tokens.length) {
      if (!a.optional) throw new MissingArgument(`${a.name} is a required argument that is missing.`);
      values.push(a.default === undefined ? null : a.type === "int" ? Number(a.default) : a.default);
      continue;
    }
    values.push(await convert(ctx, a, tokens[i++].value));
  }
  return values;
}

/** Throws CheckFailure when the author can't run this command here. */
export function checkCommand(ctx, cmd) {
  if ((cmd.guildOnly || cmd.perms?.length) && !ctx.guild) throw new CheckFailure("This command cannot be used in private messages.");
  if (cmd.owner && !ctx.bot.isOwner(ctx.author)) throw new CheckFailure("Only a Vectiq owner can do that.");
  if (cmd.perms?.length && !ctx.bot.isOwner(ctx.author)) {
    const perms = ctx.member?.permissions;
    const missing = cmd.perms.filter((p) => !(perms?.has?.("Administrator") || perms?.has?.(p)));
    if (missing.length) {
      const names = missing.map((p) => PERM_NAMES[p] ?? p);
      const list = names.length > 2 ? `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}` : names.join(" and ");
      throw new CheckFailure(`You are missing ${list} permission(s) to run this command.`);
    }
  }
}

/** The context a command runs with: who, where, and how to answer. */
export class Context {
  constructor(bot, message, prefix, invokedWith) {
    this.bot = bot;
    this.message = message;
    this.prefix = prefix;
    this.invokedWith = invokedWith;
    this.guild = message.guild ?? null;
    this.channel = message.channel;
    this.member = message.member ?? null;
    this.author = message.member ?? message.author;
    this.command = null;
  }
  /** ctx.send("text") or ctx.send({ content, embed }) like the Python bot's ctx.send(text, embed=...). */
  async send(what) {
    const payload = typeof what === "string" ? { content: what } : { content: what.content, embeds: what.embed ? [what.embed] : what.embeds, files: what.files };
    const sent = await this.channel.send(payload);
    if (what?.deleteAfter) setTimeout(() => sent?.delete?.().catch(() => {}), what.deleteAfter * 1000).unref?.();
    return sent;
  }
}
