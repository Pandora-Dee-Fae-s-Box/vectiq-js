// dashboard/access.py: who may sign in to the dashboard and what they may see and change.
//
// Bot owners and a community's owner can do everything. Community admins can too, unless the owner says otherwise.
// On top of that, a community's owner (or a bot owner) can give Vector roles access to parts of the dashboard: for
// each area, nothing, looking, or changing things (see AREAS and PRESETS).
//
// Everything is checked live against Vector on every request, so taking someone's role away takes effect at once,
// even in a session that is already open.

const NPUB_CHARS = new Set("023456789acdefghjklmnpqrstuvwxyz");

/** Accept `npub1…` or `nostr:npub1…`; return the bare npub or null. */
export function cleanNpub(value) {
  const v = String(value ?? "").trim().toLowerCase().replace(/^nostr:/, "").replace(/^@/, "");
  if (v.startsWith("npub1") && v.length >= 59 && v.length <= 70 && [...v.slice(5)].every((c) => NPUB_CHARS.has(c))) return v;
  return null;
}

/** The signed-in person, shaped enough like a Member for the cogs' helpers (record, launch...). */
export class Actor {
  constructor(npub, displayName) {
    this.npub = npub;
    this.displayName = displayName;
  }
  get id() { return this.npub; }
  get mention() { return `nostr:${this.npub}`; }
  toString() { return this.displayName; }
}

export function memberOf(guild, npub) {
  try {
    return guild?.members?.resolve?.(npub) ?? null;
  } catch {
    return null;
  }
}

const roleIds = (member) => {
  const roles = member?.roles;
  if (!roles) return new Set();
  const cache = roles.cache ?? roles;
  if (cache && typeof cache.keys === "function") return new Set([...cache.keys()].map(String));
  if (Array.isArray(cache)) return new Set(cache.map((r) => String(r?.id ?? r)));
  return new Set();
};

const perms = (member) => member?.permissions ?? member?.guild_permissions ?? null;
const hasPerm = (member, name) => {
  const p = perms(member);
  if (!p) return false;
  return typeof p.has === "function" ? p.has(name) : !!(p[name] ?? p[name.toLowerCase()]);
};

/** Community admins and people with Manage Community may use the dashboard for that community. */
export function canManage(guild, member) {
  if (!member) return false;
  const ownerId = guild?.ownerId ?? guild?.owner_id;
  if (String(ownerId ?? "") === String(member.npub ?? member.id ?? "")) return true;
  if (hasPerm(member, "Administrator")) return true;
  return hasPerm(member, "ManageGuild");
}

// Areas of a community's dashboard: id, label, what it covers.
export const AREAS = [
  ["overview", "Overview", "the community at a glance"],
  ["members", "Members", "the member list and profiles; giving and taking roles"],
  ["moderation", "Moderation", "cases and bans; warning, timing out, kicking and banning members"],
  ["tickets", "Tickets", "reading, claiming and closing tickets"],
  ["structure", "Channels & roles", "channels, categories, roles and their permissions"],
  ["rolemenus", "Role menus", "reaction role menus"],
  ["onboarding", "Onboarding", "who has finished onboarding; reposting the menu"],
  ["leveling", "Leveling", "levels, rewards, and members' XP"],
  ["economy", "Economy", "the shop and members' coins"],
  ["giveaways", "Giveaways", "starting, ending and rerolling giveaways"],
  ["games", "Games", "starting mini games"],
  ["securitycam", "Security cam", "the security cam settings"],
  ["announce", "Announce", "posting announcements as the bot"],
  ["modules", "Module pages", "pages that modules add, like Sentire's"],
  ["audit", "Audit log", "what was changed on the dashboard, and by whom"],
];
export const AREA_IDS = AREAS.map((a) => a[0]);
export const LEVELS = ["none", "view", "manage"];
export const FULL = Object.fromEntries(AREA_IDS.map((a) => [a, "manage"]));
export const PRESETS = {
  full: { ...FULL },
  moderator: { overview: "view", members: "manage", moderation: "manage", tickets: "manage", onboarding: "view", audit: "view" },
  helper: { overview: "view", members: "view", tickets: "manage" },
  viewer: Object.fromEntries(AREA_IDS.map((a) => [a, "view"])),
  none: {},
};

// The first part of /api/c/<community>/<part>/... and the area it belongs to. Anything not listed needs full access.
export const ROUTE_AREAS = {
  overview: "overview", "setup-check": "overview", members: "members", cases: "moderation",
  bans: "moderation", tickets: "tickets", structure: "structure", channels: "structure",
  categories: "structure", overwrites: "structure", roles: "structure", "roles-order": "structure",
  everyone: "structure", rolemenus: "rolemenus", onboarding: "onboarding", leveling: "leveling",
  "leaderboard.png": "leveling", rewards: "leveling", economy: "economy", shop: "economy",
  giveaways: "giveaways", games: "games", securitycam: "securitycam", announce: "announce",
  audit: "audit", "command-limits": "structure",
};
// /members/<id>/<what> changes belong to the area that owns <what>
export const MEMBER_ACTIONS = { action: "moderation", xp: "leveling", coins: "economy", roles: "members" };

/** A role's areas as {area: "view"|"manage"}; unknown areas and levels are dropped. */
export function cleanLevels(raw) {
  if (typeof raw === "string") return { ...(PRESETS[raw] ?? {}) };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([a, lv]) => AREA_IDS.includes(a) && (lv === "view" || lv === "manage")));
}

/** The most of each area that any of `grants` gives. */
export function merge(...grants) {
  const out = {};
  for (const g of grants) {
    for (const [a, lv] of Object.entries(g ?? {})) {
      if (LEVELS.indexOf(lv) > LEVELS.indexOf(out[a] ?? "none")) out[a] = lv;
    }
  }
  return out;
}

/** (area, changes something) for a community API call; area null = only full access may do it. */
export function areaOf(method, rest = []) {
  const write = !["GET", "HEAD", "OPTIONS"].includes(String(method).toUpperCase());
  if (!rest.length) return [null, write];
  const head = rest[0];
  if (head === "channels" && !write) return ["", false]; // the channel list feeds every page's pickers: any access will do
  if (head === "members" && rest.length >= 3 && write) return [MEMBER_ACTIONS[rest[2]] ?? null, true];
  return [ROUTE_AREAS[head] ?? null, write];
}

export class Access {
  constructor(bot) {
    this.bot = bot;
    this.rules = {}; // community id -> {admins: levels, roles: [{role_id, name, areas}]}
  }

  load(store) {
    this.rules = Object.fromEntries(Object.entries(store.accessRules()).map(([gid, r]) => [gid, Access.cleanRules(r)]));
    return this;
  }

  static cleanRules(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const roles = [];
    for (const r of Array.isArray(src.roles) ? src.roles : []) {
      if (r && typeof r === "object" && String(r.role_id ?? "").trim()) {
        roles.push({ role_id: String(r.role_id), name: String(r.name ?? "").slice(0, 100), areas: cleanLevels(r.areas) });
      }
    }
    return { admins: cleanLevels(src.admins ?? "full"), roles };
  }

  isCommunityOwner(guild, npub) {
    return String(guild?.ownerId ?? guild?.owner_id ?? "").toLowerCase() === String(npub).toLowerCase();
  }

  /** Who sets the community's dashboard access: its owner and bot owners. */
  canConfigure(guild, npub) {
    return this.isOwner(npub) || this.isCommunityOwner(guild, npub);
  }

  /** What `npub` may do in `guild`'s dashboard: {area: "view"|"manage"} ({} = nothing). */
  levels(guild, npub) {
    if (this.canConfigure(guild, npub)) return { ...FULL };
    const member = memberOf(guild, npub);
    if (!member) return {};
    const rules = this.rules[String(guild.id)] ?? { admins: { ...FULL }, roles: [] };
    const grants = [];
    if (canManage(guild, member)) grants.push(rules.admins);
    const have = roleIds(member);
    grants.push(...rules.roles.filter((r) => have.has(r.role_id)).map((r) => r.areas));
    return merge(...grants);
  }

  allows(guild, npub, area, write) {
    const lv = this.levels(guild, npub);
    if (area === null) return AREA_IDS.every((a) => lv[a] === "manage");
    if (area === "") return Object.keys(lv).length > 0;
    return lv[area] === "manage" || (!write && lv[area] === "view");
  }

  communities() {
    return [...(this.bot.client?.guilds?.cache?.values?.() ?? [])].filter((g) => this.bot.serves(g));
  }

  /** Bot owners from config.yaml; with none set, the owner of any served community counts. */
  isOwner(npub) {
    const owners = (this.bot.config.owners ?? []).map((o) => String(o).toLowerCase());
    if (owners.length) return owners.includes(String(npub).toLowerCase());
    return this.communities().some((g) => String(g.ownerId ?? g.owner_id ?? "").toLowerCase() === String(npub).toLowerCase());
  }

  /** Communities whose dashboard `npub` may open (any access at all). */
  manageable(npub) {
    return this.communities().filter((g) => Object.keys(this.levels(g, npub)).length > 0);
  }

  maySignIn(npub) {
    return this.isOwner(npub) || this.manageable(npub).length > 0;
  }

  /** The community if `npub` may manage it, else null. */
  guild(npub, guildId) {
    const g = this.bot.client?.guilds?.cache?.get?.(guildId) ?? null;
    if (!g || !this.bot.serves(g)) return null;
    return Object.keys(this.levels(g, npub)).length > 0 ? g : null;
  }

  /** A Member when the person is in `guild`, otherwise a stand-in with the same few attributes. */
  actor(npub, guild = null) {
    const m = guild !== null ? memberOf(guild, npub) : null;
    if (m) return m;
    for (const g of this.communities()) {
      const found = memberOf(g, npub);
      if (found) return new Actor(npub, found.displayName ?? found.display_name ?? `${npub.slice(0, 12)}…`);
    }
    return new Actor(npub, `${npub.slice(0, 12)}…`);
  }
}
