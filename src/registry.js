// Every built-in Vectiq module (plus the always-on core parts), with the same names, labels, groups and help as the Python bot (modules.py).
// `ported: false` modules exist in the Python and Rust bots but not in vectiq-js yet: they are listed so
// `modules` shows the whole bot, and switching one on says so. PORTING.md tracks them.
import { MARKET_MODULES } from "./modules/market/meta.js";

export const GROUPS = ["Safety", "Members", "Community", "Fun", "Education", "Utility", "Integrations"];

export const BUILTINS = [
  { "name": "core", "label": "Core", "group": "Community", "help": "Bot-level commands: about, ping, modules", "default": true, "provides": "", "ported": true, "always": true },
  // Always on, like CORE_COGS in the Python bot.
  { "name": "limits", "label": "Limits", "group": "Community", "help": "Who may use which commands", "default": true, "provides": "", "ported": true, "always": true },
  { "name": "restorepoints", "label": "Restore points", "group": "Community", "help": "Scheduled restore points and rollback", "default": true, "provides": "", "ported": true, "always": true },
  { "name": "updates", "label": "Updates", "group": "Community", "help": "Update check and one-click updater", "default": true, "provides": "", "ported": true, "always": true },
  {"name": "moderation", "label": "Moderation", "group": "Safety", "help": "Warnings, timeouts, kicks, bans, softbans, purge, lock and slowmode", "default": true, "provides": "", "ported": true},
  {"name": "appeals", "label": "Ban appeals", "group": "Safety", "help": "Banned people appeal by DM; moderators vote on it in a staff channel and a majority lifts the ban", "default": true, "provides": "", "ported": true},
  {"name": "linksafety", "label": "Link safety", "group": "Safety", "help": "Checks links against big blocklists (oisd.nl) and removes scam, malware and adult sites", "default": false, "provides": "", "ported": true},
  {"name": "imageguard", "label": "Image guard", "group": "Safety", "help": "Polices pictures: a blocklist of known images, and optional nudity detection on this computer", "default": false, "provides": "", "ported": true},
  {"name": "sentire", "label": "Sentire", "group": "Safety", "help": "Automod by Sentire (VectorPrivacy), run by you: screens messages, strikes that decay, raid containment and media checks", "default": false, "provides": "automod", "ported": true},
  {"name": "sentire_official", "label": "Sentire (official)", "group": "Safety", "help": "Automod by the official Sentire-001 bot that VectorPrivacy runs: Vectiq invites it and manages its role; nothing to build", "default": false, "provides": "automod", "ported": true},
  {"name": "verification", "label": "Verification", "group": "Safety", "help": "New members prove they're human before they can join in", "default": true, "provides": "", "ported": true},
  {"name": "securitycam", "label": "Security cam", "group": "Safety", "help": "Copies every message into one staff channel", "default": false, "provides": "", "ported": true},
  {"name": "welcome", "label": "Welcome", "group": "Members", "help": "Welcome and goodbye messages, optional welcome DM", "default": true, "provides": "", "ported": true},
  {"name": "onboarding", "label": "Onboarding", "group": "Members", "help": "Welcome, verify, pick roles; tracked per member", "default": true, "provides": "", "ported": true},
  {"name": "roles", "label": "Role menus", "group": "Members", "help": "Reaction role menus members can pick from", "default": true, "provides": "", "ported": true},
  {"name": "tickets", "label": "Tickets", "group": "Members", "help": "Private support channels with transcripts", "default": true, "provides": "", "ported": true},
  {"name": "events", "label": "Event calendar", "group": "Community", "help": "Events with RSVPs, reminders and calendar pictures", "default": true, "provides": "", "ported": true},
  {"name": "notifications", "label": "Stream & video alerts", "group": "Community", "help": "Posts when a YouTube channel uploads, a Twitch channel goes live or any RSS feed has something new", "default": false, "provides": "", "ported": true},
  {"name": "utility", "label": "Utility", "group": "Community", "help": "Polls, reminders, user and community info", "default": true, "provides": "", "ported": true},
  {"name": "leveling", "label": "Leveling", "group": "Fun", "help": "XP for chatting, levels, rank cards, role rewards", "default": true, "provides": "", "ported": true},
  {"name": "economy", "label": "Economy", "group": "Fun", "help": "Coins, daily and work rewards, shop", "default": true, "provides": "", "ported": true},
  {"name": "giveaways", "label": "Giveaways", "group": "Fun", "help": "Timed giveaways with reaction entry", "default": true, "provides": "", "ported": true},
  {"name": "media", "label": "Media", "group": "Fun", "help": "Plays music and video in voice channels: search or links, a queue, loops, filters, vote-skips, a DJ role and an optional visualizer", "default": false, "provides": "", "ported": true},
  {"name": "games", "label": "Mini games", "group": "Fun", "help": "WebXDC mini games refereed by the bot", "default": true, "provides": "", "ported": true},
  {"name": "webhooks", "label": "Webhooks", "group": "Integrations", "help": "Let outside tools (GitHub, Grafana...) post into channels, declared in YAML", "default": true, "provides": "", "ported": true},
  {"name": "mcp", "label": "MCP server", "group": "Integrations", "help": "Lets Claude or any MCP client manage your communities: channels, roles, members, messages, modules and settings", "default": false, "provides": "", "ported": true},
  {"name": "dashboard", "label": "Web dashboard", "group": "Integrations", "help": "Manage everything from a browser", "default": false, "provides": "", "ported": true},
  // The marketplace's code modules, built in here as vectiq-rs builds them in: `module get <id>` switches one on.
  ...MARKET_MODULES.map((m) => ({ name: m.name, label: m.label, group: m.group, help: m.help, default: false, provides: m.provides, ported: true, builtin: true, market: true, path: `market/${m.name}/index.js`, fields: m.fields })),
];
