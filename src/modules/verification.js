// cogs/verification.py: new members prove they're human before they can talk: a question, a ✅ reaction, or a
// CAPTCHA web page. The CAPTCHA mode, message gate, device checks, age checks, invite gate and softbans are ported
// from GateBot (https://gitworkshop.dev/henk.tech/Gatebot, MIT).
import { embed, fail, nameOf, ok } from "../utils/embeds.js";
import { isStaff, kickOnSight } from "./moderation.js";
import { serveVerify } from "../web/verify.js";

const NOTICE_SECONDS = 60, INVITE_KICK_SECONDS = 60, SPAM_WINDOW = 15 * 60;
const log = (...a) => console.log("[verification]", ...a);
const mention = (m) => `<@${m.id}>`;
const hasRole = (member, role) => !!role && !!member?.roles?.cache?.has?.(role.id);

/** Record a softban and kick right away (the first kick doesn't count towards escalation). */
export async function softban(bot, guild, member, reason, by = "") {
  bot.stores.gate.softban(String(guild.id), String(member.id), reason, by);
  bot.emitEvent(guild, "mod", "Softbanned", `${member.displayName ?? member.id}: ${reason}`);
  return kickOnSight(bot, guild, member, { count: false });
}

class Verification {
  constructor(bot) {
    this.bot = bot;
    this.spam = new Map();
  }
  v(key, fallback) { return this.bot.config.get(`verification.${key}`, fallback); }
  get mode() { return this.v("mode", "question"); }
  get gate() { return this.bot.stores.gate; }
  get store() { return this.bot.stores.verification; }
  publicUrl() { return String(this.v("public_url") || this.bot.config.get("dashboard.base_url", "")).replace(/\/+$/, ""); }
  where(guild) { return this.bot.findChannel(guild, this.v("channel", "")) ?? guild.systemChannel ?? null; }
  /** The community verified members are invited to (invite gate), or null. */
  target(guild) {
    const ref = String(this.v("invite_to", "") ?? "").trim().toLowerCase();
    if (!ref) return null;
    for (const g of this.bot.client.guilds.cache.values()) if (String(g.id).toLowerCase() === ref || String(g.name).toLowerCase() === ref) return g.id !== guild.id ? g : null;
    return null;
  }
  scope(guild) { return this.target(guild) ?? guild; }
  async log(guild, title, text = "") {
    const ref = this.v("log_channel", "") || this.bot.config.get("moderation.log_channel", "");
    if (ref) await this.bot.logTo(guild, ref, title, text);
  }
  async ensureRole(guild, member) {
    const role = await this.bot.ensureRole(guild, this.v("role", "Verified"));
    if (hasRole(member, role)) return false;
    await member.roles.add(role, "verified");
    return true;
  }
  async grant(guild, member, method = "", isAdult = false, recorded = false) {
    if (!recorded) this.gate.markVerified(String(guild.id), String(member.id), { method: method || this.mode, isAdult });
    await this.ensureRole(guild, member);
    this.bot.emitEvent(guild, "joins", "Member verified", nameOf(member));
    await this.log(guild, "✅ Member verified", `${nameOf(member)} (${method || this.mode})`);
    void this.bot.dispatchEvent("vectiqVerified", guild, member);
  }
  isVerified(guild, member) {
    if (isStaff(member) || this.gate.isVerified(String(guild.id), String(member.id))) return true;
    return hasRole(member, this.bot.findRole(guild, this.v("role", "Verified")));
  }
  /** A public notice that deletes itself, so verification chatter doesn't pile up. */
  async notice(channel, text, seconds = NOTICE_SECONDS) {
    if (!channel) return null;
    try {
      const msg = await channel.send(text);
      setTimeout(() => msg?.delete?.().catch(() => {}), seconds * 1000).unref?.();
      return msg;
    } catch (e) {
      log("notice failed:", e?.message);
      return null;
    }
  }
  /** DM a personal one-time link; the public notice names only the site. If the DM fails, post the link instead. */
  async sendLink(guild, member, channel = null) {
    const token = this.gate.newLink(String(guild.id), String(member.id), String(channel?.id ?? ""));
    const link = `${this.publicUrl()}/verify/${token}`;
    channel ??= this.where(guild);
    try {
      await member.send(`🔐 To talk in **${this.scope(guild).name}**, verify here: ${link}\nIt works once, for ${Number(this.v("link_minutes", 10))} minutes. It's your personal link, so don't share it.`);
    } catch {
      await this.notice(channel, `🔐 ${mention(member)} to talk here, verify first: ${link}`);
      return token;
    }
    let domain = link;
    try { domain = new URL(link).host; } catch { /* keep */ }
    await this.notice(channel, `🔐 ${mention(member)} to talk here, verify first. I've sent you a personal link to **${domain}** by DM. A real verification page only asks for a CAPTCHA: never your key, a sign-in or a download.`);
    return token;
  }
  async challenge(guild, member, channel = null) {
    channel ??= this.where(guild);
    if (this.mode === "captcha") await this.sendLink(guild, member, channel);
    else if (this.mode === "button") {
      if (channel) await (await channel.send(`${mention(member)} react with ✅ to verify.`))?.react?.("✅");
    } else {
      const q = this.store.start(String(guild.id), String(member.id));
      if (channel) await channel.send(`${mention(member)} to join in, type \`${this.bot.config.prefix}verify <answer>\`: **${q}**`);
    }
  }
  async inviteThenKick(lobby, target, member) {
    try {
      await target.invite(String(member.id));
    } catch (e) {
      return log(`invite to ${target.id} failed for ${member.id}:`, e?.message);
    }
    setTimeout(() => member.kick("verified and invited").catch((e) => log("couldn't remove from the lobby:", e?.message)), INVITE_KICK_SECONDS * 1000).unref?.();
  }
  async lobby(guild, member, channel) {
    const target = this.target(guild);
    if (!target) return false;
    const uid = String(member.id);
    if (this.gate.isSoftbanned(String(target.id), uid)) {
      await kickOnSight(this.bot, guild, member, { count: false });
      return true;
    }
    if (this.gate.isVerified(String(target.id), uid)) {
      await this.notice(channel, `${mention(member)} you're verified. Your invite to **${target.name}** is on its way, and you'll leave this lobby in a minute.`);
      void this.inviteThenKick(guild, target, member);
      return true;
    }
    return false;
  }
  async onJoin(member) {
    const guild = member.guild;
    if (!this.bot.serves(guild) || String(member.id) === String(this.bot.client.user?.id)) return;
    if (this.gate.isSoftbanned(String(guild.id), String(member.id))) return; // moderation kicks them
    if (await this.lobby(guild, member, this.where(guild))) return;
    if (this.gate.isVerified(String(guild.id), String(member.id))) return void (await this.ensureRole(guild, member).catch(() => {}));
    await this.challenge(guild, member);
  }
  async onMessage(message) {
    const guild = message.guild, member = message.member;
    if (!guild || !member || message.author?.bot || !this.bot.serves(guild) || String(message.author.id) === String(this.bot.client.user?.id)) return;
    const gid = String(guild.id), uid = String(message.author.id);
    if (this.gate.isSoftbanned(gid, uid)) return;
    if (this.gate.isVerified(gid, uid)) return void (await this.ensureRole(guild, member).catch(() => {}));
    const gate = this.v("gate", "off");
    if (gate === "off" || isStaff(member)) return;
    if (gate === "channel" && message.channel?.id !== this.where(guild)?.id) return;
    if (hasRole(member, this.bot.findRole(guild, this.v("role", "Verified")))) return;
    if (String(message.content ?? "").startsWith(`${this.bot.config.prefix}verify`)) return;
    await message.delete().catch(() => {});
    if (await this.lobby(guild, member, message.channel)) return;
    const limit = Number(this.v("spam_kick", 3) || 0);
    if (limit) {
      const key = `${gid}|${uid}`, t = Date.now() / 1000;
      const hits = (this.spam.get(key) ?? []).filter((h) => h >= t - SPAM_WINDOW);
      hits.push(t);
      this.spam.set(key, hits);
      if (hits.length >= limit) {
        this.spam.delete(key);
        await softban(this.bot, guild, member, "kept posting without verifying");
        return this.log(guild, "⛔ Softbanned for posting without verifying", nameOf(member));
      }
    }
    await this.challenge(guild, member, message.channel);
  }
  async checkCaptcha(token, ip) {
    const c = this.v("captcha", {}) ?? {};
    const secret = process.env[String(c.secret_key_env || "CAPTCHA_SECRET")] ?? "";
    if (!secret) return log(`no CAPTCHA secret: set the ${c.secret_key_env} environment variable`), false;
    const form = new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) });
    try {
      const r = await (this.bot.fetch ?? fetch)(String(c.verify_url), { method: "POST", body: form, signal: AbortSignal.timeout(10_000) });
      return !!(await r.json())?.success;
    } catch (e) {
      return log("CAPTCHA check failed:", e?.message), false;
    }
  }
  needsAge() { return Number(this.v("min_age", 0) || 0) > 0 || !!this.v("adult_role"); }
  /** Complete a web verification. Returns [HTTP status, message for the page]. */
  async finish(token, { captcha, age, ip, cookie, fingerprint }) {
    const link = this.gate.link(token, Number(this.v("link_minutes", 10)));
    if (!link) return [404, `This link has expired. Ask for a new one by typing ${this.bot.config.prefix}verify in the community.`];
    if (link.used) return [400, "This link has already been used."];
    const guild = this.bot.client.guilds.cache.get(link.guild_id);
    const member = guild ? guild.members.resolve(link.user_id) ?? (await guild.members.fetch(link.user_id).catch(() => null)) : null;
    if (!guild || !member) return [404, "You're no longer in the community. Join again to get a new link."];
    if (!(await this.checkCaptcha(captcha, ip))) return [400, "The CAPTCHA wasn't accepted. Please try again."];
    const scope = this.scope(guild);
    const sid = String(scope.id), uid = String(member.id);
    const minAge = Number(this.v("min_age", 0) || 0);
    if (minAge) {
      if (age === null || age === undefined) return [400, `This community asks you to confirm you are at least ${minAge}.`];
      if (age < minAge) {
        this.gate.softban(sid, uid, `under ${minAge}`);
        await kickOnSight(this.bot, guild, member, { count: false });
        this.bot.emitEvent(guild, "mod", "Under the minimum age", nameOf(member));
        await this.log(guild, "🔞 Under the minimum age", `${nameOf(member)} was softbanned and kicked.`);
        return [403, "You don't meet the minimum age for this community."];
      }
    }
    if (!this.gate.claim(token)) return [400, "This link has already been used."];
    const isAdult = age !== null && age !== undefined && age >= 18;
    if (this.v("device_check", true)) {
      const hashes = this.gate.deviceHashes(sid, { ip, cookie, fingerprint });
      if (!this.gate.tryMarkDeviceVerified(sid, uid, hashes, { days: Number(this.v("device_check_days", 30)), isAdult })) {
        const action = this.v("on_duplicate", "refuse");
        this.bot.emitEvent(guild, "mod", "Second account on one device", `${nameOf(member)} (${action})`);
        await this.log(guild, "🖥️ Second account on one device", `${nameOf(member)}: ${action}`);
        if (action === "softban") await softban(this.bot, guild, member, "a second account on a device that already verified");
        else if (action === "kick") await member.kick("a second account on a device that already verified").catch(() => {});
        return [403, "This device was already used to verify another account here. Ask a moderator if you think that's a mistake."];
      }
    } else this.gate.markVerified(sid, uid, { method: "captcha", isAdult });
    const channel = (link.channel_id && guild.channels.resolve?.(link.channel_id)) || this.where(guild);
    if (scope !== guild) {
      await this.notice(channel, `${mention(member)} you're verified. Your invite to **${scope.name}** is on its way, and you'll leave this lobby in a minute.`);
      await member.send(`✅ You're verified and I've invited you to **${scope.name}**. If the invite doesn't show up, restart your app.`).catch(() => {});
      void this.inviteThenKick(guild, scope, member);
      this.bot.emitEvent(guild, "joins", "Member verified", nameOf(member));
      await this.log(guild, "✅ Member verified", `${nameOf(member)}, invited to ${scope.name}`);
      return [200, `You're verified. Look for your invite to ${scope.name} in Vector.`];
    }
    try {
      await this.grant(guild, member, "captcha", isAdult, true);
    } catch (e) {
      log(`verified ${uid} but the role failed (${e?.message}); it's retried when they post`);
    }
    await this.notice(channel, `✅ ${mention(member)} is now verified.`);
    await member.send(`✅ You're verified. You can now talk in **${guild.name}**.`).catch(() => {});
    return [200, `You're verified. Head back to ${guild.name} in Vector.`];
  }
  /** What would stop verification from working here. */
  warnings(guild) {
    const out = [];
    const me = guild.members?.me;
    const p = me?.permissions;
    const admin = !!(p?.has?.("Administrator") || String(guild.ownerId) === String(this.bot.client.user?.id));
    if (!admin && p) {
      if (!p.has("ManageRoles")) out.push("I need **Manage Roles** to give the verified role.");
      if (!p.has("KickMembers")) out.push("I need **Kick Members** for softbans, the spam limit and the invite gate.");
      if (this.v("gate", "off") !== "off" && !p.has("ManageMessages")) out.push("I need **Manage Messages** to hide messages from unverified members.");
    }
    if (!this.bot.findRole(guild, this.v("role", "Verified"))) out.push(`The role **${this.v("role")}** doesn't exist yet; I'll create it the first time someone verifies.`);
    if (this.mode === "captcha") {
      const c = this.v("captcha", {}) ?? {};
      if (!process.env[String(c.secret_key_env || "CAPTCHA_SECRET")]) out.push(`Set the CAPTCHA secret in the **${c.secret_key_env}** environment variable.`);
      if (!this.publicUrl().startsWith("https://")) out.push("Serve the verification page over **https** before you rely on it.");
    }
    if (this.v("invite_to") && !this.target(guild)) out.push(`I'm not in the invite-gate community **${this.v("invite_to")}**, or it is this one.`);
    return out;
  }
}

const ver = (bot) => (bot.verification ??= new Verification(bot));

export default {
  name: "verification",
  setup(bot, state) {
    const v = ver(bot);
    state.prune = setInterval(() => v.gate.prune({ markDays: Number(v.v("device_check_days", 30)), linkMinutes: Number(v.v("link_minutes", 10)) }), 6 * 3600_000);
    state.prune.unref?.();
    if (v.mode === "captcha" && !bot.config.get("modules.dashboard") && !bot.noWeb) {
      try {
        state.server = serveVerify(bot);
        state.server.on("error", (e) => log("verification page:", e.message));
        log(`verification page on ${bot.config.get("dashboard.host")}:${bot.config.get("dashboard.port")} (${v.publicUrl()})`);
      } catch (e) {
        log("couldn't start the verification page:", e?.message);
      }
    }
  },
  teardown(bot, state) {
    clearInterval(state.prune);
    state.server?.close();
  },
  events: {
    guildMemberAdd: (bot, member) => ver(bot).onJoin(member),
    messageCreate: (bot, message) => ver(bot).onMessage(message),
    async messageReactionAdd(bot, reaction, user) {
      const v = ver(bot);
      if (v.mode !== "button" || reaction.emoji?.name !== "✅" || String(user.id) === String(bot.client.user?.id)) return;
      const msg = reaction.message, guild = msg?.guild;
      if (!guild) return;
      const member = guild.members.resolve(user.id) ?? (await guild.members.fetch(user.id).catch(() => null));
      if (member && msg.channel?.id === v.where(guild)?.id && !v.gate.isVerified(String(guild.id), String(member.id))) await v.grant(guild, member, "button");
    },
  },
  commands: [
    {
      name: "verify", guildOnly: true, help: "Verify yourself: answer your question, or get a fresh CAPTCHA link.", args: ["answer:rest?="],
      async run(ctx, answer) {
        const v = ver(ctx.bot);
        const gid = String(ctx.guild.id), uid = String(ctx.author.id);
        if (v.gate.isVerified(gid, uid)) {
          await v.ensureRole(ctx.guild, ctx.member).catch(() => {});
          return ctx.send(ok("You're already verified."));
        }
        if (v.mode === "captcha") return void (await v.sendLink(ctx.guild, ctx.member, ctx.channel));
        if (v.mode === "button") {
          const w = v.where(ctx.guild);
          return ctx.send(ok(`React with ✅ on the message in ${w ? `<#${w.id}>` : "the verification channel"}.`));
        }
        if (!answer) {
          const pending = v.store.pending(gid, uid);
          return ctx.send(`**${pending ? pending.question : v.store.start(gid, uid)}** → \`verify <answer>\``);
        }
        const r = v.store.attempt(gid, uid, answer, Number(v.v("max_attempts", 3)));
        if (r === "ok") {
          await v.grant(ctx.guild, ctx.member, "question");
          await ctx.send(ok(`Welcome in, ${nameOf(ctx.member ?? ctx.author)}!`));
        } else if (r === "wrong") await ctx.send(fail("That's not it. Try again."));
        else if (r === "locked") await ctx.send(fail("Too many wrong answers. Ask a moderator for help."));
        else await ctx.send(ok("You have nothing to verify."));
      },
    },
    {
      name: "forceverify", aliases: ["verifyuser"], guildOnly: true, perms: ["ManageRoles"], help: "Staff: verify someone by hand.", args: ["member:member"],
      async run(ctx, member) {
        const v = ver(ctx.bot);
        v.store.clear(String(ctx.guild.id), String(member.id));
        await v.grant(ctx.guild, member, "staff");
        await ctx.send(ok(`Verified ${nameOf(member)}.`));
      },
    },
    {
      name: "unverify", guildOnly: true, perms: ["ManageRoles"], help: "Staff: take someone's verification and verified role away.", args: ["member:member"],
      async run(ctx, member) {
        const v = ver(ctx.bot);
        v.gate.unverify(String(ctx.guild.id), String(member.id));
        const roles = [v.bot.findRole(ctx.guild, v.v("role", "Verified")), v.bot.findRole(ctx.guild, v.v("adult_role", "") || "")].filter((r) => hasRole(member, r));
        if (roles.length) await member.roles.remove(roles, `unverified by ${ctx.author.id}`).catch(() => {});
        const note = v.mode === "captcha" && v.v("device_check", true) ? " Their device stays marked, so they can't verify themselves again for a while; use `forceverify` to let them back." : "";
        await ctx.send(ok(`Unverified ${nameOf(member)}.${note}`));
      },
    },
    {
      name: "adult", guildOnly: true, help: "Get the adults-only role, if you said you were 18 or over when you verified.",
      async run(ctx) {
        const v = ver(ctx.bot);
        const name = v.v("adult_role", "");
        if (!name) return ctx.send(fail("This community has no adults-only role."));
        if (!v.gate.isAdult(String(v.scope(ctx.guild).id), String(ctx.author.id))) return ctx.send(fail("Only members who said they were 18 or over when they verified can have it."));
        const role = await ctx.bot.ensureRole(ctx.guild, name);
        if (hasRole(ctx.member, role)) return ctx.send(ok("You already have it."));
        await ctx.member.roles.add(role, "18+ at verification");
        await ctx.send(ok(`Gave you **${role.name}**.`));
      },
    },
    {
      name: "verification", guildOnly: true, perms: ["ManageGuild"], help: "How verification is set up here, and anything stopping it from working.",
      async run(ctx) {
        const v = ver(ctx.bot);
        const target = v.target(ctx.guild);
        const lines = [`**Mode:** ${v.mode}`, `**Gate:** ${v.v("gate")}`, `**Role:** ${v.v("role")}`, `**Verified members:** ${v.gate.count(String(v.scope(ctx.guild).id))}`];
        if (v.v("min_age")) lines.push(`**Minimum age:** ${v.v("min_age")}`);
        if (target) lines.push(`**Invite gate:** verified members are invited to ${target.name}`);
        const problems = v.warnings(ctx.guild);
        lines.push("\n" + (problems.length ? problems.map((p) => `⚠️ ${p}`).join("\n") : "✅ Everything I need is in place."));
        await ctx.send({ embed: embed("Verification", lines.join("\n")) });
      },
      subcommands: [
        {
          name: "reset", perms: ["ManageGuild"], help: "Forget every verification here (roles members already have are left alone).",
          async run(ctx) {
            ver(ctx.bot).gate.reset(String(ctx.guild.id));
            await ctx.send(ok("Forgot every verification, link and device mark for this community."));
          },
        },
      ],
    },
  ],
};
