// sentire/roles.py: bringing a Sentire bot into a community — the invite, and a role with exactly its powers.
import { PermissionsBitField } from "vector-sdk-js";

const log = (...a) => console.log("[sentire]", ...a);

/** The official Sentire-001, run by VectorPrivacy (github.com/VectorPrivacy/Sentire, "Getting Started"). */
export const OFFICIAL_NPUB = "npub1pc5sdve5w6wczjhhnzu4te7ayjujlprm2y4ndx044gzsqx0gq64qytz06y";

/** Sentire reads its powers from its role: Manage Messages deletes, Kick and Ban carry out its ladder. */
export function permissions(deleteIt, kick, ban) {
  const flags = [];
  if (deleteIt) flags.push("ManageMessages");
  if (kick) flags.push("KickMembers");
  if (ban) flags.push("BanMembers");
  return new PermissionsBitField(flags);
}

export function memberOf(guild, npub) {
  return guild?.members?.resolve?.(npub) ?? guild?.members?.cache?.get?.(npub) ?? null;
}

export function findRole(guild, name) {
  for (const role of guild?.roles?.cache?.values?.() ?? []) if (role.name === name) return role;
  return null;
}

const bits = (p) => {
  const v = p?.bitfield ?? p ?? 0;
  try { return BigInt(v); } catch { return 0n; }
};
const samePermissions = (role, perms) => (role?.permissions?.equals ? role.permissions.equals(perms) : bits(role?.permissions) === bits(perms));

/** Create or update the role and make sure the member has it. Returns what happened. */
export async function applyRole(guild, npub, name, perms) {
  const member = memberOf(guild, npub);
  if (!member) throw new Error("it hasn't joined this community yet");
  let role = findRole(guild, name);
  let what;
  if (!role) {
    role = await guild.roles.create({ name, permissions: perms });
    what = `made the **${name}** role`;
  } else {
    if (!samePermissions(role, perms)) await role.edit({ permissions: perms });
    what = `updated the **${name}** role`;
  }
  if (!member.roles?.cache?.has?.(role.id)) await member.roles.add(role, "Sentire moderation bot (Vectiq)");
  return what;
}

/** Invite npub; once it has joined (checked every 10 s for wait seconds), give it the role. */
export async function inviteAndGrant(guild, npub, name, perms, { wait = 600 } = {}) {
  if (!memberOf(guild, npub)) await guild.invite(npub);
  const poll = async () => {
    for (let i = 0; i < Math.max(1, Math.floor(wait / 10)); i++) {
      if (memberOf(guild, npub)) {
        try {
          log(`${await applyRole(guild, npub, name, perms)} in ${guild.name}`);
        } catch (e) {
          log(`couldn't give it a role in ${guild.name}: ${e.message}`);
        }
        return;
      }
      await new Promise((r) => setTimeout(r, 10_000).unref?.());
    }
    log(`it didn't join ${guild.name} in time; give it the ${name} role by hand`);
  };
  void poll();
}
