// cogs/webhooks.py: webhooks declared in config.yaml (webhooks.hooks). Missing ones are created on start and on
// `!webhooks sync`, their secret URL is DMed to whoever `notify` names, chosen Vectiq events are mirrored into the
// channel, and with webhooks.server.enabled the HTTP endpoint that outside tools post to is served too.
import { embed, fail, ok, short } from "../utils/embeds.js";
import { ConfigError } from "../config.js";

const log = (...a) => console.log(new Date().toISOString(), "vectiq webhooks", ...a);
const hooks = (bot) => (bot.config.get("webhooks.hooks", []) ?? []).map((h) => ({ ...h }));

function guildFor(bot, hook) {
  const ref = String(hook.community ?? "").trim().toLowerCase();
  const guilds = [...bot.client.guilds.cache.values()].filter((g) => bot.serves(g));
  if (!ref) return guilds[0] ?? null;
  return guilds.find((g) => String(g.id).toLowerCase() === ref || g.name.toLowerCase() === ref) ?? null;
}

async function deliver(bot, hook, guild, name, channel, url) {
  const targets = [];
  for (const who of hook.notify ?? ["owners"]) targets.push(...(who === "owners" ? bot.config.owners : [String(who)]));
  const text = `**Webhook “${name}”** for #${channel.name} in ${guild.name}\n\`${url}\`\nUse it anywhere a Discord webhook URL works. Keep it secret.`;
  let sent = 0;
  for (const npub of new Set(targets)) {
    try {
      const user = await bot.client.users.fetch(npub);
      await user.send(text);
      sent++;
    } catch (e) {
      log(`could not DM webhook ${name} to ${short(npub)}: ${e.message}`);
    }
  }
  if (!sent) log(`webhook ${name} was created but nobody was told its URL; run \`!webhooks rotate ${name}\``);
}

/** Create what is missing. Returns lines about what happened. */
export async function sync(bot, state) {
  const report = [];
  const store = bot.client.webhookStore;
  state.resolved.clear();
  for (const hook of hooks(bot)) {
    const name = hook.name;
    const guild = guildFor(bot, hook);
    const channel = guild ? bot.findChannel(guild, hook.channel) : null;
    if (!channel) {
      report.push(`⚠️ ${name}: channel '${hook.channel}' not found`);
      continue;
    }
    state.resolved.set(name, [guild, channel]);
    if (store.list({ channelId: String(channel.id) }).some((w) => w.name === name)) {
      report.push(`• ${name}: already set up in #${channel.name}`);
      continue;
    }
    const wh = await channel.createWebhook({ name });
    report.push(`✅ ${name}: created in #${channel.name}`);
    await deliver(bot, hook, guild, name, channel, wh.url);
  }
  for (const line of report) log(line);
  return report;
}

export default {
  name: "webhooks",
  async setup(bot, state) {
    state.resolved = new Map(); // hook name -> [guild, channel]
    state.onEvent = async (guild, kind, title, text) => {
      for (const hook of hooks(bot)) {
        if (!(hook.events ?? []).includes(kind)) continue;
        const target = state.resolved.get(hook.name);
        if (target && String(target[0].id) === String(guild?.id)) await target[1].send({ embeds: [embed(title, text, { footer: `${hook.name} · ${kind}` })] }).catch((e) => log(`mirror to ${hook.name} failed: ${e.message}`));
      }
    };
    bot.on("vectiq_event", state.onEvent);
    await sync(bot, state).catch((e) => log(`sync failed: ${e.message}`));
    if (bot.config.get("webhooks.server.enabled")) {
      const { serveWebhooks } = await import("vector-sdk-js/webhooks");
      const s = bot.config.section("webhooks").server;
      state.server = await serveWebhooks(bot.client, { host: s.host, port: Number(s.port), baseUrl: s.base_url, adminKey: process.env[s.admin_key_env || "WEBHOOKS_ADMIN_KEY"] || undefined });
      log(`webhook server on ${s.host}:${s.port} (public ${s.base_url})`);
    }
  },
  teardown(bot, state) {
    bot.off("vectiq_event", state.onEvent);
    state.server?.close();
  },
  events: {
    /** The first start joins the community after the bot is ready, so hooks for it are set up here. */
    async guildCreate(bot, guild, state) {
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        if (!(await sync(bot, state)).some((l) => l.includes("not found"))) return;
      }
    },
  },
  commands: [
    {
      name: "webhooks", owner: true, help: "Hooks declared in config.yaml.",
      async run(ctx, _, state = ctx.bot.loaded.get("webhooks").state) {
        const rows = hooks(ctx.bot).map((h) => {
          const t = state.resolved.get(h.name);
          return `**${h.name}** → ${t ? `#${t[1].name}` : "⚠️ channel not found"} · events: ${(h.events ?? []).join(", ") || "none"}`;
        });
        await ctx.send({ embed: embed("Webhooks", rows.join("\n") || "None declared. Add some under `webhooks.hooks` in config.yaml, then `webhooks sync`.") });
      },
      subcommands: [
        {
          name: "sync", owner: true, help: "Re-read config.yaml and create any missing hooks.",
          async run(ctx) {
            try {
              ctx.bot.config.reload();
            } catch (e) {
              if (e instanceof ConfigError) return ctx.send(fail(e.message));
              throw e;
            }
            await ctx.send((await sync(ctx.bot, ctx.bot.loaded.get("webhooks").state)).join("\n") || "No hooks declared.");
          },
        },
        {
          name: "rotate", owner: true, help: "Make a fresh URL for a declared hook (the old one stops working) and DM it.", args: ["name"],
          async run(ctx, name) {
            const state = ctx.bot.loaded.get("webhooks").state;
            const target = state.resolved.get(name);
            if (!hooks(ctx.bot).some((h) => h.name === name) || !target) return ctx.send(fail("No such hook, or its channel was not found."));
            const store = ctx.bot.client.webhookStore;
            for (const w of store.list({ channelId: String(target[1].id) })) if (w.name === name) store.delete(w.id);
            const wh = await target[1].createWebhook({ name });
            try {
              await ctx.author.send(`**${name}** → \`${wh.url}\``);
            } catch {
              return ctx.send(fail("Made a new hook but couldn't DM you the URL."));
            }
            await ctx.send(ok("New URL sent to your DMs."));
          },
        },
        {
          name: "test", owner: true, help: "Post a test message through a hook's channel.", args: ["name"],
          async run(ctx, name) {
            const target = ctx.bot.loaded.get("webhooks").state.resolved.get(name);
            if (!target) return ctx.send(fail("No such hook."));
            await target[1].send({ embeds: [embed("Vectiq webhook test", `Hook **${name}** is wired up.`)] });
            await ctx.send(ok("Sent."));
          },
        },
      ],
    },
  ],
};
