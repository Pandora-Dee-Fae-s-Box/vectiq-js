// music/player.py: one player per community: the voice connection, the queue and what's playing.
// vector-sdk-js takes a whole decoded resource (a Buffer or a file ffmpeg can read) and has no pause, seek or
// live volume on the connection, so pausing and changing volume/filters restart the current track at the
// position it had reached. That keeps the commands and their wording the same as the Python bot.
import { FILTERS, sources } from "./sources.js";
import { LOOP_MODES, Queue, clock } from "./queue.js";

// Reaction buttons under the "Now playing" card. Reacting (or un-reacting) presses the button.
export const CONTROLS = { "⏯": "pause", "⏭": "skip", "⏹": "stop", "🔁": "loop", "🔀": "shuffle", "📜": "queue" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A progress bar with a dot, like the Python bot's. */
export function bar(position, duration, width = 18) {
  if (!duration) return "▬".repeat(width);
  const done = Math.min(width - 1, Math.trunc((width * position) / duration));
  return "▬".repeat(done) + "🔘" + "▬".repeat(width - done - 1);
}

export class Player {
  constructor(cog, guild, connection, textChannel) {
    this.cog = cog;
    this.guild = guild;
    this.conn = connection;
    this.textChannel = textChannel;
    this.queue = new Queue(Number(cog.cfg.max_queue ?? 500));
    this.volume = Number(cog.cfg.default_volume ?? 80);
    this.filter = "";
    this.stay = !!cog.cfg.stay_247;
    this.votes = new Set();
    this.idleSince = Date.now();
    this.aloneSince = null;
    this.media = null;
    this.npMessage = null;
    this.gen = 0;
    this.offset = 0;
    this.startedAt = 0;
    this.paused = false;
    this.pausedAt = 0;
    this._chain = Promise.resolve();
  }

  get current() { return this.queue.current; }
  get position() {
    if (this.paused) return this.pausedAt;
    return this.offset + (this.startedAt ? (Date.now() - this.startedAt) / 1000 : 0);
  }
  get name() { return this.conn?.channel?.name ?? ""; }
  isPlaying() { return !!this.conn && !this.paused; }

  nowText() {
    const t = this.current;
    if (!t) return "Nothing is playing.";
    const state = this.paused ? "⏸️" : "▶️";
    const pos = `${clock(this.position)} / ${t.length()}`;
    const extras = [`🔊 ${this.volume}%`];
    if (this.queue.loop !== "off") extras.push(`🔁 ${this.queue.loop}`);
    if (this.filter) extras.push(`🎛️ ${this.filter}`);
    const who = t.requesterName ? ` · added by ${t.requesterName}` : "";
    return `${state} **${t.title}**\n${t.url}\n${bar(this.position, t.duration)} \`${pos}\`\n${extras.join(" · ")}${who}`;
  }

  caption() {
    const t = this.current;
    if (!t) return "Nothing is playing.";
    const who = t.requesterName ? ` · added by ${t.requesterName}` : "";
    return `🎶 **${t.title}** \`${t.length()}\`${who}\n${t.url}`;
  }

  /** Serialise playback changes so a skip during a seek can't start two tracks. */
  _serial(fn) {
    const run = this._chain.then(fn, fn);
    this._chain = run.then(() => {}, () => {});
    return run;
  }

  playNext({ skipped = false } = {}) {
    return this._serial(() => this._playNext({ skipped }));
  }

  async _playNext({ skipped = false } = {}) {
    this.votes.clear();
    let track = this.queue.advance({ skipped });
    while (track) {
      try {
        await this._start(track);
        return track;
      } catch (e) {
        console.log("music: couldn't play", track.url, e?.message ?? e);
        await this._say(`⚠️ Couldn't play **${track.title}**, skipping it.`);
        track = this.queue.advance({ skipped: true });
      }
    }
    this.idleSince = Date.now();
    if (this.cog.cfg.announce !== false && this.queue.history.length) await this._say("✅ The queue is finished. Add more with `play`.");
    return null;
  }

  async _start(track, at = 0) {
    const gen = ++this.gen;
    const cfg = this.cog.cfg;
    const url = await sources.streamUrl(track, String(cfg.cookies_file ?? "") || "");
    const media = await sources.renderWav(url, { start: at, volume: this.volume / 100, filter: this.filter, ffmpeg: String(cfg.ffmpeg ?? "ffmpeg") });
    const old = this.media;
    this.media = media;
    old?.cleanup?.();
    this.conn?.stop?.();
    await sleep(50);
    this.offset = at;
    this.startedAt = Date.now();
    this.paused = false;
    // vector-sdk-js 0.2+: music in stereo at the configured Opus bitrate (a call starts at 64 kbit/s)
    await this.conn.setBitrate?.(Math.max(8, Math.min(320, Number(cfg.bitrate ?? 128) || 128)));
    await this.conn.play(media.path);
    this.conn.finished?.().then(() => {
      if (gen === this.gen && !this.paused) this.playNext();
    }).catch(() => {});
    if (at === 0 && cfg.announce !== false) await this.announce();
    return track;
  }

  skip() {
    ++this.gen;
    return this.playNext({ skipped: true });
  }

  /** Play the current track again from `seconds` (seek, replay, volume or filter changes). */
  restartAt(seconds) {
    if (!this.current) return Promise.resolve(null);
    return this._serial(() => this._start(this.current, Math.max(0, seconds)));
  }

  setVolume(percent) {
    this.volume = percent;
    if (this.current && !this.paused && !this.current.live) void this.restartAt(this.position);
  }

  pause() {
    if (!this.current) return false;
    this.pausedAt = this.position;
    this.paused = true;
    ++this.gen;
    this.conn?.stop?.();
    return true;
  }

  async resume() {
    if (!this.paused || !this.current) return false;
    await this._start(this.current, this.pausedAt);
    return true;
  }

  async stop() {
    ++this.gen;
    this.queue.clear();
    this.queue.current = null;
    this.paused = false;
    this.conn?.stop?.();
    this.media?.cleanup?.();
    this.media = null;
    this.idleSince = Date.now();
  }

  async leave() {
    await this.stop();
    try {
      await this.conn?.disconnect?.();
    } catch {
      /* already gone */
    }
    this.conn = null;
  }

  /** npubs in the call, not counting the bot (Python's listeners()). */
  async listeners() {
    try {
      const members = await this.conn.channel.fetchVoiceMembers();
      const botId = String(this.cog.bot.client?.user?.id ?? "");
      return members.map((m) => String(m?.id ?? m?.user?.id ?? m)).filter((id) => id !== botId);
    } catch {
      return [];
    }
  }

  state() {
    const next = this.queue.tracks[0]?.title ?? "";
    return { position: this.position, paused: this.paused, volume: this.volume, loop: this.queue.loop, filter: this.filter, upNext: this.queue.length, queueSeconds: this.queue.totalSeconds(), nextTitle: next };
  }

  /** Post "Now playing" with control buttons; remembers it so the buttons work. */
  async announce(channel = null) {
    if (!this.current) return null;
    const ch = channel ?? this.textChannel;
    const text = this.caption() + "\n" + this.nowText().split("\n").slice(2).join("\n");
    let msg;
    try {
      msg = await ch.send(text);
    } catch (e) {
      console.log("music: couldn't post now playing:", e?.message ?? e);
      return null;
    }
    this.npMessage = msg;
    if (this.cog.cfg.controls !== false) {
      for (const emoji of Object.keys(CONTROLS)) {
        try {
          await msg.react?.(emoji);
        } catch {
          break;
        }
      }
    }
    return msg;
  }

  async _say(text) {
    try {
      await (this.textChannel ?? this.conn?.channel)?.send?.(text);
    } catch {
      /* channel gone */
    }
  }
}

export { FILTERS, LOOP_MODES };
