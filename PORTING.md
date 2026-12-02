# Porting status

vectiq-js is a one-to-one port of [Vectiq](https://github.com/lucky-edgelord/aio-vector-bot) (Python) and
[vectiq-rs](https://github.com/lucky-edgelord/vectiq-rs) (Rust). It shares their database schema
(`src/db/migrations.js` is generated from the Python list), their `config.yaml` and their reply wording.

## Done

- Core bot: config.yaml over the shared defaults, dashboard/command overrides, SQLite with the same migrations,
  modules switched live (with slot swaps), folder plugins as ES modules, `help`, error replies.
- Core commands: `about`, `ping`, `modules`, `module on|off|info|reload|scan`, `vectiq reload|stats`.
- The marketplace: `module market [word]`, `module get <id>`, `module remove <id>`. JSON modules (commands,
  autoresponders, timers, settings) run here, checked against the catalog's SHA-256 and stored in
  `data/json-modules/` like the Python bot stores them.

## Modules

| Module | Name | Status |
|---|---|---|
| `moderation` | Moderation | ✅ ported |
| `appeals` | Ban appeals | ⬜ not yet |
| `linksafety` | Link safety | ⬜ not yet |
| `imageguard` | Image guard | ⬜ not yet |
| `sentire` | Sentire | ⬜ not yet |
| `sentire_official` | Sentire (official) | ⬜ not yet |
| `verification` | Verification | ⬜ not yet |
| `securitycam` | Security cam | ⬜ not yet |
| `welcome` | Welcome | ✅ ported |
| `onboarding` | Onboarding | ⬜ not yet |
| `roles` | Role menus | ✅ ported |
| `tickets` | Tickets | ✅ ported |
| `events` | Event calendar | ⬜ not yet |
| `notifications` | Stream & video alerts | ⬜ not yet |
| `utility` | Utility | ✅ ported |
| `leveling` | Leveling | ✅ ported |
| `economy` | Economy | ✅ ported |
| `giveaways` | Giveaways | ✅ ported |
| `music` | Music | ⬜ not yet |
| `games` | Mini games | ⬜ not yet |
| `webhooks` | Webhooks | ⬜ not yet |
| `mcp` | MCP server | ⬜ not yet |
| `dashboard` | Web dashboard | ⬜ not yet |

## Not yet

- Marketplace modules with code: their Python and WebAssembly builds run on the other two bots, so this bot
  explains that instead of installing them. Plugin installs from npm.
- Dashboard, setup wizard, MCP server, restore points, updates.
- Rank and leaderboard image cards (text versions are sent).

Porting a module: read `src/vectiq/cogs/<name>.py` and its `stores/` in the Python bot, add the SQL to
`src/stores/index.js`, write `src/modules/<name>.js` with the same commands and replies, set `ported: true` in
`src/registry.js`, and add a test in `test/`.
