// cogs/updates.py: tells the owners when a newer Vectiq exists and installs it on request.
import { embed, fail, ok } from "../utils/embeds.js";
import * as updates from "../updates.js";

const NOTIFIED = "updates:notified";

class Updater {
  constructor(bot) {
    this.bot = bot;
    this.info = null;
    this.busy = false;
  }
  v(key, fallback) {
    return this.bot.config.get(`updates.${key}`, fallback);
  }
  async refresh(force = false) {
    const every = Number(this.v("every_hours", 12) || 12) * 3600;
    if (force || !this.info || Date.now() / 1000 - this.info.checkedAt >= every) this.info = await (this.bot.updateCheck ?? updates.check)(this.v("repo"));
    return this.info;
  }
  async tell(text) {
    for (const owner of this.bot.config.owners) {
      const user = await this.bot.client.users.fetch(owner).catch(() => null);
      await user?.send?.(text).catch(() => {});
    }
  }
  async tick() {
    if (!this.v("check", true)) return;
    const info = await this.refresh();
    if (info.error || info.behind <= 0) return;
    const settings = this.bot.stores.settings;
    if (this.v("auto_install", false) && info.canUpdate) {
      if (settings.get("", "updates:auto_tried", "") === info.latest) return;
      settings.set("", "updates:auto_tried", info.latest);
      const [good, message] = await this.install("automatic update");
      return this.tell(good ? `Vectiq updated itself to ${info.latest}. ${message}` : `Vectiq tried to update itself to ${info.latest} but couldn't: ${message} Update by hand with \`${this.bot.config.prefix}update now\`.`);
    }
    if (!this.v("notify", true) || settings.get("", NOTIFIED, "") === info.latest) return;
    settings.set("", NOTIFIED, info.latest);
    await this.tell(`A newer Vectiq is ready (${info.current} → ${info.latest}${info.kind === "git" ? `, ${info.behind} changes` : ""}). Update from the dashboard's Updates page, or send me \`${this.bot.config.prefix}update now\`.`);
  }
  /** Restore point, pull, packages, restart. */
  async install(who = "") {
    if (this.busy) return [false, "An update is already running."];
    this.busy = true;
    try {
      const info = await this.refresh(true);
      if (info.error) return [false, `Couldn't reach GitHub: ${info.error}`];
      if (info.behind <= 0) return [false, `You're up to date (${info.current}).`];
      if (!info.canUpdate) return [false, info.how || "This copy can't update itself."];
      if (this.bot.restorePoints) {
        try {
          this.bot.restorePoints.create(`Before updating to ${info.latest}`, "automatic");
        } catch (e) {
          return [false, `Couldn't make a restore point first, so I didn't update: ${e.message}`];
        }
      }
      const [good, message] = await (this.bot.updateApply ?? updates.apply)();
      if (!good) return [false, message];
      console.log(`[updates] updated by ${who || "someone"} to ${info.latest}`);
      this.info = null;
      if (this.v("restart", true)) {
        setTimeout(() => (this.bot.restart ?? updates.restart)(), 3000).unref?.();
        return [true, "Updated. Restarting in a few seconds; I'll be back shortly."];
      }
      return [true, "Updated. Restart Vectiq to run the new version."];
    } finally {
      this.busy = false;
    }
  }
}

const updater = (bot) => (bot.updater ??= new Updater(bot));

export default {
  name: "updates",
  setup(bot, state) {
    state.timer = setInterval(() => void updater(bot).tick().catch(() => {}), 30 * 60_000);
    state.timer.unref?.();
  },
  teardown(bot, state) {
    clearInterval(state.timer);
  },
  commands: [
    {
      name: "update", owner: true, help: "Check for a newer Vectiq.",
      async run(ctx) {
        const info = await updater(ctx.bot).refresh(true);
        if (info.error) return ctx.send(fail(`Couldn't check: ${info.error}`));
        if (info.behind <= 0) return ctx.send(ok(`You're up to date (${info.current}).`));
        const fields = [["Now", info.current, true], ["Newest", info.latest, true]];
        if (info.changes.length) fields.push(["What's new", info.changes.slice(0, 8).map((c) => `• ${c}`).join("\n"), false]);
        await ctx.send({ embed: embed("A newer Vectiq is available", info.canUpdate ? `\`${ctx.prefix}update now\` installs it` : info.how, { fields }) });
      },
      subcommands: [
        {
          name: "now", owner: true, help: "Install the newest Vectiq and restart.",
          async run(ctx) {
            await ctx.send("⏳ Updating…");
            const [good, message] = await updater(ctx.bot).install(ctx.author.id);
            await ctx.send(good ? ok(message) : fail(message));
          },
        },
      ],
    },
  ],
};
