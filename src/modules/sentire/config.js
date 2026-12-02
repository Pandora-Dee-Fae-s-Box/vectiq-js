// sentire/config.py: Sentire's sentinel.toml, written from Vectiq's `sentire:` settings.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dumps } from "./toml.js";

export const NSEC_ENV = "SENTINEL_NSEC";

export const DEFAULTS = {
  binary: "",                 // blank = data/sentire/bin/sentinel, then `sentinel` on PATH
  name: "Sentire",            // its Vector profile name
  communities: [],            // community ids or names; blank = every community Vectiq serves
  mod_channel: "",            // where it announces sentences; blank = moderation.log_channel
  poll_secs: 120,
  arm: { warn: false, delete: false, kick: false, ban: false, raid: false },
  banned_words: [],
  word_gravity: "grave",
  blocked_links: [],
  link_gravity: "serious",
  rate: { enabled: true, per_secs: 60, messages: 10, gravity: "minor" },
  repetition: { enabled: true, times: 4, gravity: "minor" },
  mass_tagging: { enabled: true, times: 15, gravity: "serious" },
  ladder: { warn_at: 1, kick_at: 36, ban_at: 48, decay_half_life_hours: 168 },
  raid: { response: "kick", min_confidence: 75, tripwire_accounts: 5, tripwire_secs: 30 },
  vision: { enabled: false, provider: "openai", base_url: "http://127.0.0.1:8080/v1", model: "llava",
            api_key_env: "", allow_remote: false, video: true },
  extra: {},                  // any other sentinel.toml settings, merged in as written
  config_file: "",            // use your own sentinel.toml instead of the one Vectiq writes
  log_lines: 300,             // lines of its output kept for !sentire log and the dashboard
};

export const GRAVITIES = ["note", "minor", "serious", "grave"];
export const RAID_RESPONSES = ["report", "kick", "ban"];

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
export function deepMerge(base, over) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(over ?? {})) out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : structuredClone(v);
  return out;
}

/** The sentinel.toml contents as a plain object. */
export function build(cfg, { communities = ["*"], modChannel = "" } = {}) {
  const c = deepMerge(DEFAULTS, cfg);
  const rules = { window_hours: 168, window_messages: 4000 };
  if (c.banned_words.length) rules.words = [{ id: "vectiq-words", patterns: c.banned_words.map(String), gravity: c.word_gravity }];
  if (c.blocked_links.length) rules.links = [{ id: "vectiq-links", domains: c.blocked_links.map((d) => String(d).toLowerCase().replace(/^\*\./, "")), gravity: c.link_gravity }];
  for (const rule of ["rate", "repetition", "mass_tagging"]) if (c[rule]?.enabled) rules[rule] = { ...c[rule] };
  const lad = c.ladder;
  const steps = [{ at: Math.trunc(lad.warn_at), response: "warn" }, { at: Math.trunc(lad.kick_at), response: "kick" }, { at: Math.trunc(lad.ban_at), response: "ban" }];
  const v = c.vision;
  const out = {
    bot: { nsec_env: NSEC_ENV, communities: communities.length ? communities : ["*"], poll_secs: Math.max(90, Math.trunc(c.poll_secs)), profile: { name: c.name } },
    arm: Object.fromEntries(["warn", "delete", "kick", "ban", "raid"].map((k) => [k, !!c.arm?.[k]])),
    rules,
    ladder: { decay_half_life_hours: Math.trunc(lad.decay_half_life_hours), steps },
    raid: { ...c.raid },
    vision: {
      enabled: !!v.enabled, provider: v.provider, base_url: v.base_url, model: v.model, api_key_env: v.api_key_env,
      allow_remote: !!v.allow_remote, communities: communities.length && communities[0] !== "*" ? communities : [],
      video: { enabled: v.video !== false },
    },
  };
  if (modChannel) out.bot.mod_channel = modChannel;
  if (!v.enabled) out.vision = { enabled: false };
  return deepMerge(out, c.extra ?? {});
}

/** Write the file if it changed. Returns true when it did. */
export function write(path, data) {
  const text = "# Written by Vectiq from its `sentire:` settings. Edit those (or the dashboard), not this file.\n\n" + dumps(data);
  if (existsSync(path) && readFileSync(path, "utf8") === text) return false;
  mkdirSync(path.replace(/[\\/][^\\/]+$/, ""), { recursive: true });
  const tmp = path.replace(/\.toml$/, ".tmp");
  writeFileSync(tmp, text);
  renameSync(tmp, path);
  return true;
}

/** Settings Sentire would refuse at start, explained the Vectiq way. */
export function problems(cfg) {
  const c = deepMerge(DEFAULTS, cfg);
  const out = [];
  const lad = c.ladder;
  if (!(0 < Math.trunc(lad.warn_at) && Math.trunc(lad.warn_at) < Math.trunc(lad.kick_at) && Math.trunc(lad.kick_at) < Math.trunc(lad.ban_at))) {
    out.push("sentire.ladder: warn_at < kick_at < ban_at, all above 0");
  }
  if (!RAID_RESPONSES.includes(c.raid.response)) out.push(`sentire.raid.response must be one of ${RAID_RESPONSES.join(", ")}`);
  for (const k of ["word_gravity", "link_gravity"]) if (!GRAVITIES.includes(c[k])) out.push(`sentire.${k} must be one of ${GRAVITIES.join(", ")}`);
  if (!["openai", "tee"].includes(c.vision.provider)) out.push("sentire.vision.provider must be openai or tee");
  return out;
}
