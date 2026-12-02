// cogs/imageguard.py: polices pictures. A blocklist of known pictures always works; nudity detection is optional.
import { Detector, DetectorUnavailable, dhash } from "../imagecheck.js";
import { embed, fail, ok, table } from "../utils/embeds.js";
import { enforce, exempt } from "../utils/enforce.js";

const PICTURE = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "avif"]);
export const isPicture = (att) => PICTURE.has(String(att.extension || String(att.name ?? "").split(".").pop() || "").toLowerCase().replace(/^\./, "")) || String(att.contentType ?? "").startsWith("image/");
const cfgOf = (bot) => bot.config.section("imageguard");
const read = (att) => (att.download ?? att.read).call(att);

function detector(bot, state) {
  const cfg = cfgOf(bot);
  const key = JSON.stringify(["detector", "nsfw_detector", "sightengine", "http"].map((k) => cfg[k]));
  if (!state.detector || state.key !== key) Object.assign(state, { detector: new Detector(cfg), key });
  return state.detector;
}

/** [reason, detail] when the picture must go, else null. A broken picture is let through. */
async function inspect(bot, state, gid, data) {
  const cfg = cfgOf(bot);
  if (data.length > Number(cfg.max_mb ?? 15) * 1024 * 1024) return null;
  let h;
  try {
    h = await dhash(data);
  } catch (e) {
    if (e instanceof DetectorUnavailable && !state.warned?.has("sharp")) (state.warned ??= new Set()).add("sharp"), console.error(`[imageguard] ${e.message}`);
    return null;
  }
  if (cfg.blocklist ?? true) {
    const hit = bot.stores.imageBlocks.match(gid, h, Number(cfg.match_distance ?? 6));
    if (hit) return ["that picture isn't allowed here", `matches blocked picture #${hit.id} ${hit.note ?? ""}`.trim()];
  }
  const det = detector(bot, state);
  if (det.name === "off") return null;
  let score, label;
  try {
    [score, label] = await det.score(data);
  } catch (e) {
    if (e instanceof DetectorUnavailable) {
      if (!(state.warned ??= new Set()).has(det.name)) state.warned.add(det.name), console.error(`[imageguard] ${e.message}`);
    } else console.warn(`[imageguard] the ${det.name} detector failed: ${e.message}`);
    return null;
  }
  if (score >= Number(cfg.threshold ?? 0.7)) {
    if (cfg.remember ?? true) bot.stores.imageBlocks.add(gid, h, `auto: ${label} ${score.toFixed(2)}`, String(bot.client.user?.id ?? ""));
    return ["that picture isn't allowed here", `${det.name}: ${label} ${score.toFixed(2)}`];
  }
  return null;
}

/** Pictures attached to the command, or to the message it replies to. */
async function pictures(ctx) {
  const msgs = [ctx.message];
  if (ctx.message.reference) {
    const target = await (ctx.message.fetchReference?.() ?? ctx.channel.messages?.fetch?.(ctx.message.reference.messageId))?.catch?.(() => null);
    if (target) msgs.push(target), (ctx.replyTarget = target);
  }
  const out = [];
  for (const m of msgs) for (const att of m.attachments?.values?.() ?? []) if (isPicture(att)) out.push(await read(att));
  return out;
}

export default {
  name: "imageguard",
  setup(bot, state) {
    bot.imageGuard = state;
  },
  events: {
    async messageCreate(bot, message, state) {
      const cfg = cfgOf(bot);
      if (!message.guild || !bot.serves(message.guild) || !message.attachments?.size) return;
      if (exempt(bot, message, { ...cfg, exempt_channels: [...(cfg.exempt_channels ?? []), ...(cfg.allow_channels ?? [])] })) return;
      for (const att of message.attachments.values()) {
        if (!isPicture(att)) continue;
        let data;
        try {
          data = await read(att);
        } catch (e) {
          console.warn(`[imageguard] couldn't download a picture: ${e.message}`);
          continue;
        }
        const hit = await inspect(bot, state, String(message.guild.id), data);
        if (hit) {
          await enforce(bot, message, { source: "image guard", reason: hit[0], detail: hit[1], action: cfg.action ?? "delete", timeoutMinutes: Number(cfg.timeout_minutes ?? 10) });
          return;
        }
      }
    },
  },
  commands: [
    {
      name: "imageguard", aliases: ["ig"], perms: ["ManageMessages"], guildOnly: true, help: "Show the image guard's settings.",
      async run(ctx) {
        const cfg = cfgOf(ctx.bot);
        const n = ctx.bot.stores.imageBlocks.list(String(ctx.guild.id)).length;
        const det = cfg.detector ?? "off";
        const level = det !== "off" ? ` (removes at ${Number(cfg.threshold ?? 0.7).toFixed(2)} and above)` : "";
        await ctx.send({ embed: embed("Image guard", `Detector: **${det}**${level}\nBlocked pictures: **${n}**\nAction: **${cfg.action ?? "delete"}**\n\nReply to a picture with \`${ctx.prefix}imageguard block [note]\` to block it, \`${ctx.prefix}imageguard list\`, \`${ctx.prefix}imageguard unblock <id>\`, \`${ctx.prefix}imageguard test\` (attach or reply to a picture).`) });
      },
      subcommands: [
        {
          name: "block", help: "Block a picture: attach it, or reply to the message that has it.", args: ["note:rest?="],
          async run(ctx, note) {
            const pics = await pictures(ctx);
            if (!pics.length) return ctx.send(fail("Attach a picture or reply to a message that has one."));
            const ids = [];
            for (const data of pics) {
              try {
                ids.push(ctx.bot.stores.imageBlocks.add(String(ctx.guild.id), await dhash(data), note ?? "", String(ctx.author.id)));
              } catch { /* not a picture */ }
            }
            await ctx.send(ok(`Blocked ${ids.length} picture(s): ${ids.map((i) => `#${i}`).join(", ")}`));
            await ctx.replyTarget?.delete?.().catch(() => {});
          },
        },
        {
          name: "unblock", help: "Allow a blocked picture again.", args: ["id:int"],
          async run(ctx, id) {
            const done = ctx.bot.stores.imageBlocks.remove(String(ctx.guild.id), id);
            await ctx.send(done ? ok(`Picture #${id} is allowed again.`) : fail(`No blocked picture #${id}.`));
          },
        },
        {
          name: "list", help: "The blocked pictures.",
          async run(ctx) {
            const rows = ctx.bot.stores.imageBlocks.list(String(ctx.guild.id));
            if (!rows.length) return ctx.send("No blocked pictures yet.");
            await ctx.send({ embed: embed("Blocked pictures", table(rows.slice(0, 25).map((r) => [String(r.id), r.note || "-"]), ["#", "note"])) });
          },
        },
        {
          name: "test", help: "Check a picture without removing anything.",
          async run(ctx) {
            const pics = await pictures(ctx);
            if (!pics.length) return ctx.send(fail("Attach a picture or reply to a message that has one."));
            const det = detector(ctx.bot, ctx.bot.imageGuard);
            const lines = [];
            for (const data of pics) {
              const hit = ctx.bot.stores.imageBlocks.match(String(ctx.guild.id), await dhash(data), Number(cfgOf(ctx.bot).match_distance ?? 6));
              let line = `blocklist: ${hit ? `#${hit.id}` : "no match"}`;
              if (det.name !== "off") {
                try {
                  const [score, label] = await det.score(data);
                  line += ` · ${det.name}: ${label} ${score.toFixed(2)}`;
                } catch (e) {
                  line += ` · ${det.name}: ${e.message}`;
                }
              }
              lines.push(line);
            }
            await ctx.send(lines.join("\n"));
          },
        },
      ],
    },
  ],
};
