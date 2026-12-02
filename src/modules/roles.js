// cogs/roles.py: reaction role menus.
import { embed, fail, ok } from "../utils/embeds.js";
import { CheckFailure } from "../commands.js";
import { reactionInfo } from "../utils/reactions.js";

/** Post a role menu: options are [emoji, role name]. */
export async function buildMenu(bot, guild, channel, title, options) {
  const msg = await channel.send({ embeds: [embed(title, "React to get a role:\n" + options.map(([e, r]) => `${e}  **${r}**`).join("\n"))] });
  const menu = bot.stores.roleMenus.create(String(guild.id), String(channel.id), String(msg.id), title);
  for (const [emoji, roleName] of options) {
    const role = await bot.ensureRole(guild, roleName);
    bot.stores.roleMenus.addOption(menu.id, emoji, String(role.id), roleName);
    await msg.react(emoji);
  }
  return menu;
}

async function toggle(bot, reaction, user, add) {
  const r = reactionInfo(reaction, user);
  if (r.userId === String(bot.client.user?.id) || !r.guild) return;
  const roleId = bot.stores.roleMenus.roleFor(r.messageId, r.emoji);
  if (!roleId) return;
  const member = r.guild.members.resolve(r.userId) ?? (await r.guild.members.fetch(r.userId).catch(() => null));
  const role = r.guild.roles.resolve(roleId);
  if (!member || !role) return;
  await (add ? member.roles.add(role, "role menu") : member.roles.remove(role, "role menu")).catch(() => {});
}

export default {
  name: "roles",
  check(ctx) {
    if (!ctx.guild) throw new CheckFailure("Role menus work inside a community.");
  },
  events: {
    messageReactionAdd: (bot, reaction, user) => toggle(bot, reaction, user, true),
    messageReactionRemove: (bot, reaction, user) => toggle(bot, reaction, user, false),
  },
  commands: [
    {
      name: "rolemenus", aliases: ["rolemenu"], help: "Reaction role menus.",
      run: (ctx) => ctx.send("`rolemenu create <title> | 🎮=Gamer 🎨=Artist` · `rolemenu list` · `rolemenu delete <id>`"),
      subcommands: [
        {
          name: "create", help: "`rolemenu create Pick your roles | 🎮=Gamer 🎨=Artist`", perms: ["ManageRoles"], args: ["spec:rest"],
          async run(ctx, spec) {
            const at = spec.indexOf("|");
            const title = (at < 0 ? spec : spec.slice(0, at)).trim();
            const pairs = at < 0 ? "" : spec.slice(at + 1).trim();
            const options = [];
            for (const pair of pairs.split(/\s+/).filter(Boolean)) {
              const eq = pair.indexOf("=");
              const [emoji, role] = eq < 0 ? ["", ""] : [pair.slice(0, eq), pair.slice(eq + 1)];
              if (!emoji || !role) return ctx.send(fail(`Can't read \`${pair}\`. Use emoji=Role.`));
              options.push([emoji, role.replaceAll("_", " ")]);
            }
            if (!title || !options.length) return ctx.send(fail("Give a title and at least one emoji=Role pair."));
            const menu = await buildMenu(ctx.bot, ctx.guild, ctx.channel, title, options);
            await ctx.send({ content: ok(`Menu #${menu.id} is live.`), deleteAfter: 10 });
          },
        },
        {
          name: "list", help: "Role menus here.",
          run: (ctx) => ctx.send(ctx.bot.stores.roleMenus.menus(String(ctx.guild.id)).map((m) => `\`#${m.id}\` ${m.title}`).join("\n") || "No role menus."),
        },
        {
          name: "delete", help: "Delete a role menu.", perms: ["ManageRoles"], args: ["menu_id:int"],
          run: (ctx, id) => ctx.send(ctx.bot.stores.roleMenus.delete(String(ctx.guild.id), id) ? ok("Deleted (the message stays).") : fail("No such menu.")),
        },
      ],
    },
  ],
};
