// cogs/games.py: WebXDC mini games. `game <name>` shares a small web app into the chat. People open it, and Vectiq
// joins the app's realtime channel as the referee: it owns every rule, the clock and the coins, so a modified
// client can't cheat.
import { join } from "node:path";
import { GAMES, build, createGame, label } from "../games/index.js";
import { embed, fail, nameOf, table } from "../utils/embeds.js";

const BLURB = { tictactoe: "two players · classic", connect4: "two players · four in a row", trivia: "everyone · 8 timed questions, earns coins", slots: "solo · bet your coins, bot-run reels" };
const ALIASES = { ttt: "tictactoe", xo: "tictactoe", c4: "connect4", connectfour: "connect4" };
const log = (...a) => console.log("[games]", ...a);

function closest(word, names) {
  // difflib.get_close_matches(n=1, cutoff=0.6), by the same ratio: 2*matches / total length (longest common runs)
  const ratio = (a, b) => {
    const m = (x, y) => {
      if (!x.length || !y.length) return 0;
      let best = [0, 0, 0];
      for (let i = 0; i < x.length; i++) for (let j = 0; j < y.length; j++) {
        let k = 0;
        while (x[i + k] && x[i + k] === y[j + k]) k++;
        if (k > best[2]) best = [i, j, k];
      }
      const [i, j, k] = best;
      return k ? k + m(x.slice(0, i), y.slice(0, j)) + m(x.slice(i + k), y.slice(j + k)) : 0;
    };
    return (2 * m(a, b)) / (a.length + b.length);
  };
  const scored = names.map((n) => [ratio(word, n), n]).filter(([r]) => r >= 0.6).sort((a, b) => b[0] - a[0]);
  return scored[0]?.[1] ?? null;
}

/** The economy as a game sees it: one community, addressed by npub. */
const bankFor = (bot, gid) => {
  const start = bot.config.get("economy.start_balance", 0);
  return {
    balance: async (npub) => bot.stores.economy.wallet(gid, npub, { start }).balance,
    adjust: async (npub, amount, reason) => bot.stores.economy.adjust(gid, npub, amount, reason, { start }),
  };
};

function guildIdOf(bot, session) {
  const ch = bot.client.channels?.cache?.get?.(session.app?.chat_id);
  return String(ch?.guild?.id ?? ch?.guildId ?? "dm");
}

/** Which of our games an app is: its file is vectiq-<name>.xdc (Python's manifest id is the same vectiq-<name>). */
export function gameOf(app) {
  const m = /^vectiq-([a-z0-9]+)(?:\.xdc)?$/.exec(String(app?.file_name ?? app?.id ?? ""));
  return m && GAMES[m[1]] ? m[1] : null;
}

class Referee {
  constructor(bot) {
    this.bot = bot;
    this.instances = new Map(); // app message id -> { game, gid }
    this.hosting = new Set();
  }
  get cfg() { return this.bot.config.section("games"); }

  /** Share a game's Mini App in `channel` and referee it. */
  async post(channel, name) {
    const path = build(name, join(this.bot.config.dataDir, "xdc"));
    const app = await channel.sendMiniApp(path);
    // The SDK never auto-joins an app the bot posted itself, so the referee joins its own game right away.
    try {
      const session = await this.bot.client.miniApps.join(app.message_id);
      void this.host(session, name).catch((e) => log("referee failed:", e?.message));
    } catch (e) {
      log(`could not join my own ${name} app:`, e?.message);
    }
  }

  async route(session) {
    if (!this.bot.loaded.has("games")) return session.leave();
    const name = gameOf(session.app);
    if (name) await this.host(session, name);
  }

  async host(session, name) {
    const key = session.app?.message_id ?? String(session.handle);
    if (this.hosting.has(key)) return;
    this.hosting.add(key);
    const gid = guildIdOf(this.bot, session);
    let entry = this.instances.get(key);
    if (!entry) {
      entry = { game: createGame(name, bankFor(this.bot, gid), this.cfg), gid };
      this.instances.set(key, entry);
      while (this.instances.size > 100) this.instances.delete(this.instances.keys().next().value);
    }
    const { game } = entry;
    const ticker = setInterval(async () => {
      const u = await game.tick(Date.now() / 1000).catch(() => null);
      if (u) await this.publish(session, game, gid, { npub: "" }, u);
    }, 1000);
    try {
      log(`refereeing ${name} in app message ${String(key).slice(0, 10)}`);
      await session.send(game.state());
      for await (const ev of session) {
        if (ev.type === "peer_join") await session.send(game.state());
        else if (ev.type === "data") await this.onData(session, game, gid, ev);
      }
    } finally {
      clearInterval(ticker);
      this.hosting.delete(key);
      if (game.finished) this.instances.delete(key);
    }
  }

  async onData(session, game, gid, ev) {
    let msg;
    try {
      msg = ev.json();
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;
    const addr = String(msg.addr ?? "").slice(0, 200);
    let sender = ev.verified_sender ?? null;
    if (!sender && this.cfg.allow_unverified && ev.from?.npub) sender = ev.from.npub; // testing only
    if (!sender) {
      if (msg.t === "hello") await session.send(game.state());
      else await session.send({ t: "error", msg: "Verifying your identity… try again.", retry: true, for: addr });
      return;
    }
    const user = await this.bot.client.users?.fetch?.(sender).catch(() => null);
    const who = { npub: String(sender), name: user ? nameOf(user) : "", addr };
    let u;
    try {
      u = await game.handle(who, msg);
    } catch (e) {
      log(`game ${game.name} failed on ${msg.t}:`, e?.message);
      u = { state: null, outcomes: [], error: "Something went wrong in that game." };
    }
    await this.publish(session, game, gid, who, u);
  }

  async publish(session, game, gid, who, u) {
    if (u.error) await session.send({ t: "error", msg: u.error, for: who.addr });
    if (u.state) await session.send(u.state);
    for (const o of u.outcomes ?? []) await this.settle(game, gid, o);
  }

  async settle(game, gid, o) {
    try {
      if (o.coins) this.bot.stores.economy.adjust(gid, o.player.npub, o.coins, `${game.name}: ${o.note}`, { start: this.bot.config.get("economy.start_balance", 0) });
      this.bot.stores.games.record(gid, o.player.npub, game.name, { won: o.won, drawn: o.drawn, score: o.score });
    } catch (e) {
      return log(`could not record a ${game.name} result:`, e?.message);
    }
    const guild = this.bot.client.guilds?.cache?.get?.(gid);
    if (guild && game.name !== "slots") this.bot.emitEvent(guild, "games", `${game.title}: ${o.note}`, `${label(o.player)}${o.coins ? ` (+${o.coins})` : ""}`);
  }
}

export const referee = (bot) => (bot.referee ??= new Referee(bot));

export default {
  name: "games",
  setup(bot) {
    const r = referee(bot);
    if (bot.gamesRouter) return; // registered by an earlier load; the router checks the module is on
    bot.gamesRouter = true;
    const g = bot.config.section("games");
    try {
      bot.client.miniApps?.register?.("*", { joinWhen: g.join_when ?? "opened", idleTimeout: Number(g.idle_timeout_seconds ?? 300), quietTimeout: 1800, maxPerChat: 8 });
      bot.client.on?.("miniAppSession", (s) => void r.route(s).catch((e) => log("session failed:", e?.message)));
    } catch (e) {
      log("Mini Apps aren't available:", e?.message);
    }
  },
  commands: [
    {
      name: "games", help: "List the mini games.",
      async run(ctx) {
        const lines = Object.entries(GAMES).map(([n, g]) => `**${g.title}** (\`game ${n}\`): ${BLURB[n] ?? ""}`);
        await ctx.send({ embed: embed("Mini games", lines.join("\n"), { footer: "They open as Mini Apps in the chat" }) });
      },
    },
    {
      name: "game", aliases: ["playgame", "minigame"], help: "Share a mini game: `game tictactoe`, `connect4`, `trivia` or `slots`.", args: ["game:rest?="],
      async run(ctx, game) {
        game = String(game ?? "").toLowerCase().replace(/[-\s]/g, "");
        game = ALIASES[game] ?? game;
        if (!GAMES[game]) {
          const guess = game ? closest(game, Object.keys(GAMES)) : null;
          if (!guess) return ctx.send(fail(`Pick one of: ${Object.keys(GAMES).join(", ")}. Example: \`game tictactoe\`.`));
          game = guess;
        }
        await referee(ctx.bot).post(ctx.channel, game);
        await ctx.send(`🎮 **${GAMES[game].title}** is ready. Tap the app above to play.`);
      },
    },
    {
      name: "gamestats", guildOnly: true, help: "Your record in every game.", args: ["member:member?"],
      async run(ctx, member) {
        member ??= ctx.member ?? ctx.author;
        const rows = ctx.bot.stores.games.forUser(String(ctx.guild.id), String(member.id));
        if (!rows.length) return ctx.send(`${nameOf(member)} hasn't played yet. Try \`games\`.`);
        await ctx.send({ embed: embed(`${nameOf(member)}'s games`, table(rows.map((r) => [r.game, String(r.played), String(r.won), String(r.drawn)]), ["game", "played", "won", "drawn"])) });
      },
    },
    {
      name: "gameboard", guildOnly: true, help: "Top players of one game.", args: ["game?=tictactoe"],
      async run(ctx, game) {
        if (!GAMES[game]) return ctx.send(fail(`Pick one of: ${Object.keys(GAMES).join(", ")}.`));
        const rows = ctx.bot.stores.games.leaderboard(String(ctx.guild.id), game);
        if (!rows.length) return ctx.send("Nobody has played that yet.");
        const lines = rows.map((r, i) => {
          const m = ctx.guild.members.resolve?.(r.user_id);
          return `\`${i + 1}.\` ${m ? nameOf(m) : r.user_id.slice(0, 10)}: ${r.won} won / ${r.played} played`;
        });
        await ctx.send({ embed: embed(`${GAMES[game].title} leaderboard`, lines.join("\n")) });
      },
    },
  ],
};
