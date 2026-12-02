// cogs/dashboard.py: runs the web dashboard inside the bot's process and adds `!dashboard` (DMs you a sign-in link).
import { fail, ok } from "../utils/embeds.js";
import { maySignIn, serveDashboard } from "../web/dashboard/server.js";

const log = (...a) => console.log(new Date().toISOString(), "vectiq dashboard", ...a);

export default {
  name: "dashboard",
  setup(bot, state) {
    if (bot.noWeb) return;
    try {
      state.server = serveDashboard(bot);
      state.server.on("error", (e) => log("dashboard:", e.message));
    } catch (e) {
      log("couldn't start the dashboard:", e?.message ?? e);
    }
  },
  teardown(bot, state) {
    state.server?.close();
    state.server = null;
  },
  commands: [
    {
      name: "dashboard", aliases: ["dash"], help: "DM you a one-time sign-in link for the web dashboard.",
      async run(ctx) {
        const bot = ctx.bot;
        if (!bot.loaded.has("dashboard") || !bot.loaded.get("dashboard").state?.server) {
          return ctx.send(fail("The dashboard isn't running."));
        }
        const npub = String(ctx.author.id);
        if (!maySignIn(bot, npub)) return ctx.send(fail("The dashboard is for community admins and bot owners."));
        const minutes = Number(bot.config.get("dashboard.code_minutes", 10));
        const [code, link] = bot.stores.dashboard.newLogin(npub, minutes * 60);
        const base = String(bot.config.get("dashboard.base_url", "")).replace(/\/+$/, "");
        try {
          await ctx.author.send(`🔐 **Vectiq dashboard sign-in**\nCode: **${code}**\nOr open: ${base}/auth/link?t=${link}\nIt works once and expires in ${minutes} minutes. If you didn't ask for this, ignore it.`);
        } catch {
          return ctx.send(fail("I couldn't DM you the sign-in link. Check your privacy settings."));
        }
        if (ctx.guild) await ctx.send(ok("Sent you a sign-in link by DM."));
      },
    },
  ],
};
