// media/player.py: one player per community: the voice connection, the queue and what's playing.
// vector-sdk-js takes a whole decoded resource (a Buffer or a file ffmpeg can read) and has no pause, seek or
// live volume on the connection, so pausing and changing volume/filters restart the current track at the
// position it had reached. That keeps the commands and their wording the same as the Python bot.
import { FILTERS, sources } from "./sources.js";
import { LOOP_MODES, Queue, clock } from "./queue.js";

// Reaction buttons under the "Now playing" card. Reacting (or un-reacting) presses the button.
export const CONTROLS = { "⏯": "pause", "⏭": "skip", "⏹": "stop", "🔁": "loop", "🔀": "shuffle", "📜": "queue", "🌈": "visualizer", "🎨": "preset" };
// Only shown when the SDK can draw a visualizer (vector-sdk-js with startVisualizer).
export const VISUALIZER_CONTROLS = ["🌈", "🎨"];

/** The visualizer looks the SDK knows, in order (empty on an SDK without a visualizer). Tests swap `looks.presets`. */
export const presets = (client) => looks.presets(client);
export const looks = { presets: sdkPresets };
async function sdkPresets(client) {
  try {
    const sdk = await import("vector-sdk-js");
    return sdk.Visualizer?.presets ? [...(await sdk.Visualizer.presets(client))] : [];
  } catch {
    return [];
  }
}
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
    // The visualizer: off unless media.visualizer or `visualizer on`. It runs as the bot's camera while in the call.
    this.visual = !!cog.cfg.visualizer;
    this.preset = String(cog.cfg.visualizer_preset ?? "");
    // Bot TV: a video track plays as the bot's camera, picture and sound together.
    this.video = null;
  }

  canVideo() {
    return typeof this.conn?.playVideo === "function" && this.cog.cfg.video !== false;
  }
  showingVideo() {
    return !!this.video;
  }
  stopVideo() {
    const v = this.video;
    this.video = null;
    void v?.stop?.()?.catch?.(() => {});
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
    const state = this.video ? "📺" : this.paused ? "⏸️" : "▶️";
    const pos = `${clock(this.position)} / ${t.length()}`;
    const extras = [`🔊 ${this.volume}%`];
    if (this.queue.loop !== "off") extras.push(`🔁 ${this.queue.loop}`);
    if (this.filter) extras.push(`🎛️ ${this.filter}`);
    if (this.visualizer) extras.push(`🌈 ${this.preset}`);
    if (this.video) extras.push("📺 video");
    const who = t.requesterName ? ` · added by ${t.requesterName}` : "";
    return `${state} **${t.title}**\n${t.url}\n${bar(this.position, t.duration)} \`${pos}\`\n${extras.join(" · ")}${who}`;
  }

  caption() {
    const t = this.current;
    if (!t) return "Nothing is playing.";
    const who = t.requesterName ? ` · added by ${t.requesterName}` : "";
    const icon = t.video && this.canVideo() ? "📺" : "🎶";
    return `${icon} **${t.title}** \`${t.length()}\`${who}\n${t.url}`;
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
        console.log("media: couldn't play", track.url, e?.message ?? e);
        await this._say(`⚠️ Couldn't play **${track.title}**, skipping it.`);
        track = this.queue.advance({ skipped: true });
      }
    }
    this.idleSince = Date.now();
    if (this.cog.cfg.announce !== false && this.queue.history.length) await this._say("✅ The queue is finished. Add more with `play`.");
    return null;
  }

  async _start(track, at = 0) {
    if (track.video && this.canVideo()) return this._startVideo(track);
    const gen = ++this.gen;
    const cfg = this.cog.cfg;
    this.stopVideo();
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
    if (this.visual && !this.visualizer) await this.showVisualizer();
    await this.conn.play(media.path);
    this.conn.finished?.().then(() => {
      if (gen === this.gen && !this.paused) this.playNext();
    }).catch(() => {});
    if (at === 0 && cfg.announce !== false) await this.announce();
    return track;
  }

  /** Bot TV: the picture and its sound as the bot's camera. Videos play from the start, at their own volume. */
  async _startVideo(track) {
    const cfg = this.cog.cfg;
    const url = await sources.videoUrl(track, String(cfg.cookies_file ?? "") || "", Number(cfg.max_video_height ?? 720) || 720);
    const gen = ++this.gen;
    this.conn?.stop?.();
    this.media?.cleanup?.();
    this.media = null;
    this.stopVideo();
    if (this.visualizer) await this.visualizer.stop?.().catch?.(() => {}); // one camera: the visualizer comes back after
    const video = await this.conn.playVideo(url);
    this.video = video;
    this.offset = 0;
    this.startedAt = Date.now();
    this.paused = false;
    video.ended?.().then(() => {
      if (gen === this.gen) {
        this.video = null;
        this.playNext();
      }
    }).catch(() => {});
    if (cfg.announce !== false) await this.announce();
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
    if (this.current && !this.paused && !this.current.live && !this.video) void this.restartAt(this.position);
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
    this.stopVideo();
    this.conn?.stop?.();
    this.media?.cleanup?.();
    this.media = null;
    this.idleSince = Date.now();
  }

  // -- visualizer ------------------------------------------------------------------------------

  canVisualize() {
    return typeof this.conn?.startVisualizer === "function";
  }

  get visualizer() {
    return this.conn?.currentVisualizer ?? null;
  }

  /** Turn the visualizer on. Returns why it can't, or null. */
  async showVisualizer() {
    this.visual = true;
    if (!this.canVisualize()) return "this Vector SDK has no visualizer; update vector-sdk-js";
    if (this.visualizer || this.video) return null; // a video has the camera; the visualizer follows it
    let v;
    try {
      v = await this.conn.startVisualizer({ preset: this.preset || undefined });
    } catch (e) {
      if (!this.preset) return e?.message ?? String(e);
      this.preset = ""; // a bad preset name: start with the first look
      try {
        v = await this.conn.startVisualizer();
      } catch (e2) {
        console.log("media: couldn't start the visualizer:", e2?.message ?? e2);
        return e2?.message ?? String(e2);
      }
    }
    this.preset = v.preset;
    return null;
  }

  async hideVisualizer() {
    this.visual = false;
    await this.visualizer?.stop?.().catch?.(() => {});
  }

  /** `next`, `previous` or a look's name or number. Remembered while the visualizer is off. Throws on an unknown one. */
  async changePreset(how) {
    const names = await presets(this.cog.bot.client);
    const v = this.visualizer;
    if (how === "next" || how === "previous") {
      if (v) return (this.preset = how === "next" ? await v.nextPreset() : await v.previousPreset());
      const i = names.indexOf(this.preset);
      if (names.length) this.preset = names[(i + (how === "next" ? 1 : -1) + names.length) % names.length];
      return this.preset;
    }
    if (/^\d+$/.test(how) && Number(how) >= 1 && Number(how) <= names.length) how = names[Number(how) - 1];
    const low = how.toLowerCase();
    const match = names.find((n) => n.toLowerCase() === low) ?? names.find((n) => n.toLowerCase().includes(low));
    if (!match) throw new RangeError(how);
    this.preset = v ? await v.setPreset(match) : match;
    return this.preset;
  }

  async leave() {
    await this.hideVisualizer();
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
    return { position: this.position, paused: this.paused, volume: this.volume, loop: this.queue.loop, filter: this.filter, upNext: this.queue.length, queueSeconds: this.queue.totalSeconds(), nextTitle: next, visualizer: this.visualizer ? this.preset : "" };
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
      console.log("media: couldn't post now playing:", e?.message ?? e);
      return null;
    }
    this.npMessage = msg;
    if (this.cog.cfg.controls !== false) {
      for (const emoji of Object.keys(CONTROLS)) {
        if (VISUALIZER_CONTROLS.includes(emoji) && !this.canVisualize()) continue;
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
