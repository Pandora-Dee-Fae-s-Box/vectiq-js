// utils/enforce.py: what happens when a safety module (link safety, image guard, plugins) catches a message.
//   delete   remove the message and say why in the channel (the notice disappears after a minute)
//   warn     also add a warning case (counts towards moderation.warn_threshold when Moderation is on)
//   timeout  also time the member out for timeout_minutes
//   log      remove nothing, only tell the mod log
import { nameOf } from "./embeds.js";
import { escalate, isStaff, record } from "../modules/moderation.js";

export const ACTIONS = ["delete", "warn", "timeout", "log"];
const warn = (source, ...a) => console.warn(`[${source}]`, ...a);

/** Staff (Manage Messages), bots, and the module's exempt_roles / exempt_channels are never checked. */
export function exempt(bot, message, cfg) {
  const author = message.author;
  if (author?.bot || !message.guild) return true;
  if (isStaff(message.member)) return true;
  for (const ref of cfg.exempt_channels ?? []) {
    const ch = bot.findChannel(message.guild, ref);
    if (ch && String(ch.id) === String(message.channel.id)) return true;
  }
  const roles = new Set();
  for (const r of message.member?.roles?.cache?.values?.() ?? []) {
    if (r?.id) roles.add(String(r.id));
    if (r?.name) roles.add(r.name.toLowerCase());
  }
  for (const id of message.member?.roles?.cache?.keys?.() ?? []) roles.add(String(id));
  return (cfg.exempt_roles ?? []).some((ref) => roles.has(String(ref).toLowerCase().replace(/^@/, "")));
}

/** Apply `action` to `message`. Never throws: a missing permission must not break other listeners. */
export async function enforce(bot, message, { source, reason, action = "delete", timeoutMinutes = 10, detail = "", quote = true }) {
  const guild = message.guild, member = message.member ?? message.author;
  const who = nameOf(member);
  const me = bot.client.user ?? { id: "bot" };
  const mod = bot.isOn("moderation") && bot.loaded?.has?.("moderation");
  if (action !== "log") {
    await Promise.resolve().then(() => message.delete()).catch((e) => warn(source, "could not delete a message:", e?.message));
    try {
      const sent = await message.channel.send(`🧹 ${who}: ${reason}`);
      setTimeout(() => sent?.delete?.().catch(() => {}), 60_000).unref?.();
    } catch { /* ignore */ }
  }
  if (action === "warn" || action === "timeout") {
    if (mod) {
      await record(bot, guild, member, me, "warn", `${source}: ${reason}`);
      const count = bot.stores.moderation.warnings(String(guild.id), String(member.id)).length;
      await escalate(bot, guild, member, count, me, (t) => message.channel.send(t));
    } else {
      bot.stores.moderation.add(String(guild.id), String(member.id), String(me.id), "warn", `${source}: ${reason}`);
    }
  }
  if (action === "timeout") {
    try {
      await member.timeout(timeoutMinutes * 60_000, `${source}: ${reason}`);
      if (mod) await record(bot, guild, member, me, "timeout", `${source}: ${reason}`, { expiresAt: Math.floor(Date.now() / 1000) + timeoutMinutes * 60 });
    } catch (e) {
      warn(source, `could not time out ${who}:`, e?.message);
    }
  }
  if (!mod || action === "log" || action === "delete") {
    const ref = bot.config.get("moderation.log_channel", "");
    if (ref) {
      let text = `**Member:** ${who}\n**Channel:** #${message.channel?.name ?? "?"}\n**Why:** ${reason}`;
      if (detail) text += `\n**Detail:** ${detail}`;
      if (quote && message.content) text += `\n**Message:** ${message.content.slice(0, 300)}`;
      await bot.logTo(guild, ref, `${source}: ${action === "log" ? "flagged" : "removed a message"}`, text).catch(() => {});
    }
  }
  bot.emitEvent(guild, "mod", source, `${who} · ${action} · ${reason}`);
}
