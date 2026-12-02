# Vectiq for JavaScript

**Vectiq**, the all-in-one community bot for [Vector](https://vectorapp.io), written in JavaScript (ES modules) on
[vector-sdk-js](https://github.com/lucky-edgelord/vector-sdk-js). It's a one-to-one port of the
[Python bot](https://github.com/lucky-edgelord/aio-vector-bot) and [vectiq-rs](https://github.com/lucky-edgelord/vectiq-rs):
same commands, same replies, same `config.yaml`, same database. It also serves as a worked example of a full Vector
bot in JavaScript.

Unofficial and community-maintained. See [PORTING.md](PORTING.md) for which modules are in so far.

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

## Commands

`!help` lists every command of the modules that are on; `!help <command>` shows its usage.

- **Core**: `about`, `ping`, `modules`, owners: `module on|off|info|reload|scan <name>`, `vectiq reload|stats`,
  and the marketplace: `module market [word]`, `module get <id>`, `module remove <id>` (JSON modules from
  `marketplace.repo`, checked against its checksums)
- **Moderation**: `warn`, `warnings`, `delwarn`, `clearwarns`, `timeout`, `untimeout`, `kick`, `ban`, `softban`,
  `tempban`, `unban`, `bans`, `unbanall`, `case`, `history`, `modlog`, `purge`, `lock`, `unlock`, `slowmode`
- **Economy**: `balance`, `daily`, `work`, `pay`, `deposit`, `withdraw`, `richest`, `transactions`, `addmoney`,
  `shop` (`shop add|remove`), `buy`, `inventory`
- **Leveling**: `rank`, `leaderboard`, `givexp`, `resetxp`, `levelreward` (`add|remove`), `levelcurve`
- **Utility**: `userinfo`, `communityinfo`, `poll`, `analytics`
- **Welcome**: welcome and leave messages, `testwelcome`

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
