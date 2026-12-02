// cogs/economy.py: a per-community currency with daily and work rewards, a bank, a shop and a rich list.
import { embed, fail, nameOf, ok } from "../utils/embeds.js";
import { formatDuration } from "../utils/durations.js";
import { CheckFailure } from "../commands.js";
import { InsufficientFunds, NotFound, SoldOut } from "../stores/index.js";

const JOBS = ["fixed a relay", "reviewed a pull request", "debugged a mini app", "moderated a busy channel", "delivered a pizza by sled"];
const sym = (bot) => bot.config.get("economy.currency_symbol", "🪙");
const start = (bot) => bot.config.get("economy.start_balance", 0);
const fmt = (bot, n) => `${sym(bot)} ${Number(n).toLocaleString("en-US")}`;
const ids = (ctx, user = ctx.author) => [String(ctx.guild.id), String(user.id)];

export default {
  name: "economy",
  check(ctx) {
    if (!ctx.guild) throw new CheckFailure("The economy works inside a community.");
  },
  events: {
    async messageCreate(bot, message) {
      const reward = bot.config.get("economy.message_reward", 0);
      if (reward && !message.author?.bot && message.guild && bot.serves(message.guild) && !(message.content ?? "").startsWith(bot.config.prefix)) {
        bot.stores.economy.adjust(String(message.guild.id), String(message.author.id), reward, "chat", { start: start(bot) });
      }
    },
  },
  commands: [
    {
      name: "balance", aliases: ["bal", "wallet"], help: "Cash and bank.", args: ["member:member?"],
      async run(ctx, member) {
        const m = member ?? ctx.author;
        const w = ctx.bot.stores.economy.wallet(...ids(ctx, m), { start: start(ctx.bot) });
        await ctx.send({ embed: embed(`${nameOf(m)}'s wallet`, "", { fields: [["Cash", fmt(ctx.bot, w.balance), true], ["Bank", fmt(ctx.bot, w.bank), true], ["Net worth", fmt(ctx.bot, w.total), true]] }) });
      },
    },
    {
      name: "daily", help: "Claim your daily reward; consecutive days pay more.",
      async run(ctx) {
        const e = ctx.bot.config.section("economy");
        const [paid, extra] = ctx.bot.stores.economy.claimDaily(...ids(ctx), { amount: e.daily_amount, bonus: e.daily_streak_bonus, cap: e.daily_streak_cap, start: start(ctx.bot) });
        if (paid === null) return ctx.send(`⏳ Come back in ${formatDuration(extra)}.`);
        await ctx.send(ok(`You claimed ${fmt(ctx.bot, paid)}. Streak: **${extra}** day(s).`));
      },
    },
    {
      name: "work", help: "Earn some coins (has a cooldown).",
      async run(ctx) {
        const e = ctx.bot.config.section("economy");
        const [paid, wait] = ctx.bot.stores.economy.claimWork(...ids(ctx), { low: e.work_min, high: e.work_max, cooldown: e.work_cooldown_minutes * 60, start: start(ctx.bot) });
        if (paid === null) return ctx.send(`⏳ You're tired. Try again in ${formatDuration(wait)}.`);
        await ctx.send(ok(`You ${JOBS[Math.floor(Math.random() * JOBS.length)]} and earned ${fmt(ctx.bot, paid)}.`));
      },
    },
    {
      name: "pay", aliases: ["give"], help: "Send coins to someone.", args: ["member:member", "amount:int"],
      async run(ctx, member, amount) {
        if (member.user?.bot || String(member.id) === String(ctx.author.id) || amount <= 0) return ctx.send(fail("Pick another member and a positive amount."));
        try {
          ctx.bot.stores.economy.transfer(String(ctx.guild.id), String(ctx.author.id), String(member.id), amount, { start: start(ctx.bot) });
        } catch (e) {
          if (e instanceof InsufficientFunds) return ctx.send(fail(`You only have ${fmt(ctx.bot, e.have)}.`));
          throw e;
        }
        await ctx.send(ok(`Sent ${fmt(ctx.bot, amount)} to ${nameOf(member)}.`));
      },
    },
    ...[["deposit", ["dep"], "Move cash into the bank.", "Not enough cash for that.", "Deposited"], ["withdraw", [], "Take cash out of the bank.", "Not enough in the bank for that.", "Withdrew"]].map(([name, aliases, help, no, did]) => ({
      name, aliases, help, args: ["amount:int"],
      async run(ctx, amount) {
        try {
          ctx.bot.stores.economy[name](...ids(ctx), amount);
        } catch (e) {
          if (e instanceof InsufficientFunds || e instanceof RangeError) return ctx.send(fail(no));
          throw e;
        }
        await ctx.send(ok(`${did} ${fmt(ctx.bot, amount)}.`));
      },
    })),
    {
      name: "richest", aliases: ["rich"], help: "The wealthiest members.",
      async run(ctx) {
        const rows = ctx.bot.stores.economy.leaderboard(String(ctx.guild.id));
        if (!rows.length) return ctx.send("Nobody has any coins yet. Try `daily`!");
        const lines = rows.map((w, i) => {
          const m = ctx.guild.members.resolve(w.userId);
          return `\`${String(i + 1).padStart(2)}.\` ${m ? nameOf(m) : w.userId.slice(0, 10)}: ${fmt(ctx.bot, w.total)}`;
        });
        await ctx.send({ embed: embed("Richest members", lines.join("\n")) });
      },
    },
    {
      name: "transactions", aliases: ["txs"], help: "Your last few transactions.",
      async run(ctx) {
        const rows = ctx.bot.stores.economy.history(...ids(ctx));
        await ctx.send({ embed: embed("Your transactions", rows.map((r) => `\`${r.amount >= 0 ? "+" : ""}${r.amount}\` ${r.reason}`).join("\n") || "Nothing yet.") });
      },
    },
    {
      name: "addmoney", help: "Admin: give (or take, negative) coins.", perms: ["Administrator"], args: ["member:member", "amount:int"],
      async run(ctx, member, amount) {
        let cash;
        try {
          cash = ctx.bot.stores.economy.adjust(...ids(ctx, member), amount, `admin ${ctx.author.id}`, { start: start(ctx.bot) });
        } catch (e) {
          if (e instanceof InsufficientFunds) return ctx.send(fail("They don't have that much."));
          throw e;
        }
        await ctx.send(ok(`${nameOf(member)} now has ${fmt(ctx.bot, cash)} in cash.`));
      },
    },
    {
      name: "shop", help: "See what is for sale. Buy with `buy <item>`.",
      async run(ctx) {
        const items = ctx.bot.stores.economy.shop(String(ctx.guild.id));
        if (!items.length) return ctx.send("The shop is empty. Admins: `shop add <price> <name> | <description>`");
        await ctx.send({ embed: embed("Shop", items.map((i) => `**${i.name}** · ${fmt(ctx.bot, i.price)}` + (i.stock !== null ? ` · ${i.stock} left` : "") + (i.description ? `\n  ${i.description}` : "")).join("\n")) });
      },
      subcommands: [
        {
          name: "add", help: "`shop add 500 VIP | Gold name colour` (add `role:<name>` to grant a role).", perms: ["Administrator"], args: ["price:int", "spec:rest"],
          async run(ctx, price, spec) {
            const at = spec.indexOf("|");
            const name = (at < 0 ? spec : spec.slice(0, at)).trim();
            let desc = at < 0 ? "" : spec.slice(at + 1).trim();
            let roleId = null;
            if (desc.includes("role:")) {
              const [d, roleName] = [desc.slice(0, desc.indexOf("role:")), desc.slice(desc.indexOf("role:") + 5)];
              desc = d;
              roleId = String((await ctx.bot.ensureRole(ctx.guild, roleName.trim())).id);
            }
            if (price <= 0 || !name) return ctx.send(fail("Give a positive price and a name."));
            try {
              ctx.bot.stores.economy.addItem(String(ctx.guild.id), name, price, desc.trim(), roleId);
            } catch {
              return ctx.send(fail("An item with that name already exists."));
            }
            await ctx.send(ok(`Added **${name}** for ${fmt(ctx.bot, price)}.`));
          },
        },
        {
          name: "remove", help: "Remove an item.", perms: ["Administrator"], args: ["name:rest"],
          run: (ctx, name) => ctx.send(ctx.bot.stores.economy.removeItem(String(ctx.guild.id), name) ? ok("Removed.") : fail("No such item.")),
        },
      ],
    },
    {
      name: "buy", help: "Buy something from the shop.", args: ["item:rest"],
      async run(ctx, item) {
        let bought;
        try {
          bought = ctx.bot.stores.economy.buy(...ids(ctx), item, { start: start(ctx.bot) });
        } catch (e) {
          if (e instanceof NotFound) return ctx.send(fail("No such item."));
          if (e instanceof SoldOut) return ctx.send(fail("That is sold out."));
          if (e instanceof InsufficientFunds) return ctx.send(fail(`You need ${fmt(ctx.bot, e.needed)} but have ${fmt(ctx.bot, e.have)}.`));
          throw e;
        }
        if (bought.role_id) {
          const role = ctx.guild.roles.resolve(bought.role_id);
          if (role) await ctx.author.roles?.add(role, "shop purchase");
        }
        await ctx.send(ok(`You bought **${bought.name}** for ${fmt(ctx.bot, bought.price)}.`));
      },
    },
    {
      name: "inventory", aliases: ["inv"], help: "What you own.",
      async run(ctx) {
        const rows = ctx.bot.stores.economy.inventory(...ids(ctx));
        await ctx.send({ embed: embed("Inventory", rows.map((r) => `${r.quantity}× ${r.name}`).join("\n") || "Empty.") });
      },
    },
  ],
};
