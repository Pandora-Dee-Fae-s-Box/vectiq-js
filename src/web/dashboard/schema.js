// dashboard/schema.py: the settings the dashboard can edit, grouped as they appear on the Settings page. Each field
// is a dotted path into config.yaml; saved values are stored as overrides in the database and layered on top of
// config.yaml, so the file (and its comments) is never rewritten.

// type: bool | int | number | text | channel | longtext | enum | list | emoji_map
// (channel is text, matched loosely; the dashboard offers the community's channels to pick from)

export function field(path, label, type, help = "", { options = [], restart = false, min = null, max = null } = {}) {
  return { path, label, type, help, options: [...options], restart, min, max };
}

export const MODULE_LABEL = {};
export const MODULE_HELP = {};
export const ACTIONS = ["delete", "warn", "timeout", "log"];

export const GROUPS = [
  { id: "general", title: "General", fields: [
    field("prefix", "Command prefix", "text", "What commands start with, e.g. !help"),
    field("communities", "Communities served", "list", "Community names or ids, one per line. Empty = every community the bot is in."),
    field("owners", "Bot owners", "list", "npubs, one per line. Owners can use owner commands, change these settings and manage webhooks."),
  ] },
  { id: "profile", title: "Bot profile", fields: [
    field("profile.name", "Name", "text", "The bot's name in Vector. Empty leaves it as it is."),
    field("profile.about", "About", "longtext", "The text on its profile. Empty leaves it as it is."),
    field("profile.avatar", "Picture", "text", "A picture file on the bot's computer (a path, relative to config.yaml) or a web address. Set again whenever the file changes."),
  ] },
  { id: "modules", title: "Modules", fields: [] }, // filled by refresh(): every module, plugins too
  { id: "mcp", title: "MCP server", fields: [
    field("mcp.read_only", "Read-only", "bool", "Assistants can look but not change anything"),
    field("mcp.host", "Listen on", "text", "127.0.0.1 keeps it on this computer"),
    field("mcp.port", "Port", "int", "", { min: 1, max: 65535 }),
  ] },
  { id: "plugins", title: "Plugins", fields: [
    field("plugins.dirs", "Plugin folders", "list", "Folders with plugin modules, relative to config.yaml", { restart: true }),
    field("plugins.allow_install", "Owners may install plugins from chat", "bool", "`!module install <package>` runs pip on the bot's computer. Only turn on if you trust every owner."),
  ] },
  { id: "marketplace", title: "Marketplace", fields: [
    field("marketplace.repo", "Marketplace", "text", "The GitHub repository modules are browsed from (owner/name)"),
    field("marketplace.branch", "Branch", "text"),
    field("marketplace.allow_code", "Allow modules with code", "bool", "Some JSON modules carry Python that runs on this computer with the bot's access. Leave off unless you've read the module or trust its author. Modules without code are always allowed."),
  ] },
  { id: "moderation", title: "Moderation", fields: [
    field("moderation.log_channel", "Mod log channel", "channel", "Channel name or id (blank = none)"),
    field("verification.softban_escalate", "Softban returns before a real ban", "int", "0 = never", { min: 0, max: 50 }),
    field("moderation.warn_threshold", "Warnings before action", "int", "", { min: 1, max: 50 }),
    field("moderation.warn_action", "Action at threshold", "enum", "", { options: ["timeout", "kick", "ban", "none"] }),
    field("moderation.warn_action_minutes", "Timeout length (minutes)", "int", "", { min: 1, max: 40320 }),
    field("moderation.mute_max_days", "Longest timeout (days)", "int", "", { min: 1, max: 28 }),
  ] },
  { id: "backup", title: "Restore points", fields: [
    field("backup.every_hours", "Make one every (hours)", "int", "0 = only before risky changes and by hand", { min: 0, max: 720 }),
    field("backup.keep_automatic", "Scheduled and automatic points to keep", "int", "", { min: 1, max: 500 }),
    field("backup.keep_manual", "Points you make to keep", "int", "", { min: 1, max: 500 }),
    field("backup.dir", "Folder", "text", "Blank = data/restore-points. Another disk is safer.", { restart: true }),
    field("backup.include_pictures", "Include event pictures", "bool"),
  ] },
  { id: "events", title: "Events", fields: [
    field("events.timezone", "Default time zone", "text", 'e.g. America/New_York. Each community can override it with !event timezone or on the Events page.'),
    field("events.channel", "Event channel", "channel", 'Where event posts go. A name or id; "announcements" finds "📣┊Announcements". Blank = where the command was used.'),
    field("events.banner_image", "Banner picture on each event", "bool", "A picture attached to the command wins"),
    field("events.default_minutes", "Default length (minutes)", "int", "", { min: 1, max: 20160 }),
    field("events.reminders", "Reminders (minutes before)", "list", "One number per line, e.g. 60 and 15"),
    field("events.dm_reminders", "DM reminders to people going", "bool"),
    field("events.who_can_create", "Who can create events", "enum", "", { options: ["staff", "everyone"] }),
    field("events.attendee_roles", "Give attendees a role", "bool", "A temporary role per event, for pings"),
    field("events.calendar_image", "Calendar as an image", "bool"),
    field("events.week_starts", "Week starts on", "enum", "", { options: ["monday", "sunday"] }),
  ] },
  { id: "updates", title: "Updates", fields: [
    field("updates.check", "Check for updates", "bool", "One small request to GitHub every few hours"),
    field("updates.every_hours", "Check every (hours)", "int", "", { min: 1, max: 168 }),
    field("updates.notify", "DM the owners when one is ready", "bool"),
    field("updates.auto_install", "Install updates automatically", "bool", "Makes a restore point, installs and restarts by itself. Only works on a git install."),
    field("updates.restart", "Restart after updating", "bool"),
  ] },
  { id: "securitycam", title: "Security cam", fields: [
    field("securitycam.channel", "Camera channel", "channel", "Channel name or id that receives every echoed message. Blank = use the one set with !securitycam set. Keep it private."),
    field("securitycam.include_bots", "Include other bots", "bool"),
    field("securitycam.dashboard_feed", "Live feed on the dashboard", "bool", "Shows messages as they arrive on the Security cam page. Kept in memory only."),
    field("securitycam.feed_size", "Messages the live feed keeps", "int", "", { min: 20, max: 2000 }),
    field("securitycam.ignore_channels", "Channels to skip", "list", "Names or ids, one per line"),
  ] },
  { id: "sentire", title: "Sentire", fields: [
    field("sentire.arm.warn", "Armed: warn", "bool", "Unarmed actions are rehearsed and reported, never done"),
    field("sentire.arm.delete", "Armed: delete messages", "bool"),
    field("sentire.arm.kick", "Armed: kick", "bool"),
    field("sentire.arm.ban", "Armed: ban", "bool"),
    field("sentire.arm.raid", "Armed: contain raids", "bool"),
    field("sentire.raid.response", "Raid response", "enum", "", { options: ["report", "kick", "ban"] }),
    field("sentire.banned_words", "Banned words", "list", "Whole words; *word* also matches inside words"),
    field("sentire.word_gravity", "How serious a banned word is", "enum", "", { options: ["note", "minor", "serious", "grave"] }),
    field("sentire.blocked_links", "Blocked sites", "list", "Domains, one per line"),
    field("sentire.rate.enabled", "Too many messages too fast", "bool"),
    field("sentire.rate.messages", "…more than this many messages", "int", "", { min: 2, max: 1000 }),
    field("sentire.rate.per_secs", "…in this many seconds", "int", "", { min: 1, max: 3600 }),
    field("sentire.repetition.enabled", "The same line again and again", "bool"),
    field("sentire.mass_tagging.enabled", "Tagging a crowd", "bool"),
    field("sentire.ladder.warn_at", "Warn at strike total", "int", "", { min: 1, max: 1000000 }),
    field("sentire.ladder.kick_at", "Kick at strike total", "int", "", { min: 2, max: 1000000 }),
    field("sentire.ladder.ban_at", "Ban at strike total", "int", "", { min: 3, max: 1000000 }),
    field("sentire.ladder.decay_half_life_hours", "Strikes halve every (hours)", "int", "", { min: 1, max: 8760 }),
    field("sentire.vision.enabled", "Check pictures and video", "bool", "Sends attachments to the model below"),
    field("sentire.vision.base_url", "Vision model address", "text", "Any OpenAI-compatible /v1 address"),
    field("sentire.vision.model", "Vision model", "text"),
    field("sentire.vision.api_key_env", "Vision API key variable", "text", "Name of the .env variable"),
    field("sentire.vision.allow_remote", "Allow a model on another computer", "bool", "Attachments leave this computer to reach it"),
    field("sentire.communities", "Communities to watch", "list", "Blank = every community Vectiq serves"),
    field("sentire.mod_channel", "Sentence announcements channel", "channel", "Blank = the mod log"),
    field("sentire.name", "Its name", "text"),
    field("sentire.binary", "Sentire program", "text", "Blank = the one `vectiq --install-sentire` built"),
    field("sentire.config_file", "Use my own sentinel.toml", "text", "Leave blank to let Vectiq write it"),
  ] },
  { id: "sentire_official", title: "Sentire (official)", fields: [
    field("sentire_official.delete", "May delete messages", "bool", "Manage Messages on its role"),
    field("sentire_official.kick", "May kick", "bool", "Kick on its role: its ladder and raid containment"),
    field("sentire_official.ban", "May ban", "bool", "Ban on its role"),
    field("sentire_official.role", "Its role's name", "text"),
  ] },
  { id: "linksafety", title: "Link safety", fields: [
    field("linksafety.lists", "Blocklists", "list", "Links to domain lists, one per line. The default oisd big list covers scams, malware, phishing, ads and tracking."),
    field("linksafety.nsfw", "Also block adult sites", "bool", "Adds the oisd NSFW list"),
    field("linksafety.allow", "Always allow", "list", "Domains, one per line"),
    field("linksafety.block", "Always block", "list", "Domains, one per line"),
    field("linksafety.action", "What to do", "enum", "", { options: ACTIONS }),
    field("linksafety.refresh_hours", "Download lists every (hours)", "int", "", { min: 1, max: 720 }),
    field("linksafety.safe_browsing_key_env", "Google Safe Browsing key variable", "text", "Optional: name of the .env variable with an API key"),
    field("linksafety.exempt_roles", "Roles that are skipped", "list"),
    field("linksafety.exempt_channels", "Channels that are skipped", "list"),
  ] },
  { id: "imageguard", title: "Image guard", fields: [
    field("imageguard.detector", "Nudity detector", "enum", "off = only the blocklist of known pictures", { options: ["off", "nudenet", "nsfw-detector", "sightengine", "http"] }),
    field("imageguard.threshold", "Remove at score", "number", "0 to 1. Lower is stricter.", { min: 0, max: 1 }),
    field("imageguard.action", "What to do", "enum", "", { options: ACTIONS }),
    field("imageguard.blocklist", "Blocklist of known pictures", "bool"),
    field("imageguard.match_distance", "How close counts as the same picture", "int", "0 = identical only; 6 catches resized and re-saved copies", { min: 0, max: 20 }),
    field("imageguard.remember", "Remember pictures the detector removed", "bool"),
    field("imageguard.allow_channels", "Channels where anything goes", "list", "e.g. an adults-only channel"),
    field("imageguard.nsfw_detector.model_path", "nsfw-detector model file", "text", "Path to the downloaded .h5 model"),
    field("imageguard.http.url", "Web API address", "text", "For the http detector"),
    field("imageguard.http.score_field", "Score field in the answer", "text", "e.g. score or result.nsfw"),
    field("imageguard.exempt_roles", "Roles that are skipped", "list"),
  ] },
  { id: "media", title: "Media", fields: [
    field("media.dj_role", "DJ role", "text", "Who controls the player. Blank = everyone."),
    field("media.default_volume", "Starting volume (%)", "int", "", { min: 0, max: 200 }),
    field("media.max_volume", "Highest volume (%)", "int", "", { min: 1, max: 200 }),
    field("media.vote_skip_ratio", "Share of listeners to vote-skip", "number", "", { min: 0.05, max: 1 }),
    field("media.max_queue", "Longest queue", "int", "", { min: 1, max: 5000 }),
    field("media.max_track_minutes", "Longest track (minutes)", "int", "0 = no limit", { min: 0, max: 1440 }),
    field("media.search", "Search on", "enum", "", { options: ["ytsearch", "ytmsearch", "scsearch"] }),
    field("media.allow_playlists", "Allow playlists", "bool"),
    field("media.max_playlist", "Most songs from a playlist", "int", "", { min: 1, max: 1000 }),
    field("media.leave_when_alone_seconds", "Leave when alone after (seconds)", "int", "", { min: 5, max: 86400 }),
    field("media.leave_when_idle_seconds", "Leave when idle after (seconds)", "int", "", { min: 5, max: 86400 }),
    field("media.stay_247", "24/7 by default", "bool"),
    field("media.announce", 'Post "Now playing"', "bool"),
    field("media.cards", "Picture cards", "bool", "Now playing and the queue as images with cover art"),
    field("media.controls", "Reaction buttons", "bool", "⏯ ⏭ ⏹ 🔁 🔀 📜 under Now playing, and 🌈 🎨 for the visualizer"),
    field("media.visualizer", "Visualizer", "bool", "A MilkDrop-style light show as video while music plays"),
    field("media.visualizer_preset", "Visualizer look", "text", "e.g. Neon Bloom; !visualizer list shows them"),
    field("media.video", "Bot TV", "bool", "A link to a video plays its picture too; !watch always does"),
    field("media.max_video_height", "Sharpest video (pixels high)", "int", "Lower uses less bandwidth", { min: 144, max: 1080 }),
  ] },
  { id: "notifications", title: "Stream & video alerts", fields: [
    field("notifications.channel", "Default channel", "channel", "Where alerts go unless a feed says otherwise"),
    field("notifications.check_minutes", "Check every (minutes)", "int", "", { min: 2, max: 1440 }),
    field("notifications.max_per_check", "Most posts per feed per check", "int", "", { min: 1, max: 20 }),
  ] },
  { id: "leveling", title: "Leveling", fields: [
    field("leveling.cards", "Image rank cards", "bool"),
    field("leveling.xp_min", "XP per message (min)", "int", "", { min: 0, max: 1000 }),
    field("leveling.xp_max", "XP per message (max)", "int", "", { min: 0, max: 1000 }),
    field("leveling.cooldown_seconds", "XP cooldown (seconds)", "int", "", { min: 0, max: 3600 }),
    field("leveling.announce", "Announce level-ups", "bool"),
    field("leveling.announce_channel", "Level-up channel", "channel", "Blank = where the member was chatting"),
    field("leveling.no_xp_channels", "No-XP channels", "list", "Channel names or ids, one per line"),
  ] },
  { id: "economy", title: "Economy", fields: [
    field("economy.currency_name", "Currency name", "text"),
    field("economy.currency_symbol", "Currency symbol", "text"),
    field("economy.start_balance", "Starting balance", "int", "", { min: 0 }),
    field("economy.daily_amount", "Daily reward", "int", "", { min: 0 }),
    field("economy.daily_streak_bonus", "Streak bonus per day", "int", "", { min: 0 }),
    field("economy.daily_streak_cap", "Streak cap (days)", "int", "", { min: 0 }),
    field("economy.work_min", "Work pays (min)", "int", "", { min: 0 }),
    field("economy.work_max", "Work pays (max)", "int", "", { min: 0 }),
    field("economy.work_cooldown_minutes", "Work cooldown (minutes)", "int", "", { min: 0 }),
    field("economy.message_reward", "Coins per message", "int", "", { min: 0 }),
  ] },
  { id: "tickets", title: "Tickets", fields: [
    field("tickets.category", "Ticket category", "text", "Category name for new ticket channels (blank = none)"),
    field("tickets.log_channel", "Ticket log channel", "channel", "Opened and closed tickets are noted here (blank = none)"),
    field("tickets.support_role", "Support role", "text", "Role that can see every ticket"),
    field("tickets.max_open_per_user", "Open tickets per member", "int", "", { min: 1, max: 20 }),
    field("tickets.close_emoji", "Close emoji", "text", "React with this in a ticket to close it (blank = off)"),
    field("tickets.transcripts", "Keep transcripts", "bool"),
  ] },
  { id: "verification", title: "Verification", fields: [
    field("verification.mode", "Mode", "enum", "question = answer a sum, button = react ✅, captcha = a CAPTCHA web page", { options: ["question", "button", "captcha"], restart: true }),
    field("verification.role", "Verified role", "text"),
    field("verification.max_attempts", "Attempts", "int", "", { min: 1, max: 20 }),
    field("verification.channel", "Verification channel", "channel", "Blank = the system channel"),
    field("verification.log_channel", "Verification log channel", "channel", "Verifications, refusals and softbans (blank = the mod log)"),
    field("verification.gate", "Hide unverified messages", "enum", "channel = only the verification channel", { options: ["off", "channel", "all"] }),
    field("verification.spam_kick", "Softban after gated messages", "int", "Within 15 minutes, 0 = never", { min: 0, max: 50 }),
    field("verification.public_url", "Verification page address", "text", "https address members open; blank = the dashboard address", { restart: true }),
    field("verification.link_minutes", "Link lasts (minutes)", "int", "", { min: 1, max: 1440 }),
    field("verification.captcha.provider", "CAPTCHA provider name", "text", "Shown on the page"),
    field("verification.captcha.site_key", "CAPTCHA site key", "text", "The public key from your provider"),
    field("verification.captcha.secret_key_env", "Secret key variable", "text", "Environment variable holding the secret. The secret itself never goes in the dashboard."),
    field("verification.captcha.verify_url", "CAPTCHA check URL", "text"),
    field("verification.captcha.script_url", "CAPTCHA script URL", "text"),
    field("verification.device_check", "One verification per device", "bool"),
    field("verification.device_check_days", "Remember devices (days)", "int", "", { min: 1, max: 365 }),
    field("verification.on_duplicate", "Second account on a device", "enum", "", { options: ["refuse", "kick", "softban"] }),
    field("verification.min_age", "Minimum age", "int", "0 = don't ask", { min: 0, max: 120 }),
    field("verification.adult_role", "Adults-only role", "text", "Claimed with !adult. Blank = none"),
    field("verification.invite_to", "Invite gate target", "text", "Community verified members are invited to"),
  ] },
  { id: "welcome", title: "Welcome", fields: [
    field("welcome.enabled", "Welcome messages", "bool"),
    field("welcome.channel", "Welcome channel", "channel", "Blank = the community's system channel"),
    field("welcome.message", "Join message", "longtext", "{mention} {name} {community} {count}"),
    field("welcome.leave_message", "Leave message", "longtext", "Blank = none"),
    field("welcome.leave_channel", "Leave channel", "channel", "Blank = the welcome channel"),
    field("welcome.dm_message", "DM to new members", "longtext", "Blank = none"),
  ] },
  { id: "onboarding", title: "Onboarding", fields: [
    field("onboarding.steps", "Steps", "list", "Any of verify, rules, pick_roles, tutorial, in order"),
    field("onboarding.rules", "Rules to accept", "list", "One rule per line. Used by the rules step"),
    field("onboarding.rules_emoji", "Agree reaction", "text", "New members react with this to accept"),
    field("onboarding.tutorial", "Tutorial pages", "list", "One page per line. Used by the tutorial step"),
    field("onboarding.channel", "Role menu channel", "channel", "Blank = the system channel"),
    field("onboarding.required", "Required", "bool", "Members must finish before they can chat"),
    field("onboarding.log_channel", "Onboarding log channel", "channel", "Notes who finished (blank = none)"),
    field("onboarding.title", "Role menu title", "text"),
    field("onboarding.prompt", "Prompt", "longtext"),
    field("onboarding.done_message", "Done message", "longtext", "{mention} {community}"),
    field("onboarding.role_menu", "Roles to offer", "emoji_map", "One emoji and one role per row"),
  ] },
  { id: "giveaways", title: "Giveaways", fields: [
    field("giveaways.max_winners", "Most winners", "int", "", { min: 1, max: 100 }),
    field("giveaways.min_minutes", "Shortest giveaway (minutes)", "int", "", { min: 1 }),
  ] },
  { id: "games", title: "Games", fields: [
    field("games.winner_coins", "Coins for a win", "int", "", { min: 0 }),
    field("games.draw_coins", "Coins for a draw", "int", "", { min: 0 }),
    field("games.trivia_coins_per_point", "Trivia coins per point", "int", "", { min: 0 }),
    field("games.slots_max_bet", "Slots: biggest bet", "int", "", { min: 1 }),
    field("games.idle_timeout_seconds", "Close idle games after (seconds)", "int", "", { min: 30 }),
    field("games.join_when", "Referee joins when", "enum", "", { options: ["opened", "shared"], restart: true }),
  ] },
  { id: "dashboard", title: "Dashboard", fields: [
    field("dashboard.base_url", "Public address", "text", "The address people open, used in sign-in links", { restart: true }),
    field("dashboard.host", "Listen on", "text", "127.0.0.1 = this computer only", { restart: true }),
    field("dashboard.port", "Port", "int", "", { min: 1, max: 65535, restart: true }),
    field("dashboard.vector_code_login", "Sign in with a Vector code", "bool", "Lets admins without a password (or who forgot it) get a one-time code by Vector DM"),
    field("dashboard.session_days", "Stay signed in (days)", "int", "", { min: 1, max: 90 }),
    field("dashboard.code_minutes", "Sign-in codes last (minutes)", "int", "", { min: 2, max: 60 }),
  ] },
];

export const FIELDS = Object.fromEntries(GROUPS.flatMap((g) => g.fields).map((f) => [f.path, f]));

// The setup wizard (dashboard and `vectiq --setup`) walks through these steps in order, one question per screen,
// with the bot doing the talking. "say" opens the step; "when" shows a step only if a setting has one of the
// given values (as answered earlier in the wizard).
export const WIZARD = [
  { id: "basics", title: "The basics", say: "First, the basics: how people talk to me, and who's in charge.",
    paths: ["prefix", "owners", "communities"] },
  { id: "features", title: "Features", say: "Pick what I should do. Tick as many as you like; you can change your mind later.", paths: [] }, // filled by refresh()
  { id: "channels", title: "Channels", say: 'Now, where should I post things? Pick a channel or leave it on the default. Names match loosely, so "mod-log" finds "🛡┊mod-log".',
    paths: ["moderation.log_channel", "verification.channel", "verification.log_channel", "welcome.channel",
      "welcome.leave_channel", "onboarding.channel", "onboarding.log_channel", "events.channel",
      "leveling.announce_channel", "tickets.log_channel", "securitycam.channel", "notifications.channel"] },
  { id: "verification", title: "Verification", say: "Let's keep the bots out. I'll check new members are human before they can join in.",
    when: { "modules.verification": [true] },
    paths: ["verification.mode", "verification.role", "verification.gate", "verification.spam_kick",
      "verification.min_age", "verification.adult_role", "verification.invite_to"] },
  { id: "captcha", title: "CAPTCHA", say: "For CAPTCHA checks I need a key from Cloudflare Turnstile, hCaptcha or reCAPTCHA. They're free. Keep the secret key out of here: it goes in your .env file.",
    when: { "modules.verification": [true], "verification.mode": ["captcha"] },
    paths: ["verification.captcha.provider", "verification.captcha.site_key", "verification.captcha.secret_key_env",
      "verification.captcha.verify_url", "verification.captcha.script_url", "verification.public_url",
      "verification.device_check", "verification.on_duplicate"] },
  { id: "moderation", title: "Moderation", say: "When someone breaks the rules, how firm should I be?",
    when: { "modules.moderation": [true] },
    paths: ["moderation.warn_threshold", "moderation.warn_action", "verification.softban_escalate"] },
  { id: "sentire", title: "Sentire", say: "Sentire will moderate beside me. It starts by only watching and reporting; arm what it may do.",
    when: { "modules.sentire": [true] },
    paths: ["sentire.arm.delete", "sentire.arm.warn", "sentire.arm.kick", "sentire.arm.ban", "sentire.arm.raid",
      "sentire.raid.response", "sentire.banned_words", "sentire.vision.enabled", "sentire.vision.base_url",
      "sentire.vision.model"] },
  { id: "sentire_official", title: "Sentire (official)", say: "The official Sentire-001 will moderate here. What may it do? (Its rules are set with its own /words and /ladder commands.)",
    when: { "modules.sentire_official": [true] },
    paths: ["sentire_official.delete", "sentire_official.kick", "sentire_official.ban"] },
  { id: "linksafety", title: "Link safety", say: "I'll check links against big public blocklists and remove the dangerous ones.",
    when: { "modules.linksafety": [true] },
    paths: ["linksafety.nsfw", "linksafety.action", "linksafety.allow"] },
  { id: "imageguard", title: "Image guard", say: "Now pictures. I can remove pictures you've blocked, and with a detector I can spot nudity too.",
    when: { "modules.imageguard": [true] },
    paths: ["imageguard.detector", "imageguard.threshold", "imageguard.nsfw_detector.model_path",
      "imageguard.http.url", "imageguard.action", "imageguard.allow_channels"] },
  { id: "media", title: "Media", say: "Music and video! Who gets to control the player?",
    when: { "modules.media": [true] },
    paths: ["media.dj_role", "media.default_volume", "media.search", "media.stay_247", "media.visualizer"] },
  { id: "welcome", title: "New members", say: "Last one: what should new members see when they arrive?",
    when: { "modules.welcome": [true] },
    paths: ["welcome.message", "welcome.leave_message", "onboarding.steps", "onboarding.required"] },
];

// What the bot asks on each screen. Anything not listed falls back to the setting's label.
export const WIZARD_ASK = {
  "prefix": "What should my commands start with? Most communities use !",
  "owners": "Who owns me? Add your npub, and anyone else who should control the bot everywhere.",
  "communities": "Which communities should I look after? Leave it empty and I'll serve every one I'm in.",
  "moderation.log_channel": "Where should I write down warnings, kicks and bans?",
  "verification.channel": "Where should I greet new members and ask them to verify?",
  "verification.log_channel": "Where should I note who verified, and who I turned away?",
  "welcome.channel": "Where should I say hello to new members?",
  "welcome.leave_channel": "And where should I mention when someone leaves?",
  "onboarding.channel": "Where should the pick-your-roles menu live?",
  "onboarding.log_channel": "Where should I note who finished onboarding?",
  "events.channel": "Where should I post events?",
  "leveling.announce_channel": "Where should I announce level-ups?",
  "tickets.log_channel": "Where should I note opened and closed tickets?",
  "securitycam.channel": "Which channel gets a copy of every message? Keep it staff-only.",
  "verification.mode": "How should new members prove they're human?",
  "verification.role": "What should the role for verified members be called? I'll create it if needed.",
  "verification.gate": "Should I hide messages from people who haven't verified yet?",
  "verification.spam_kick": "If someone keeps posting without verifying, after how many messages should I show them the door? (0 means never)",
  "verification.min_age": "Is there a minimum age? (0 means I won't ask)",
  "verification.adult_role": "Want an adults-only role that members aged 18+ can claim? Name it, or leave it empty.",
  "verification.invite_to": "Using a lobby? Name the real community I should invite verified members to. Leave it empty if not.",
  "verification.captcha.provider": "Which CAPTCHA service are you using?",
  "verification.captcha.site_key": "What's your site key? It's the public one.",
  "verification.captcha.secret_key_env": "Which environment variable holds the secret key?",
  "verification.captcha.verify_url": "Where do I check answers? The default is Cloudflare Turnstile's.",
  "verification.captcha.script_url": "And where does the CAPTCHA script load from?",
  "verification.public_url": "What web address will members open? Use https. Empty means the dashboard's address.",
  "verification.device_check": "Should I stop one device from verifying lots of accounts?",
  "verification.on_duplicate": "If a second account tries from the same device, what should I do?",
  "moderation.warn_threshold": "How many warnings before I step in?",
  "moderation.warn_action": "And then what should I do?",
  "verification.softban_escalate": "If a softbanned member keeps coming back, after how many returns should it become a real ban? (0 means never)",
  "notifications.channel": "Where should YouTube, Twitch and RSS alerts go?",
  "sentire.arm.delete": "May Sentire delete messages that break the rules?",
  "sentire.arm.warn": "May it warn members?",
  "sentire.arm.kick": "May it kick members who keep at it?",
  "sentire.arm.ban": "May it ban members who reach the top of its ladder?",
  "sentire.arm.raid": "May it contain raids (a wave of new accounts) on its own?",
  "sentire.raid.response": "What should it do to raiders?",
  "sentire.banned_words": "Any words Sentire should treat as serious? Separate them with commas.",
  "sentire.vision.enabled": "Should Sentire check pictures and video with a vision model?",
  "sentire.vision.base_url": "Where is that model? (an OpenAI-compatible address)",
  "sentire.vision.model": "Which model?",
  "media.dj_role": "Which role can skip, loop and change the volume without a vote? Leave it empty to let everyone.",
  "media.default_volume": "How loud should I start, in percent?",
  "media.search": "Where should I search when someone types a song name?",
  "media.stay_247": "Should I stay in the voice channel even when nobody's listening?",
  "media.visualizer": "Should I show a colourful visualizer as video while music plays?",
  "linksafety.nsfw": "Should I also block adult sites?",
  "linksafety.action": "When someone posts a dangerous link, what should I do?",
  "linksafety.allow": "Any sites I should always allow, even if a list says otherwise?",
  "imageguard.detector": "Should I look for nudity in pictures? Pick a detector, or off.",
  "imageguard.threshold": "How sure should I be before removing a picture? 0.7 is a good start; lower is stricter.",
  "imageguard.nsfw_detector.model_path": "Where is the nsfw-detector model file you downloaded?",
  "imageguard.http.url": "What's the address of your image-checking API?",
  "imageguard.action": "When I remove a picture, what else should I do?",
  "imageguard.allow_channels": "Any channels where pictures shouldn't be checked (like an adults-only one)?",
  "welcome.message": "What should I say when someone joins? You can use {mention}, {name}, {community} and {count}.",
  "welcome.leave_message": "And when someone leaves? Leave it empty to say nothing.",
  "onboarding.steps": "What should new members go through, in order? verify, rules, pick_roles, tutorial.",
  "onboarding.required": "Do members have to pick a role before they're done?",
};

export const WIZARD_HELLO = "Hi! I'm Vectiq. I'll ask you a few questions and set myself up for your community. It takes about five minutes. You can go back any time, and nothing changes until you say so.";
export const WIZARD_READY = "That's everything. Here's what I'll change. Look it over, then I'll save it.";
export const WIZARD_DONE = "All set! Thanks for having me.";

// A question in the wizard is only asked when it applies (same rule shape as a step's "when").
export const WIZARD_WHEN = {
  "moderation.log_channel": { "modules.moderation": [true] },
  "verification.channel": { "modules.verification": [true] },
  "verification.log_channel": { "modules.verification": [true] },
  "welcome.channel": { "modules.welcome": [true] },
  "welcome.leave_channel": { "modules.welcome": [true] },
  "onboarding.channel": { "modules.onboarding": [true] },
  "onboarding.log_channel": { "modules.onboarding": [true] },
  "onboarding.steps": { "modules.onboarding": [true] },
  "onboarding.required": { "modules.onboarding": [true] },
  "events.channel": { "modules.events": [true] },
  "leveling.announce_channel": { "modules.leveling": [true] },
  "tickets.log_channel": { "modules.tickets": [true] },
  "securitycam.channel": { "modules.securitycam": [true] },
  "verification.spam_kick": { "verification.gate": ["channel", "all"] },
  "verification.on_duplicate": { "verification.device_check": [true] },
  "notifications.channel": { "modules.notifications": [true] },
  "sentire.raid.response": { "sentire.arm.raid": [true] },
  "sentire.vision.base_url": { "sentire.vision.enabled": [true] },
  "sentire.vision.model": { "sentire.vision.enabled": [true] },
  "imageguard.threshold": { "imageguard.detector": ["nudenet", "nsfw-detector", "sightengine", "http"] },
  "imageguard.nsfw_detector.model_path": { "imageguard.detector": ["nsfw-detector"] },
  "imageguard.http.url": { "imageguard.detector": ["http"] },
};

// Plain explanations for each choice, shown next to the options in both wizards.
export const OPTION_HELP = {
  "verification.mode": {
    "question": "Answer a quick sum in chat. Nothing else to set up.",
    "button": "React ✅ on a message. Easiest for people, easiest for bots too.",
    "captcha": "Open a personal link and pass a CAPTCHA. Stops bots best; needs a web address and a CAPTCHA key.",
  },
  "verification.gate": {
    "off": "Unverified members can talk, they just don't get the role.",
    "channel": "Messages in the verification channel are hidden until they verify.",
    "all": "Messages anywhere are hidden until they verify.",
  },
  "verification.on_duplicate": {
    "refuse": "Say no and let staff decide. Safest: families and shared Wi-Fi look like one device.",
    "kick": "Remove the second account. It can rejoin.",
    "softban": "Remove it and keep removing it if it comes back.",
  },
  "linksafety.action": {
    "delete": "Remove it and say why.", "warn": "Remove it and add a warning.",
    "timeout": "Remove it, warn and mute them for a while.", "log": "Leave it, just tell the mod log.",
  },
  "imageguard.action": {
    "delete": "Remove it and say why.", "warn": "Remove it and add a warning.",
    "timeout": "Remove it, warn and mute them for a while.", "log": "Leave it, just tell the mod log.",
  },
  "sentire.raid.response": { "report": "Only tell the mod channel.", "kick": "Remove them; they could come back.",
    "ban": "Remove them and close the door they came through." },
  "media.search": { "ytsearch": "YouTube.", "ytmsearch": "YouTube Music: better for songs.", "scsearch": "SoundCloud." },
  "imageguard.detector": {
    "off": "Only pictures you've blocked with !imageguard block. Nothing to install.",
    "nudenet": 'NudeNet, on this computer. Private and free; pip install "vectiq[nudenet]".',
    "nsfw-detector": "GantMan's model on this computer. Needs TensorFlow and a model download.",
    "sightengine": "Sightengine's web API. Accurate; needs an account and keys in .env.",
    "http": "Your own web API that answers with a score.",
  },
  "moderation.warn_action": {
    "timeout": "Mute them for a while.", "kick": "Remove them; they can rejoin.",
    "ban": "Remove them for good.", "none": "Just count the warnings.",
  },
};

/** Is this wizard step (a step with "when") or question (a path) relevant, given value(path)? */
export function applies(pathOrStep, value) {
  const when = typeof pathOrStep === "object" && pathOrStep !== null ? pathOrStep.when : WIZARD_WHEN[pathOrStep];
  return Object.entries(when ?? {}).every(([p, ok]) => ok.includes(value(p)));
}

const moduleField = (path, label, help, extra = {}) => ({ ...field(path, label, "bool", help), ...extra });

/**
 * Rebuild everything that lists modules, after plugins were found. Lists are changed in place.
 * `source` is the bot, a registry array, or `{ registry, loaded }`: registry entries need name, label, help,
 * group, builtin and version; entries may carry `fields` (or their loaded module def may) for plugin settings.
 */
export function refresh(source = []) {
  const entries = Array.isArray(source) ? source : (source?.registry ?? []);
  const loaded = Array.isArray(source) ? null : source?.loaded;
  const moduleGroup = GROUPS.find((g) => g.id === "modules");
  for (const k of Object.keys(MODULE_LABEL)) delete MODULE_LABEL[k];
  for (const k of Object.keys(MODULE_HELP)) delete MODULE_HELP[k];

  const features = [];
  for (const m of entries) {
    if (m.always) continue; // core parts aren't modules you switch, like Python's REGISTRY
    MODULE_LABEL[m.name] = m.label;
    const who = m.builtin ? "" : ` (plugin${m.version ? ", " + m.version : ""})`;
    MODULE_HELP[m.name] = (m.help ?? "") + who;
    features.push(`modules.${m.name}`);
  }
  moduleGroup.fields = entries.filter((m) => !m.always).map((m) => moduleField(`modules.${m.name}`, m.label, MODULE_HELP[m.name], { group: m.group, slot: m.provides || m.name }));

  // Plugin settings: their own group and wizard step, like refresh() in schema.py.
  for (let i = GROUPS.length - 1; i >= 0; i--) if (GROUPS[i].plugin) GROUPS.splice(i, 1);
  for (let i = WIZARD.length - 1; i >= 0; i--) if (WIZARD[i].plugin) WIZARD.splice(i, 1);
  const welcomeAt = () => WIZARD.findIndex((st) => st.id === "welcome");
  let at = welcomeAt();
  for (const m of entries) {
    if (m.always) continue;
    const def = loaded?.get?.(m.name)?.def;
    const fields = [m.fields, def?.fields, def?.settings].find((x) => Array.isArray(x) && x.some((f) => String(f?.path ?? "").startsWith(`${m.name}.`))) ?? [];
    const own = fields.filter((f) => typeof f === "object" && String(f.path ?? "").startsWith(`${m.name}.`));
    if (!own.length) continue;
    GROUPS.push({ id: `plugin-${m.name}`, title: m.label, fields: own, plugin: true });
    WIZARD.splice(at, 0, { id: `plugin-${m.name}`, title: m.label, plugin: true, say: def?.wizard ?? `Now ${m.label}.`, when: { [`modules.${m.name}`]: [true] }, paths: own.map((f) => f.path) });
    at += 1;
  }

  for (const k of Object.keys(FIELDS)) delete FIELDS[k];
  for (const g of GROUPS) for (const f of g.fields) FIELDS[f.path] = f;
  WIZARD.find((st) => st.id === "features").paths = features;
  return { groups: GROUPS, fields: FIELDS };
}

export class FieldError extends Error {}

const failNumber = (value) => value === null || value === undefined || value === "" || (typeof value === "string" && !value.trim());

/** Turn what the browser sent into the type config.yaml uses. Throws FieldError. */
export function coerce(path, value) {
  const f = FIELDS[path];
  if (!f) throw new FieldError(`${path}: not an editable setting`);
  const { type: kind, label } = f;
  if (kind === "bool") {
    if (typeof value !== "boolean") throw new FieldError(`${label}: must be on or off`);
    return value;
  }
  if (kind === "number") {
    const x = failNumber(value) ? NaN : Number(value);
    if (!Number.isFinite(x)) throw new FieldError(`${label}: must be a number`);
    if (f.min !== null && x < f.min) throw new FieldError(`${label}: at least ${f.min}`);
    if (f.max !== null && x > f.max) throw new FieldError(`${label}: at most ${f.max}`);
    return x;
  }
  if (kind === "int") {
    const x = failNumber(value) ? NaN : Number(value);
    if (!Number.isFinite(x)) throw new FieldError(`${label}: must be a whole number`);
    const n = Math.trunc(x);
    if (f.min !== null && n < f.min) throw new FieldError(`${label}: at least ${f.min}`);
    if (f.max !== null && n > f.max) throw new FieldError(`${label}: at most ${f.max}`);
    return n;
  }
  if (kind === "text" || kind === "longtext" || kind === "channel") {
    if (typeof value !== "string") throw new FieldError(`${label}: must be text`);
    return kind === "longtext" ? value : value.trim();
  }
  if (kind === "enum") {
    if (!f.options.includes(value)) throw new FieldError(`${label}: pick one of ${f.options.join(", ")}`);
    return value;
  }
  if (kind === "list") {
    const items = typeof value === "string" ? value.split(/\r?\n/) : value;
    if (!Array.isArray(items)) throw new FieldError(`${label}: must be a list`);
    return items.map((x) => String(x).trim()).filter(Boolean);
  }
  if (kind === "emoji_map") {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new FieldError(`${label}: must be emoji → role pairs`);
    return Object.fromEntries(Object.entries(value).filter(([k, v]) => String(k).trim() && String(v).trim()).map(([k, v]) => [String(k).trim(), String(v).trim()]));
  }
  throw new FieldError(`${label}: unknown type ${kind}`);
}
