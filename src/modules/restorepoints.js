// cogs/restorepoints.py: scheduled restore points, and `!restorepoint` for bot owners.
import { embed, fail, ok } from "../utils/embeds.js";
import { RestorePoints, size } from "../backup.js";

const points = (bot) => (bot.restorePoints ??= new RestorePoints(bot));

export default {
  name: "restorepoints",
  setup(bot, state) {
    points(bot);
    const tick = async () => {
      const hours = Number(bot.config.get("backup.every_hours", 24) || 0);
      if (hours <= 0) return;
      const last = points(bot).last("scheduled");
      if (last && Date.now() / 1000 - last.created_at < hours * 3600) return;
      try {
        points(bot).create("Scheduled restore point", "scheduled");
      } catch (e) {
        for (const owner of bot.config.owners) {
          const user = await bot.client.users.fetch(owner).catch(() => null);
          await user?.send?.(`⚠️ I couldn't make the scheduled restore point: ${e.message}`).catch(() => {});
        }
      }
    };
    state.timer = setInterval(() => void tick(), 15 * 60_000);
    state.timer.unref?.();
    state.first = setTimeout(() => void tick(), 5_000);
    state.first.unref?.();
  },
  teardown(bot, state) {
    clearInterval(state.timer);
    clearTimeout(state.first);
  },
  commands: [
    {
      name: "restorepoint", aliases: ["restorepoints", "backup"], owner: true, help: "List restore points, newest first.",
      async run(ctx) {
        const list = points(ctx.bot).list().slice(0, 15);
        if (!list.length) return ctx.send(ok("No restore points yet. Make one with `restorepoint create <description>`."));
        const lines = list.map((p, i) => `\`${String(i + 1).padStart(2)}\` ${p.when} · ${p.kind} · ${size(p.size)}\n      ${p.label}`);
        await ctx.send({ embed: embed("Restore points", lines.join("\n") + "\n\nGo back with `restorepoint rollback <number>`.") });
      },
      subcommands: [
        {
          name: "create", owner: true, help: "Make a restore point now, with a description to remember it by.", args: ["description:rest?"],
          async run(ctx, description) {
            const p = points(ctx.bot).create(description || `Made in chat by ${ctx.author.displayName ?? ctx.author.id}`, "manual");
            await ctx.send(ok(`Made a restore point: **${p.label}** (${size(p.size)}).`));
          },
        },
        {
          name: "rollback", owner: true, help: "Go back to a restore point. Add `confirm` to do it.", args: ["number", "confirm?="],
          async run(ctx, number, confirm) {
            const p = points(ctx.bot).get(number);
            if (!p) return ctx.send(fail("No restore point with that number. See `restorepoint`."));
            if (String(confirm).toLowerCase() !== "confirm") {
              return ctx.send(`This takes everything back to **${p.when}** (${p.label}). I'll save how things are now first, so you can undo it.\nType \`restorepoint rollback ${number} confirm\` to go ahead.`);
            }
            const before = ctx.bot.registry.map((m) => ctx.bot.isOn(m.name)).join();
            try {
              points(ctx.bot).rollback(p);
            } catch (e) {
              if (e instanceof RangeError) return ctx.send(fail(`Can't roll back: ${e.message}`));
              throw e;
            }
            await ctx.bot.applySettings();
            const changed = before !== ctx.bot.registry.map((m) => ctx.bot.isOn(m.name)).join();
            await ctx.send(ok(`Rolled back to ${p.when}.${changed ? " Features that were switched on or off there have been switched back." : ""} To undo, roll back to the newest point (\`restorepoint rollback 1 confirm\`).`));
          },
        },
      ],
    },
  ],
};
