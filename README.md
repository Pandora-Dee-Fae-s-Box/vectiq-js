# Vectiq for JavaScript

**Vectiq**, the all-in-one community bot for [Vector](https://vectorapp.io), written in JavaScript (ES modules) on
[vector-sdk-js](https://github.com/lucky-edgelord/vector-sdk-js). It's a one-to-one port of the
[Python bot](https://github.com/lucky-edgelord/aio-vector-bot) and [vectiq-rs](https://github.com/lucky-edgelord/vectiq-rs):
same commands, same replies, same `config.yaml`, same database. It also serves as a worked example of a full Vector
bot in JavaScript.

Unofficial and community-maintained. Every module of the Python and Rust bots is here; see
[PORTING.md](PORTING.md) for the porting notes.

## Run it

Needs Node 22.5 or newer. No Rust: npm installs a prebuilt Vector SDK for your platform.

```sh
git clone https://github.com/lucky-edgelord/vectiq-js && cd vectiq-js
npm install
cp config.example.yaml config.yaml        # edit owners, prefix, modules…
echo "VECTOR_NSEC=nsec1…" > .env && chmod 600 .env   # the bot's own key, never your personal one
npm start
```

The log says `logged in as npub1…`. Invite that account to your community (or put invite links in
`VECTIQ_INVITE_URLS`) and give it a role with Manage Roles, Manage Channels, Manage Messages, Moderate Members,
Kick and Ban. `node src/index.js --check` validates config.yaml.

The data folder (`data/` by default) holds `vectiq.db` and the bot's Vector account. A database from the Python or
Rust Vectiq works here too.

Optional extras, only needed by the features that use them:

- `sharp` (installed as an optional dependency) draws Fable cards, Quantum pictures and Visual Novel scenes.
- `ffmpeg` and `ffprobe` play music (with `yt-dlp` for searching) and record Kitsune's talking videos.
- `yt-dlp` resolves music searches, playlists and streams.

## Commands

`!help` lists every command of the modules that are on; `!help <command>` shows its usage. Every module is switched
in `config.yaml` under `modules:` (or live with `!module on|off <name>`).

### Core

`about`, `ping`, `modules`, `module on|off|info|reload|scan <name>`, `vectiq reload|stats`, and the marketplace:
`module market [word]`, `module get <id>`, `module remove <id>`. The always-on parts are `limits` (who may use which
command), `restorepoints` and `updates`.

### Moderation (`moderation`)

`warn`, `warnings`, `delwarn`, `clearwarns`, `timeout`, `untimeout`, `kick`, `ban`, `softban`, `tempban`, `unban`,
`bans`, `unbanall`, `case`, `history`, `modlog`, `purge`, `lock`, `unlock`, `slowmode`. Configure it under
`moderation:`: `log_channel`, `warn_threshold`, `warn_action`, `warn_action_minutes`, `mute_max_days`.

### Safety

- **Ban appeals** (`appeals`, `appeals:`): banned people DM `!appeal`, answer `appeals.questions`, and staff vote
  with reactions, `!appealvote <id> yes|no` or `!appeals`. `votes_needed`, `cooldown_days`, `min_chars`, `max_chars`,
  `channel`.
- **Link safety** (`linksafety`, `linksafety:`): removes links on the oisd.nl lists. `lists`, `nsfw`, `refresh_hours`,
  `allow`, `block`, `action`, `timeout_minutes`, `exempt_roles`, `exempt_channels`, optional
  `safe_browsing_key_env`.
- **Image guard** (`imageguard`, `imageguard:`): picture blocklist plus optional nudity detection. `detector`
  (`off`, `http`, `sightengine`; the Python-only `nudenet`/`nsfw-detector` ML detectors aren't in JS), `threshold`,
  `action`, `blocklist`, `match_distance`, `remember`, `max_mb`, the `sightengine`/`http` sections, `exempt_roles`,
  `exempt_channels`. Pictures are compared with the same perceptual hash as the other bots.
- **Sentire** (`sentire`, `sentire:`): runs the Sentinel automod beside Vectiq. Point `sentire.binary` at a
  `sentinel` built on the bot's computer (the Python bot's `vectiq --install-sentire` builds one; vectiq-js doesn't
  download or build binaries), or leave it blank to use `data/sentire/bin/sentinel` and then `PATH`. `!sentire`
  shows status, `!sentire start|stop|restart|log|invite` controls it, and every setting (banned words, links, rate,
  repetition, mass tagging, ladder, raids, vision, `extra`) becomes `sentinel.toml`.
- **Sentire (official)** (`sentire_official`, `sentire_official:`): invites VectorPrivacy's Sentire-001 with
  `!sentire invite` and manages its role (`role`, `delete`, `kick`, `ban`). It and `sentire` share the `automod`
  slot, so switching one on switches the other off.
- **Verification** (`verification`, `verification:`): `!verify`, `!forceverify`, `!unverify`, `!adult`,
  `!verification` and `!verification reset`. Modes `question`, `button` and `captcha`; the message gate, device
  check, age gate, invite gate, softbans and spam limit all work. Captcha mode needs `public_url`, the
  `verification.captcha` keys (`site_key`, `secret_key_env`) and a web server: the dashboard serves the page, or
  verification starts a small one of its own.
- **Security cam** (`securitycam`, `securitycam:`): echoes every message into one staff channel. `channel`,
  `include_bots`, `ignore_channels`, `dashboard_feed`, `feed_size`.

### Members

- **Welcome** (`welcome`, `welcome:`): `message`, `leave_message`, `channel`, `leave_channel`, `dm_message`;
  `!testwelcome`.
- **Onboarding** (`onboarding`, `onboarding:`): `steps` (`verify`, `rules`, `pick_roles`, `tutorial`), the rules
  post (`rules_title`, `rules_emoji`, `rules`), the YAML role menu (`role_menu`, `title`, `prompt`), the DM tour
  (`tutorial_title`, `tutorial`), `required`, `done_message`, `log_channel`. `!agree`, `!tutorial`, `!onboarding`
  and reactions drive it; progress is kept per member.
- **Role menus** (`roles`): `!rolemenu` creates reaction role menus; `!roles` lists them.
- **Tickets** (`tickets`, `tickets:`): `!ticket`, `!close`, `!claim`, `!tickets`, with `category`, `log_channel`,
  `support_role`, `max_open_per_user`, `close_emoji`, `transcripts`.

### Community

- **Event calendar** (`events`, `events:`): `!event create|list|info|edit|rsvp|leave|who|cancel|delete|repost|ics|timezone`
  and `!calendar`. RSVPs by reaction or command, capacity and waitlists, DMs and channel reminders, repeating
  events, attendee roles and `.ics` export. Configure `timezone`, `channel`, `default_minutes`, `reminders`,
  `dm_reminders`, `who_can_create`, `attendee_roles`. Drawn banners and the picture calendar are text here.
- **Stream & video alerts** (`notifications`, `notifications:`): `!notify add|remove|list|check`. YouTube uploads,
  Twitch go-lives (set `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` in `.env`) and RSS/Atom feeds. `channel`,
  `check_minutes`, `max_per_check`, `messages.youtube|twitch|rss`, and `feeds` entries with `type`, `source`,
  `channel`, `community`, `role`, `message`.
- **Utility** (`utility`): `!userinfo`, `!communityinfo`, `!poll`, `!analytics`.

### Fun

- **Leveling** (`leveling`, `leveling:`): `!rank`, `!leaderboard`, `!givexp`, `!resetxp`, `!levelreward add|remove`,
  `!levelcurve`. `xp_min`, `xp_max`, `cooldown_seconds`, `announce`, `announce_channel`, `no_xp_channels`,
  `rewards`. Cards are sent as text in JS.
- **Economy** (`economy`, `economy:`): `!balance`, `!daily`, `!work`, `!pay`, `!deposit`, `!withdraw`, `!richest`,
  `!transactions`, `!addmoney`, `!shop add|remove`, `!buy`, `!inventory`. `currency_name`, `currency_symbol`,
  `daily_amount`, `daily_streak_bonus`, `daily_streak_cap`, `work_min`, `work_max`, `work_cooldown_minutes`,
  `start_balance`, `message_reward`.
- **Giveaways** (`giveaways`, `giveaways:`): `!giveaway start|end|reroll|list`. `max_winners`, `min_minutes`.
- **Mini games** (`games`, `games:`): `!game connect4|tictactoe|slots|trivia`, `!games`, `!gamestats`, `!gameboard`.
  `allow_unverified`, `join_when`, `winner_coins`, `draw_coins`, `trivia_coins_per_point`, `slots_max_bet`,
  `idle_timeout_seconds`.
- **Media** (`media`, `media:`): `!play`, `!playnext`, `!search`, `!join`, `!leave`, `!pause`, `!resume`, `!skip`,
  `!forceskip`, `!skipto`, `!back`, `!replay`, `!seek`, `!nowplaying`, `!queue`, `!remove`, `!move`, `!shuffle`,
  `!clearqueue`, `!removedupes`, `!leavecleanup`, `!loop`, `!volume`, `!filter`, `!247`, `!visualizer`, `!watch` (Bot TV: a link to a video plays its picture too, `video` and `max_video_height`). Configure `dj_role`,
  `default_volume`, `max_volume`, `max_queue`, `max_track_minutes`, `vote_skip_ratio`,
  `leave_when_alone_seconds`, `leave_when_idle_seconds`, `stay_247`, `announce`, `controls`, `search`,
  `allow_playlists`, `max_playlist`, `ffmpeg`, `cookies_file`, `visualizer` (off by default) and `visualizer_preset`.
  `!visualizer on|off|next|previous|list|<look>` and the 🌈 🎨 buttons show a MilkDrop-style visualizer as video
  (vector-sdk-js with the visualizer). Needs `yt-dlp` and `ffmpeg`.

### Integrations

- **Webhooks** (`webhooks`, `webhooks:`): `!webhook` commands create Discord-compatible webhooks for GitHub,
  Grafana and friends. `server.enabled`, `host`, `port`, `base_url`, `admin_key_env`, and `hooks` entries with
  `name`, `community`, `channel`, `notify`, `events`. Vectiq events (mod, joins, levels, tickets…) can be mirrored
  into channels.
- **MCP server** (`mcp`, `mcp:`): `!mcp` shows status and how to connect. `host`, `port`, `path`, `token_env`,
  `read_only`; the token comes from that environment variable or is made in `data/mcp-token`. 31 tools cover
  communities, channels, roles, members, messages, modules and settings over Streamable HTTP.
- **Web dashboard** (`dashboard`, `dashboard:`): `!dashboard` DMs a one-time sign-in link. `host`, `port`,
  `base_url`, `session_days`, `code_minutes`, `vector_code_login`. Sign in with a Vector DM code, a link or a
  username and password; manage channels, roles, members, cases, tickets, economy, leveling, events, modules,
  settings, restore points, updates, webhooks, the marketplace and module pages. It also serves the CAPTCHA
  verification page.

## Marketplace code modules

The marketplace's own code modules are built in, like vectiq-rs: `module get <id>` switches one on instead of
downloading it, and `module remove` refuses them (switch them off instead). Each has a section in `config.yaml`
under its id.

- **Vectoria** (`vectoria`): `!vec`, `!vectoria`, `!vecmemory`, `!vecforget`, `!vecface`, `!vecprofile`, `!vecvoice`.
  An Ollama/OpenAI-compatible persona with per-person memory. `ollama_host`, `model`, `api_key_env`, `allow_dms`,
  `channels`, and the persona/KB settings. `!vectoria` renders a short lip-synced, subtitled VHS clip with her
  sprite and SAM's voice (`!vecvoice` builds SAM; needs `ffmpeg`/`ffprobe`), falling back to text with a note
  when a piece is missing.
- **Kitsune** (`kitsune`): `!kit`, `!kitsune`, `!kitmemory`, `!kitforget`, `!kitface`, `!kitprofile`. Chat, memory,
  moods and reactions; `!kitsune` makes a lip-synced video when `ffmpeg`, NovelAI (`novelai_token_env`) and the
  sprites are available, otherwise text.
- **Fable** (`fable`): `!roll`, `!claim`, `!harem`, `!im`, `!wish`, `!party`, `!givechar`, `!trade`, `!steal`,
  `!merge`, `!divorce`, `!fdaily`, `!tu`, `!fshop`, `!fbuy`, `!fable`. A Mudae-style character gacha with hourly
  rolls, claims, trades and merging; its own `fable.db`.
- **AI automod** (`ai_automod`): `!aicheck <text>` and message screening against your `rules` with an
  OpenAI-compatible model (`base_url`, `model`, `api_key_env`), `action`, `min_chars`, `max_per_minute`. Shares the
  `automod` slot with Sentire.
- **Run code** (`piston`): `!run`, `!langs`, `!rundel`. Runs snippets on a Piston server (`url`, `api_key_env`,
  `languages`, limits); edit a message to rerun it, delete it to remove the answer.
- **Anime reactions** (`reactions`): `!react`, `!reactions`, `!reactadd`, `!reactremove`. Trigger words, moods and
  `@chance` lines, with pictures from a local folder or the configured online catalog.
- **Quantum** (`quantum`): `!qc`/`!quantum` runs Q text, micro QASM or MicroQiskit with IBM-style pictures and
  Bloch spheres, and `!qlab` is a step-by-step console. Pictures need `sharp`; text always works.
- **Visual Novel** (`visualnovel`): `!vn`, `!vnmap`, `!vngo`, `!vnreset`, `!vnface`. An AI character answers as a
  scene with a dialogue box; scenes are drawn with `sharp` and fall back to text.

## What JavaScript can't do (yet)

- Rank and leaderboard image cards: `!rank` and `!leaderboard` send text.
- Drawn event banners and the picture calendar: `!calendar` and event posts are text/embeds.
- Media now-playing and queue cards: text and embeds.
- Python-only ML nudity detectors (`nudenet`, `nsfw-detector`): use `http` or `sightengine` instead.
- Sentire's binary isn't built or downloaded by vectiq-js; point `sentire.binary` at one.

## Writing a module

A module is an ES module that exports what it adds. Put it in `modules/<name>/index.js` next to config.yaml (or
in the data folder), run `!module scan`, then `!module on <name>`.

```js
// modules/hello/index.js
export default {
  label: "Hello",
  group: "Fun",
  help: "Says hello",
  commands: [
    {
      name: "hello",
      help: "Say hello to someone.",
      args: ["member:member?"],               // str, int, member, user, rest; ? = optional, =x = default
      async run(ctx, member) {
        await ctx.send(`👋 Hello ${member?.displayName ?? ctx.author.displayName}!`);
      },
    },
  ],
  events: {
    async guildMemberAdd(bot, member) { /* messageCreate, guildMemberRemove, messageReactionAdd, interactionCreate */ },
  },
  setup(bot, state) { /* start timers; state is yours */ },
  teardown(bot, state) { /* stop them */ },
};
```

`ctx` has `bot`, `guild`, `channel`, `author`, `member` and `send(text | { content, embed })`. `bot` has the
config, `bot.db` (SQLite), `bot.stores`, `bot.client` (a vector-sdk-js Client, discord.js-style) and helpers like
`findChannel`, `findRole`, `ensureRole` and `logTo`. A plugin with `provides: "economy"` replaces the built-in
economy when switched on. The built-in modules in `src/modules/` are full examples.

## Develop

```sh
npm test        # offline: a fake Vector client, an in-memory database
```

Keys only in `.env`. A new table or column is a new migration, added to all three bots.

## License

MIT
