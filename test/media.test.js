import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./fake.js";
import { Queue, Track, LOOP_MODES, clock, parseTime } from "../src/modules/media/queue.js";
import { sources } from "../src/modules/media/sources.js";

const originals = { search: sources.search, streamUrl: sources.streamUrl, renderWav: sources.renderWav };
const song = (title, url = `https://example.com/${title}`, requester = "npub1nobody") => new Track({ title, url, duration: 180, uploader: "Uploader", requester, requesterName: "alice" });

function stubSources(tracks = [song("Song")]) {
  sources.search = async (query, { limit = 1 } = {}) => {
    const word = String(query).toLowerCase();
    const found = tracks.filter((t) => t.title.toLowerCase().includes(word));
    return (found.length ? found : tracks).slice(0, limit);
  };
  sources.streamUrl = async () => "https://cdn.example.com/audio";
  sources.renderWav = async () => ({ path: "/tmp/vectiq-media-test.wav", cleanup() {} });
}

async function started(extra = "") {
  const t = setup(`modules:\n  media: true\nmedia:\n  dj_role: DJ\n${extra}`);
  t.bot.module("media").ported = true;
  await t.bot.applySettings();
  return t;
}

/** A voice channel with `ids` in it and a connection the SDK would hand back. */
function addVoice(t, ids) {
  const played = [];
  const conn = {
    channel: null,
    played,
    bitrates: [],
    setBitrate: async (k) => (conn.bitrates.push(k), k),
    play: async (p) => played.push(p),
    finished: () => new Promise(() => {}),
    stop() {},
    disconnect: async () => {},
  };
  const vc = {
    id: "vc1",
    name: "Voice",
    guild: t.guild,
    isVoiceBased: () => true,
    fetchVoiceMembers: async () => ids.map((id) => ({ id })),
    join: async () => conn,
    send: t.channel.send,
  };
  conn.channel = vc;
  t.guild.channels.cache.set(vc.id, vc);
  return { vc, conn, played };
}

const playerOf = (t) => t.bot.loaded.get("media").state.players.guild1;

test("media: the queue's rules match the Python bot", () => {
  const q = new Queue(3);
  const a = song("a"), b = song("b"), c = song("c"), d = song("d");
  assert.equal(q.add([a, b, c, d]), 3, "the queue is capped");
  assert.deepEqual(q.tracks.map((t) => t.title), ["a", "b", "c"]);
  assert.equal(q.add([d], { front: true }), 0);
  q.remove(3);
  assert.equal(q.add([d], { front: true }), 1);
  assert.deepEqual(q.tracks.map((t) => t.title), ["d", "a", "b"]);
  assert.equal(q.current, null);
  assert.equal(q.advance().title, "d");
  q.loop = "track";
  assert.equal(q.advance().title, "d", "track loop repeats");
  assert.equal(q.advance({ skipped: true }).title, "a", "a skip still advances");
  q.loop = "queue";
  assert.equal(q.advance().title, "b");
  assert.deepEqual(q.tracks.map((t) => t.title), ["a"], "queue loop puts the played song back at the end");
  assert.equal(q.back().title, "a", "back goes to the last song played");
  assert.equal(q.removeBy("npub1nobody"), 3);
  const q2 = new Queue(10);
  q2.add([a, b, a]);
  assert.equal(q2.dedupe(), 1, "the same link twice is a duplicate");
  assert.equal(q2.totalSeconds(), 360);
  assert.deepEqual(q2.page(1).map(([n]) => n), [1, 2]);
  assert.deepEqual(LOOP_MODES, ["off", "track", "queue"]);
});

test("media: clock and parse_time", () => {
  assert.equal(clock(0), "0:00");
  assert.equal(clock(90), "1:30");
  assert.equal(clock(3723), "1:02:03");
  assert.equal(parseTime("90"), 90);
  assert.equal(parseTime("1:30"), 90);
  assert.equal(parseTime("1:02:03"), 3723);
  assert.equal(parseTime("1m30s"), 90);
  assert.throws(() => parseTime("1:xx"));
});

test("media: the commands when nothing is playing", async () => {
  const t = await started();
  assert.deepEqual(await t.say("alice", "!play"), ["What should I play? `play <song name or link>`. Mini games are `game <name>`."]);
  assert.deepEqual(await t.say("alice", "!play song"), ["❌ Join a voice channel first."]);
  assert.deepEqual(await t.say("alice", "!queue"), ["The queue is empty."]);
  assert.deepEqual(await t.say("alice", "!np"), ["Nothing is playing."]);
  assert.deepEqual(await t.say("alice", "!pause"), ["❌ I'm not playing anything. Start with `play <song or link>`."]);
  assert.deepEqual(await t.say("alice", "!loop queue"), ["❌ I'm not playing anything. Start with `play <song or link>`."]);
  const filters = (await t.say("alice", "!filter"))[0];
  assert.match(filters, /^Filters: `bassboost`, .*, `mono`, `off`$/);
  assert.deepEqual(await t.say("alice", "!volume 10"), ["❌ I'm not playing anything. Start with `play <song or link>`."]);
});

test("media: play, announce with buttons, queue, volume, seek and filters", async () => {
  const t = await started();
  addVoice(t, [t.people.alice.id]);
  stubSources([song("First")]);
  try {
    const out = (await t.say("alice", "!play First")).join("\n");
    assert.match(out, /🎶 \*\*First\*\* `3:00` · added by alice/);
    assert.match(out, /🔊 80%/);
    const p = playerOf(t);
    assert.equal(p.current.title, "First");
    assert.equal(p.conn.played.length, 1);
    assert.deepEqual(p.conn.bitrates, [128], "music plays at the configured bitrate (default 128)");
    assert.ok(p.npMessage, "the now-playing message is remembered for the buttons");
    assert.deepEqual(t.reacts, ["⏯", "⏭", "⏹", "🔁", "🔀", "📜"]);

    const q = (await t.say("alice", "!queue")).join("\n");
    assert.match(q, /\*\*Now:\*\* First `0:00\/3:00`/);

    // alice has the DJ role now
    t.guild.roles.cache.set("r-dj", { id: "r-dj", name: "DJ" });
    t.people.alice.roles.cache.set("r-dj", { id: "r-dj", name: "DJ" });
    assert.deepEqual(await t.say("alice", "!volume 60"), ["🔊 60%"], "volume restarts at the position and confirms");
    assert.deepEqual(await t.say("alice", "!volume 999"), ["❌ Pick 0 to 150."]);
    assert.deepEqual(await t.say("alice", "!seek 1:30"), ["⏩ 1:30"]);
    assert.deepEqual(await t.say("alice", "!seek 2:00:00"), ["❌ The song is only 3:00 long."]);
    assert.deepEqual(await t.say("alice", "!filter nightcore"), ["🎛️ Filter: **nightcore**"]);
    assert.deepEqual(await t.say("alice", "!filter nonsense"), ["❌ Unknown filter. Try: bassboost, nightcore, vaporwave, slowed, speed, 8d, karaoke, treble, soft, loud, mono"]);
    assert.deepEqual(await t.say("alice", "!filter off"), ["🎛️ Filter: **off**"]);
    assert.deepEqual(await t.say("alice", "!loop queue"), ["🔁 Loop: **queue**"]);
    assert.deepEqual(await t.say("alice", "!247"), ["🌙 24/7 mode is **on**."]);
  } finally {
    Object.assign(sources, originals);
  }
});

test("media: DJ checks and the skip vote", async () => {
  const t = await started("  vote_skip_ratio: 1.0\n");
  addVoice(t, [t.people.alice.id, t.people.mod.id]);
  stubSources([song("One"), song("Two"), song("Three"), song("Four")]);
  try {
    await t.say("alice", "!play One");
    await t.say("alice", "!play Two");
    const p = playerOf(t);
    assert.equal(p.current.title, "One");
    assert.equal(p.queue.length, 1);

    // neither is a DJ and neither added the song: votes, not instant skips
    assert.deepEqual(await t.say("mod", "!forceskip"), ["❌ Only DJs can do that (the **DJ** role, or staff)."]);
    assert.deepEqual(await t.say("mod", "!skip"), ["🗳️ Skip vote 1/2."]);
    assert.match((await t.say("alice", "!skip")).join("\n"), /⏭️ Vote passed, skipped \*\*One\*\*\./);
    assert.equal(p.current.title, "Two");

    // whoever added the song skips at once
    await t.say("alice", "!play Three");
    p.current.requester = String(t.people.alice.id);
    assert.match((await t.say("alice", "!skip")).join("\n"), /⏭️ Skipped \*\*Two\*\*\./);
    assert.equal(p.current.title, "Three");

    // the buttons work too
    await t.say("alice", "!play Four");
    t.guild.roles.cache.set("r-dj", { id: "r-dj", name: "DJ" });
    t.people.alice.roles.cache.set("r-dj", { id: "r-dj", name: "DJ" });
    await t.react("alice", p.npMessage.id, "⏭");
    const after = t.sent.at(-1);
    const asText = typeof after === "string" ? after : after.content ?? JSON.stringify(after);
    assert.match(asText, /⏭️ alice skipped \*\*Three\*\*\./);
    assert.equal(p.current.title, "Four");
  } finally {
    Object.assign(sources, originals);
  }
});

test("media: search asks for a number and queues what you pick", async () => {
  const t = await started();
  addVoice(t, [t.people.alice.id]);
  stubSources([song("Alpha"), song("Beta")]);
  try {
    const list = (await t.say("alice", "!search letters")).join("\n");
    assert.match(list, /Pick a track/);
    assert.match(list, /`1\.` \*\*Alpha\*\* `3:00` · Uploader/);
    assert.match(list, /`2\.` \*\*Beta\*\*/);
    const picked = (await t.say("alice", "2")).join("\n");
    assert.match(picked, /🎶 \*\*Beta\*\*/);
    assert.equal(playerOf(t).current.title, "Beta");
  } finally {
    Object.assign(sources, originals);
  }
});

test("media: media only works inside a community", async () => {
  const t = await started();
  const dmSent = [];
  const dm = { id: "dm1", send: async (p) => (dmSent.push(p), { react: async () => {} }) };
  await t.bot.onMessage({ content: "!play x", author: t.people.alice.user, member: null, guild: null, channel: dm });
  const last = dmSent.at(-1);
  assert.match(String(last?.content ?? last), /Media only works inside a community\./);
});

test("media: the visualizer is optional, with a command and buttons", async () => {
  const { looks } = await import("../src/modules/media/player.js");
  const NAMES = ["Neon Bloom", "Ember", "Sunrise"];
  const savedPresets = looks.presets;
  looks.presets = async () => NAMES;
  const t = await started();
  const { conn } = addVoice(t, [t.people.alice.id]);
  let viz = null;
  conn.startVisualizer = async ({ preset } = {}) => {
    if (preset !== undefined && !NAMES.includes(preset)) throw new Error("no such preset");
    viz = {
      preset: preset ?? NAMES[0],
      async setPreset(n) { return (this.preset = n); },
      async nextPreset() { return (this.preset = NAMES[(NAMES.indexOf(this.preset) + 1) % NAMES.length]); },
      async previousPreset() { return (this.preset = NAMES[(NAMES.indexOf(this.preset) + NAMES.length - 1) % NAMES.length]); },
      async stop() { viz = null; },
    };
    return viz;
  };
  Object.defineProperty(conn, "currentVisualizer", { get: () => viz });
  stubSources([song("First")]);
  try {
    await t.say("alice", "!play First");
    assert.equal(viz, null, "off unless asked for");
    assert.deepEqual(t.reacts, ["⏯", "⏭", "⏹", "🔁", "🔀", "📜", "🌈", "🎨"], "visualizer buttons when the SDK can draw one");
    assert.deepEqual(await t.say("alice", "!visualizer"), ["🌈 The visualizer is off. Turn it on with `visualizer on`."]);
    assert.deepEqual(await t.say("alice", "!visualizer on"), ["🌈 Visualizer on: **Neon Bloom**. Turn on video in the call to watch."]);
    assert.deepEqual(await t.say("alice", "!visualizer next"), ["🎨 Look: **Ember**"]);
    assert.deepEqual(await t.say("alice", "!visualizer 3"), ["🎨 Look: **Sunrise**"]);
    assert.deepEqual(await t.say("alice", "!visualizer disco"), ["❌ I don't know that look. `visualizer list` shows them."]);
    assert.match((await t.say("alice", "!visualizer list")).join("\n"), /`2\.` Ember/);
    assert.match(playerOf(t).nowText(), /🌈 Sunrise/);
    assert.deepEqual(await t.say("alice", "!visualizer off"), ["🌈 Visualizer off."]);
    assert.equal(viz, null);
    assert.deepEqual(await t.say("alice", "!visualizer previous"), ["🎨 Look: **Ember** (when the visualizer is on)"]);
    await t.say("alice", "!visualizer on");
    assert.equal(viz.preset, "Ember", "the look chosen while off is used");
  } finally {
    Object.assign(sources, originals);
    looks.presets = savedPresets;
  }
});

test("media: media.visualizer starts it with the first song", async () => {
  const t = await started("  visualizer: true\n  visualizer_preset: Ember\n");
  const { conn } = addVoice(t, [t.people.alice.id]);
  const started_ = [];
  conn.startVisualizer = async (o) => (started_.push(o), { preset: o?.preset ?? "Neon Bloom" });
  stubSources([song("First")]);
  try {
    await t.say("alice", "!play First");
    assert.deepEqual(started_, [{ preset: "Ember" }]);
  } finally {
    Object.assign(sources, originals);
  }
});

test("media: Bot TV plays video links as the camera, and !watch forces video", async () => {
  const { hasVideo, videoFormat } = await import("../src/modules/media/sources.js");
  assert.ok(hasVideo({ vcodec: "avc1" }));
  assert.ok(!hasVideo({ formats: [{ vcodec: "none" }] }));
  assert.ok(!hasVideo({ _type: "url", ie_key: "Youtube", id: "x" }), "flat search hits stay sound only");
  assert.match(videoFormat(480), /height<=480/);

  const t = await started();
  const { conn } = addVoice(t, [t.people.alice.id]);
  const videos = [];
  conn.playVideo = async (url) => {
    let done;
    const v = { url, finished: new Promise((r) => (done = r)), stopped: false, end: () => done(), async ended() { await this.finished; }, async stop() { this.stopped = true; done(); } };
    videos.push(v);
    return v;
  };
  const savedVideoUrl = sources.videoUrl;
  sources.videoUrl = async (track) => `https://cdn/${track.title}.mp4`;
  stubSources([song("Clip"), song("Tune")]);
  try {
    // a link with a picture plays as video
    sources.search = async () => [new Track({ title: "Clip", url: "https://x/clip", duration: 60, video: true })];
    const out = (await t.say("alice", "!play https://x/clip")).join("\n");
    assert.match(out, /📺 \*\*Clip\*\*/);
    assert.equal(videos.length, 1);
    assert.equal(videos[0].url, "https://cdn/Clip.mp4");
    assert.equal(conn.played.length, 0, "no separate audio for a video");
    assert.deepEqual(await t.say("alice", "!pause"), ["❌ Videos can't pause. `skip` or `stop` instead."]);
    assert.deepEqual(await t.say("alice", "!seek 0:30"), ["❌ Videos play from the start; `replay` starts this one again."]);
    // !watch makes a search hit play as video
    sources.search = async () => [new Track({ title: "Tune", url: "https://x/tune", duration: 60 })];
    await t.say("alice", "!watch tune");
    videos[0].end();
    for (let i = 0; i < 50 && videos.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(videos.length, 2, "the next video starts when one ends");
    assert.equal(playerOf(t).current.title, "Tune");
  } finally {
    Object.assign(sources, originals);
    sources.videoUrl = savedVideoUrl;
  }
});

test("media: media.video false keeps everything to sound", async () => {
  const t = await started("  video: false\n");
  const { conn } = addVoice(t, [t.people.alice.id]);
  conn.playVideo = async () => assert.fail("no video");
  stubSources();
  try {
    sources.search = async () => [new Track({ title: "Clip", url: "https://x/clip", duration: 60, video: true })];
    await t.say("alice", "!play https://x/clip");
    assert.equal(conn.played.length, 1);
    assert.match((await t.say("alice", "!watch x")).join("\n"), /Video is off here/);
  } finally {
    Object.assign(sources, originals);
  }
});
