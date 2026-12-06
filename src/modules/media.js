// cogs/media.py: music and video in voice channels, with the commands people know from the big Discord music bots.
// vector-sdk-js plays a decoded resource and has no pause/seek/live volume, so the player restarts a track at
// its position for those; everything the commands say is the Python bot's wording.
import { CheckFailure } from "../commands.js";
import { embed, fail, nameOf, ok } from "../utils/embeds.js";
import { reactionInfo } from "../utils/reactions.js";
import { CONTROLS, Player, presets } from "./media/player.js";
import { LOOP_MODES, clock, parseTime } from "./media/queue.js";
import { FILTERS, MediaUnavailable, sources } from "./media/sources.js";

const WATCH_MS = 15_000;

/** The voice channel `who` is in, or null (the SDK has no voice-state cache; ask each voice channel). */
async function voiceChannelOf(guild, who) {
  const id = String(who?.id ?? who);
  for (const ch of guild.channels.cache.values()) {
    if (!ch.isVoiceBased?.()) continue;
    try {
      const members = await ch.fetchVoiceMembers();
      if (members.some((m) => String(m?.id ?? m?.user?.id ?? m) === id)) return ch;
    } catch {
      /* not joinable, or gone */
    }
  }
  return null;
}

const say = (ctx, text) => ctx.send(text);

class Media {
  constructor(bot, state) {
    this.bot = bot;
    this.state = state;
  }
  get cfg() {
    return this.bot.config.section("media");
  }

  player(ctx) {
    const p = this.state.players[String(ctx.guild.id)];
    return p?.conn ? p : null;
  }

  async isDj(ctx, p = null) {
    return this.memberIsDj(ctx.member ?? ctx.author, p);
  }

  async memberIsDj(member, p = null) {
    const perms = member?.permissions;
    if (perms?.has?.("Administrator") || perms?.has?.("ManageChannels") || perms?.has?.("ManageGuild")) return true;
    const role = String(this.cfg.dj_role ?? "").trim();
    if (!role) return true;
    for (const r of member?.roles?.cache?.values?.() ?? []) if (String(r.name ?? "").toLowerCase() === role.toLowerCase() || String(r.id) === role) return true;
    if (p && (await p.listeners()).length <= 1) return true; // alone with the bot
    return false;
  }

  async needPlayer(ctx, { dj = false } = {}) {
    const p = this.player(ctx);
    if (!p) {
      await say(ctx, fail("I'm not playing anything. Start with `play <song or link>`."));
      return null;
    }
    const here = await voiceChannelOf(ctx.guild, ctx.author);
    if (!here || String(here.id) !== String(p.conn.channel.id)) {
      await say(ctx, fail(`Join #${p.name} first.`));
      return null;
    }
    if (dj && !(await this.isDj(ctx, p))) {
      await say(ctx, fail(`Only DJs can do that (the **${this.cfg.dj_role}** role, or staff).`));
      return null;
    }
    return p;
  }

  async connect(ctx) {
    const ch = await voiceChannelOf(ctx.guild, ctx.author);
    if (!ch) {
      await say(ctx, fail("Join a voice channel first."));
      return null;
    }
    let p = this.player(ctx);
    if (p) {
      if (String(p.conn.channel.id) !== String(ch.id)) {
        if (p.isPlaying() && !(await this.isDj(ctx, p))) {
          await say(ctx, fail(`I'm already playing in #${p.name}.`));
          return null;
        }
        try {
          await p.conn.disconnect();
          p.conn = await ch.join();
        } catch (e) {
          await say(ctx, fail(`I couldn't join #${ch.name}: ${e.message}`));
          return null;
        }
      }
      p.textChannel = ctx.channel;
      return p;
    }
    let conn;
    try {
      conn = await ch.join();
    } catch (e) {
      await say(ctx, fail(`I couldn't join #${ch.name}: ${e.message}`));
      return null;
    }
    p = new Player(this, ctx.guild, conn, ctx.channel);
    this.state.players[String(ctx.guild.id)] = p;
    return p;
  }

  async find(ctx, query, limit = 1) {
    const cfg = this.cfg;
    let tracks;
    try {
      tracks = await sources.search(String(query).replace(/^<|>$/g, "").trim(), {
        limit,
        playlist: cfg.allow_playlists !== false,
        maxPlaylist: Number(cfg.max_playlist ?? 100),
        site: String(cfg.search ?? "ytsearch"),
        requester: String(ctx.author.id),
        requesterName: nameOf(ctx.author),
        cookies: String(cfg.cookies_file ?? "") || "",
      });
    } catch (e) {
      if (e instanceof MediaUnavailable) {
        await say(ctx, fail(e.message));
        return null;
      }
      await say(ctx, fail(`I couldn't find that: ${String(e.message).slice(0, 200)}`));
      return null;
    }
    const limitSeconds = Number(cfg.max_track_minutes ?? 0) * 60;
    if (limitSeconds) tracks = tracks.filter((t) => t.live || !t.duration || t.duration <= limitSeconds);
    if (!tracks.length) {
      await say(ctx, fail("Nothing found."));
      return null;
    }
    return tracks;
  }

  async enqueue(ctx, query, { front = false, video = false } = {}) {
    const p = await this.connect(ctx);
    if (!p) return;
    if (video && !p.canVideo()) return say(ctx, fail("Video is off here (`media.video`), or this bot's Vector SDK can't send it."));
    const tracks = await this.find(ctx, query);
    if (!tracks) return;
    if (video) for (const t of tracks) t.video = true;
    const added = p.queue.add(tracks, { front });
    if (added === 0) return say(ctx, fail(`The queue is full (${p.queue.maxSize} tracks).`));
    if (p.current === null) {
      await p.playNext();
    } else if (added === 1) {
      const where = front ? "next" : `#${p.queue.length}`;
      await say(ctx, ok(`Queued **${tracks[0].title}** \`${tracks[0].length()}\` (${where}).`));
    }
    if (added > 1) {
      await say(ctx, ok(`Queued ${added} tracks` + (added < tracks.length ? ` (the queue is full, ${tracks.length - added} left out)` : "") + "."));
    }
  }

  /** A `search` prompt waiting for a number. */
  pendingSearch(message) {
    if (!message.guild || !message.author) return;
    const key = `${message.guild.id}|${message.channel.id}|${message.author.id}`;
    const pending = this.state.searches.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.state.searches.delete(key);
    const pick = String(message.content ?? "").trim();
    const n = /^\d+$/.test(pick) ? Number(pick) : 0;
    if (!n || n < 1 || n > pending.tracks.length) return message.channel.send("Search closed.");
    return pending.pick(n - 1);
  }

  async sendQueue(channel, p, page = 1) {
    const pages = Math.max(1, Math.ceil(p.queue.length / 10));
    page = Math.min(Math.max(1, page), pages);
    const rows = p.queue.page(page);
    const lines = rows.map(([i, t]) => `\`${i}.\` **${t.title}** \`${t.length()}\` · ${t.requesterName}`);
    const head = p.current ? `**Now:** ${p.current.title} \`${clock(p.position)}/${p.current.length()}\`\n\n` : "";
    const foot = `\n\n${p.queue.length} songs · ${clock(p.queue.totalSeconds())} · loop ${p.queue.loop}` + (pages > 1 ? ` · page ${page}/${pages}` : "");
    await channel.send({ embeds: [embed("Queue", head + (lines.join("\n") || "Nothing up next.") + foot)] });
  }

  async press(reaction, user) {
    const r = reactionInfo(reaction, user);
    if (!r.guildId || r.userId === String(this.bot.client.user?.id)) return;
    const p = this.state.players[String(r.guildId)];
    if (!p?.conn || !p.npMessage || String(p.npMessage.id) !== r.messageId) return;
    const action = CONTROLS[r.emoji.replace(/\uFE0F/g, "")];
    if (!action) return;
    const member = r.guild?.members?.resolve?.(r.userId) ?? null;
    if (!member) return;
    const here = await voiceChannelOf(r.guild, member);
    if (!here || String(here.id) !== String(p.conn.channel.id)) return;
    const who = nameOf(member);
    if (action === "queue") return this.sendQueue(p.textChannel, p);
    if (action === "skip") {
      if (!p.current) return;
      if ((await this.memberIsDj(member, p)) || String(member.id) === p.current.requester) {
        const title = p.current.title;
        await p.skip();
        return p._say(`⏭️ ${who} skipped **${title}**.`);
      }
      p.votes.add(String(member.id));
      const need = Math.max(1, Math.ceil((await p.listeners()).length * Number(this.cfg.vote_skip_ratio ?? 0.5)));
      if (p.votes.size >= need) {
        await p.skip();
        return p._say("⏭️ Vote passed, skipped.");
      }
      return p._say(`🗳️ Skip vote ${p.votes.size}/${need}.`);
    }
    if (!(await this.memberIsDj(member, p))) return;
    if (action === "pause") {
      if (p.video) return; // videos can't pause
      if (p.paused) {
        await p.resume();
        await p._say(`▶️ ${who} resumed.`);
      } else if (p.current) {
        p.pause();
        await p._say(`⏸️ ${who} paused.`);
      }
    } else if (action === "stop") {
      await p.leave();
      delete this.state.players[String(r.guildId)];
      await p._say(`⏹️ ${who} stopped the player. Bye!`);
    } else if (action === "loop") {
      p.queue.loop = LOOP_MODES[(LOOP_MODES.indexOf(p.queue.loop) + 1) % LOOP_MODES.length];
      await p._say(`🔁 Loop: **${p.queue.loop}**`);
    } else if (action === "shuffle") {
      p.queue.shuffle();
      await p._say(`🔀 ${who} shuffled the queue.`);
    } else if (action === "visualizer" && p.canVisualize()) {
      if (p.visualizer) {
        await p.hideVisualizer();
        await p._say(`🌈 ${who} turned the visualizer off.`);
      } else {
        const err = await p.showVisualizer();
        await p._say(err ? fail(`I couldn't start the visualizer: ${err}`) : `🌈 ${who} turned the visualizer on: **${p.preset}**.`);
      }
    } else if (action === "preset" && p.canVisualize()) {
      await p._say(`🎨 ${who} changed the look: **${await p.changePreset("next")}**.`);
    }
  }

  /** Leave voice channels that have been empty or idle too long. */
  async tick() {
    const cfg = this.cfg;
    for (const [gid, p] of Object.entries(this.state.players)) {
      if (!p.conn) {
        delete this.state.players[gid];
        continue;
      }
      if (p.stay) continue;
      const now = Date.now();
      const alone = (await p.listeners()).length === 0;
      p.aloneSince = alone ? (p.aloneSince ?? now) : null;
      const idle = p.current === null;
      if (alone && now - p.aloneSince >= Number(cfg.leave_when_alone_seconds ?? 60) * 1000) await p._say("👋 Everyone left, so I did too.");
      else if (idle && now - p.idleSince >= Number(cfg.leave_when_idle_seconds ?? 300) * 1000) await p._say("👋 Nothing to play, so I'm heading out.");
      else continue;
      await p.leave();
      delete this.state.players[gid];
    }
  }
}

const mediaOf = (bot, state) => (state.media ??= new Media(bot, state));

export default {
  name: "media",
  check(ctx) {
    if (!ctx.guild) throw new CheckFailure("Media only works inside a community.");
  },
  setup(bot, state) {
    state.players ??= {};
    state.searches ??= new Map();
    bot.media = mediaOf(bot, state);
    state.watch = setInterval(() => bot.media.tick().catch((e) => console.log("media watch failed:", e?.message ?? e)), WATCH_MS);
    state.watch.unref?.();
  },
  async teardown(bot, state) {
    clearInterval(state.watch);
    delete bot.media;
    for (const p of Object.values(state.players ?? {})) await p.leave().catch(() => {});
    state.players = {};
    state.searches?.clear();
  },
  events: {
    messageCreate: (bot, message, state) => mediaOf(bot, state).pendingSearch(message),
    messageReactionAdd: (bot, reaction, user, state) => mediaOf(bot, state).press(reaction, user),
    messageReactionRemove: (bot, reaction, user, state) => mediaOf(bot, state).press(reaction, user), // reactions toggle
  },
  commands: [
    {
      name: "play",
      aliases: ["p"],
      help: "Play a song: search words, or a YouTube, SoundCloud, Bandcamp or audio link (playlists too).",
      args: ["query:rest?="],
      async run(ctx, query) {
        if (!query) return say(ctx, "What should I play? `play <song name or link>`. Mini games are `game <name>`.");
        const m = ctx.bot.media;
        return m.enqueue(ctx, query);
      },
    },
    {
      name: "watch",
      aliases: ["tv", "pv", "playvideo"],
      help: "Bot TV: play a video, picture and sound, as the bot's camera. Search words or a link.",
      args: ["query:rest?="],
      async run(ctx, query) {
        if (!query) return say(ctx, "What should I show? `watch <video name or link>`. Turn on video in the call to see it.");
        return ctx.bot.media.enqueue(ctx, query, { video: true });
      },
    },
    {
      name: "playnext",
      aliases: ["pn", "playtop"],
      help: "Put a song at the front of the queue.",
      args: ["query:rest"],
      async run(ctx, query) {
        const m = ctx.bot.media;
        const p = m.player(ctx);
        if (p && !(await m.isDj(ctx, p))) return say(ctx, fail("Only DJs can jump the queue."));
        return m.enqueue(ctx, query, { front: true });
      },
    },
    {
      name: "search",
      aliases: ["find"],
      help: "Show the top results and pick one by typing its number.",
      args: ["query:rest"],
      async run(ctx, query) {
        const m = ctx.bot.media;
        const tracks = await m.find(ctx, query, 5);
        if (!tracks) return;
        const lines = tracks.map((t, i) => `\`${i + 1}.\` **${t.title}** \`${t.length()}\` · ${t.uploader}`);
        await say(ctx, { embed: embed("Pick a track", lines.join("\n") + "\n\nType a number, or `cancel`.") });
        const key = `${ctx.guild.id}|${ctx.channel.id}|${ctx.author.id}`;
        const timer = setTimeout(() => {
          if (m.state.searches.delete(key)) ctx.channel.send("Search closed.").catch(() => {});
        }, 30_000);
        timer.unref?.();
        m.state.searches.set(key, {
          tracks,
          timer,
          pick: async (index) => {
            const p = await m.connect(ctx);
            if (!p) return;
            p.queue.add([tracks[index]]);
            if (p.current === null) await p.playNext();
            else await say(ctx, ok(`Queued **${tracks[index].title}**.`));
          },
        });
      },
    },
    {
      name: "join",
      help: "Join your voice channel.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.connect(ctx);
        if (p) await say(ctx, ok(`Joined #${p.name}.`));
      },
    },
    {
      name: "leave",
      aliases: ["dc", "disconnect", "stop"],
      help: "Stop, clear the queue and leave the voice channel.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (!p) return;
        await p.leave();
        delete m.state.players[String(ctx.guild.id)];
        await say(ctx, "👋 Bye!");
      },
    },
    {
      name: "pause",
      help: "Pause.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (p?.video) return say(ctx, fail("Videos can't pause. `skip` or `stop` instead."));
        if (p && p.current && !p.paused) {
          p.pause();
          await say(ctx, "⏸️ Paused. `resume` to carry on.");
        }
      },
    },
    {
      name: "resume",
      aliases: ["unpause"],
      help: "Carry on after pause.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (p?.paused) {
          await p.resume();
          await say(ctx, "▶️ Playing.");
        }
      },
    },
    {
      name: "skip",
      aliases: ["s", "next"],
      help: "Skip the song. DJs and whoever added it skip at once; others vote.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx);
        if (!p || !p.current) return;
        if ((await m.isDj(ctx, p)) || String(ctx.author.id) === p.current.requester) {
          const title = p.current.title;
          await p.skip();
          return say(ctx, `⏭️ Skipped **${title}**.`);
        }
        p.votes.add(String(ctx.author.id));
        const need = Math.max(1, Math.ceil((await p.listeners()).length * Number(m.cfg.vote_skip_ratio ?? 0.5)));
        if (p.votes.size >= need) {
          const title = p.current.title;
          await p.skip();
          return say(ctx, `⏭️ Vote passed, skipped **${title}**.`);
        }
        await say(ctx, `🗳️ Skip vote ${p.votes.size}/${need}.`);
      },
    },
    {
      name: "forceskip",
      aliases: ["fs"],
      help: "Skip without a vote (DJs).",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (p?.current) {
          const title = p.current.title;
          await p.skip();
          await say(ctx, `⏭️ Skipped **${title}**.`);
        }
      },
    },
    {
      name: "skipto",
      aliases: ["st", "jump"],
      help: "Jump to a song in the queue.",
      args: ["position:int"],
      async run(ctx, position) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (!p) return;
        try {
          p.queue.skipTo(position);
        } catch {
          return say(ctx, fail(`The queue has ${p.queue.length} songs.`));
        }
        await p.skip();
      },
    },
    {
      name: "back",
      aliases: ["previous", "prev"],
      help: "Play the previous song again.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (!p) return;
        if (p.queue.back() === null) return say(ctx, fail("There's no previous song."));
        await p.skip();
      },
    },
    {
      name: "replay",
      aliases: ["restart"],
      help: "Start the song from the beginning.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (p) {
          await p.restartAt(0);
          await say(ctx, "⏮️ From the top.");
        }
      },
    },
    {
      name: "seek",
      help: "Jump to a time: `seek 1:30`, `seek 90`, `seek +30`, `seek -10`.",
      args: ["to"],
      async run(ctx, to) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (!p || !p.current) return;
        if (p.current.live) return say(ctx, fail("You can't seek in a live stream."));
        if (p.video) return say(ctx, fail("Videos play from the start; `replay` starts this one again."));
        let target;
        try {
          const rel = to[0] === "+" || to[0] === "-";
          const secs = parseTime(to.replace(/^[+-]/, ""));
          target = rel ? p.position + (to[0] === "+" ? secs : -secs) : secs;
        } catch {
          return say(ctx, fail("Give a time like 1:30, 90 or +30."));
        }
        if (p.current.duration && target >= p.current.duration) return say(ctx, fail(`The song is only ${p.current.length()} long.`));
        await p.restartAt(target);
        await say(ctx, `⏩ ${clock(target)}`);
      },
    },
    {
      name: "nowplaying",
      aliases: ["np", "current"],
      help: "What's playing: the cover, a progress bar and control buttons.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = m.player(ctx);
        if (!p || !p.current) return say(ctx, "Nothing is playing.");
        await p.announce(ctx.channel);
      },
    },
    {
      name: "queue",
      aliases: ["q"],
      help: "The queue, ten songs per page.",
      args: ["page:int=1"],
      async run(ctx, page) {
        const m = ctx.bot.media;
        const p = m.player(ctx);
        if (!p || (p.current === null && !p.queue.length)) return say(ctx, "The queue is empty.");
        await m.sendQueue(ctx.channel, p, page);
      },
    },
    {
      name: "remove",
      aliases: ["rm"],
      help: "Take a song out of the queue.",
      args: ["position:int"],
      async run(ctx, position) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx);
        if (!p) return;
        const t = p.queue.tracks[position - 1];
        if (!t) return say(ctx, fail(`The queue has ${p.queue.length} songs.`));
        if (!(await m.isDj(ctx, p)) && t.requester !== String(ctx.author.id)) return say(ctx, fail("You can only remove songs you added."));
        p.queue.remove(position);
        await say(ctx, ok(`Removed **${t.title}**.`));
      },
    },
    {
      name: "move",
      aliases: ["mv"],
      help: "Move a song in the queue: `move 5 1`.",
      args: ["src:int", "dest:int"],
      async run(ctx, src, dest) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (!p) return;
        let t;
        try {
          t = p.queue.move(src, dest);
        } catch {
          return say(ctx, fail(`The queue has ${p.queue.length} songs.`));
        }
        await say(ctx, ok(`Moved **${t.title}** to #${dest}.`));
      },
    },
    {
      name: "shuffle",
      help: "Shuffle the queue.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (p) {
          p.queue.shuffle();
          await say(ctx, "🔀 Shuffled.");
        }
      },
    },
    {
      name: "clearqueue",
      aliases: ["cq"],
      help: "Empty the queue (the current song keeps playing).",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (p) await say(ctx, ok(`Cleared ${p.queue.clear()} songs.`));
      },
    },
    {
      name: "removedupes",
      aliases: ["dedupe"],
      help: "Remove songs that are in the queue twice.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (p) await say(ctx, ok(`Removed ${p.queue.dedupe()} duplicates.`));
      },
    },
    {
      name: "leavecleanup",
      help: "Remove songs added by people who left the voice channel.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (!p) return;
        const here = new Set(await p.listeners());
        let n = 0;
        for (const r of new Set(p.queue.tracks.map((t) => t.requester))) if (r && !here.has(r)) n += p.queue.removeBy(r);
        await say(ctx, ok(`Removed ${n} songs.`));
      },
    },
    {
      name: "loop",
      aliases: ["repeat", "l"],
      help: "Loop: `loop track`, `loop queue` or `loop off` (no word: cycle through them).",
      args: ["mode?="],
      async run(ctx, mode) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (!p) return;
        mode = (mode ?? "").toLowerCase() || LOOP_MODES[(LOOP_MODES.indexOf(p.queue.loop) + 1) % LOOP_MODES.length];
        if (["song", "one", "single"].includes(mode)) mode = "track";
        if (mode === "all") mode = "queue";
        if (!LOOP_MODES.includes(mode)) return say(ctx, fail("Use `loop off`, `loop track` or `loop queue`."));
        p.queue.loop = mode;
        await say(ctx, `🔁 Loop: **${mode}**`);
      },
    },
    {
      name: "volume",
      aliases: ["vol", "v"],
      help: "Set the volume: `volume 60`.",
      args: ["percent:int?"],
      async run(ctx, percent) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: percent !== null });
        if (!p) return;
        if (percent === null) return say(ctx, `🔊 ${p.volume}%`);
        const top = Number(m.cfg.max_volume ?? 150);
        if (!(percent >= 0 && percent <= top)) return say(ctx, fail(`Pick 0 to ${top}.`));
        p.setVolume(percent);
        await say(ctx, `🔊 ${percent}%` + (p.video ? " (from the next song; videos play at their own volume)" : ""));
      },
    },
    {
      name: "filter",
      aliases: ["fx", "effect"],
      help: "Audio filters: `filter bassboost`, `filter nightcore`, `filter off`. No name lists them.",
      args: ["name?="],
      async run(ctx, name) {
        const m = ctx.bot.media;
        if (!name) return say(ctx, "Filters: " + Object.keys(FILTERS).map((f) => `\`${f}\``).join(", ") + ", `off`");
        const p = await m.needPlayer(ctx, { dj: true });
        if (!p) return;
        name = name.toLowerCase();
        if (!FILTERS[name] && !["off", "none", "clear"].includes(name)) return say(ctx, fail("Unknown filter. Try: " + Object.keys(FILTERS).join(", ")));
        p.filter = ["off", "none", "clear"].includes(name) ? "" : name;
        if (p.video) return say(ctx, `🎛️ Filter: **${p.filter || "off"}** (from the next song; videos play as they are)`);
        if (p.current && !p.current.live) await p.restartAt(p.position);
        await say(ctx, `🎛️ Filter: **${p.filter || "off"}**`);
      },
    },
    {
      name: "247",
      aliases: ["stay", "24/7"],
      help: "Stay in the voice channel even when it's empty or the queue ends.",
      async run(ctx) {
        const m = ctx.bot.media;
        const p = await m.needPlayer(ctx, { dj: true });
        if (p) {
          p.stay = !p.stay;
          await say(ctx, `🌙 24/7 mode is **${p.stay ? "on" : "off"}**.`);
        }
      },
    },
    {
      name: "visualizer",
      aliases: ["viz", "visualiser"],
      help: "A MilkDrop-style light show as video while music plays: `visualizer on`, `off`, `next`, `previous`, `list`, or a look's name or number. No argument says what's showing.",
      args: ["what:rest?="],
      async run(ctx, what) {
        const m = ctx.bot.media;
        what = String(what ?? "").trim();
        const word = what.toLowerCase();
        if (["list", "presets", "looks"].includes(word)) {
          const names = await presets(ctx.bot.client);
          if (!names.length) return say(ctx, fail("This bot's Vector SDK has no visualizer yet."));
          return say(ctx, "🎨 Looks:\n" + names.map((n, i) => `\`${i + 1}.\` ${n}`).join("\n"));
        }
        const p = await m.needPlayer(ctx, { dj: !!what });
        if (!p) return;
        if (!what) return say(ctx, p.visualizer ? `🌈 The visualizer is on: **${p.preset}**.` : "🌈 The visualizer is off. Turn it on with `visualizer on`.");
        if (!p.canVisualize()) return say(ctx, fail("This bot's Vector SDK has no visualizer yet."));
        if (["on", "start", "show"].includes(word)) {
          const err = await p.showVisualizer();
          if (err) return say(ctx, fail(`I couldn't start the visualizer: ${err}`));
          if (p.video) return say(ctx, "🌈 The visualizer comes on after this video.");
          return say(ctx, `🌈 Visualizer on: **${p.preset}**. Turn on video in the call to watch.`);
        }
        if (["off", "stop", "hide"].includes(word)) {
          await p.hideVisualizer();
          return say(ctx, "🌈 Visualizer off.");
        }
        let name;
        try {
          name = await p.changePreset(word === "next" ? "next" : ["previous", "prev", "back"].includes(word) ? "previous" : what);
        } catch {
          return say(ctx, fail("I don't know that look. `visualizer list` shows them."));
        }
        await say(ctx, `🎨 Look: **${name}**` + (p.visualizer ? "" : " (when the visualizer is on)"));
      },
    },
  ],
};
