// kitsune/video.rs: her talking video. Sprites composited on a dark red-glow backdrop, a mouth and blink track from
// the voice's loudness, timed subtitles, and one ffmpeg pass that muxes the voice and burns the subtitles in.
// Rust uses the `image` crate; here sharp does the compositing and ffmpeg does the encoding.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MOODS = ["happy", "mad", "neutral", "sad", "shy"];
export const FRAMES = ["open_closed", "open_talk", "blink_closed", "blink_talk"];
/** Neku's frame rate, and the smooth lip-sync's. */
export const FPS = 16;
export const SMOOTH_FPS = 24;
export const SAMPLE_RATE = 22050;
const LOOP = 32;
const BLINK_AT = [24, 25, 26];

/** libass style for the burned-in subtitles (sizes scale with the video). */
export const SUBTITLE_STYLE =
  "FontName=DejaVu Sans,FontSize=17,Bold=0,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000," +
  "BackColour=&H80000000,BorderStyle=1,Outline=2,Shadow=1,Alignment=2,MarginV=16";

/** Whether a program is on the PATH. */
export function which(name) {
  return String(process.env.PATH ?? "")
    .split(":")
    .filter(Boolean)
    .some((dir) => {
      try {
        return statSync(join(dir, name)).isFile();
      } catch {
        return false;
      }
    });
}

async function sharpLib() {
  try {
    return (await import("sharp")).default;
  } catch {
    throw new Error("the picture library (sharp) isn't installed");
  }
}

const tail = (s, n) => [...String(s ?? "")].slice(-n).join("");

/** A dark backdrop with a soft red glow behind her (her colours). */
export async function backdrop(size) {
  const s = size;
  const [x0, y0, x1, y1] = [-s * 0.2, s * 0.05, s * 1.2, s * 1.3];
  const [cx, cy, rx, ry] = [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2];
  const mask = Buffer.alloc(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const dy = (y + 0.5 - cy) / ry;
      mask[y * size + x] = dx * dx + dy * dy <= 1 ? 150 : 0;
    }
  }
  const sh = await sharpLib();
  const glow = await sh(mask, { raw: { width: size, height: size, channels: 1 } })
    .blur(Math.max(1, Math.floor(size / 5)))
    .raw()
    .toBuffer();
  const bg = [18, 16, 22];
  const red = [120, 22, 34];
  const out = Buffer.alloc(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    const a = glow[i] / 255;
    for (let k = 0; k < 3; k++) out[i * 3 + k] = Math.round(red[k] * a + bg[k] * (1 - a));
  }
  return out;
}

/** Square crop on the head and shoulders of a portrait sprite, composited on the backdrop at the video size. */
export class Bank {
  constructor(dir, size) {
    this.dir = dir;
    this.size = size - (size % 2);
    this.sets = new Map();
  }

  /** The four frames of a mood (raw RGB), by name. A mood without sprites borrows neutral's. */
  async frames(mood) {
    if (this.sets.has(mood)) return this.sets.get(mood);
    const folder = join(this.dir, mood);
    if (!existsSync(folder)) {
      if (mood === "neutral") throw new Error(`no sprites in ${this.dir}`);
      return this.frames("neutral");
    }
    const sh = await sharpLib();
    const bg = await backdrop(this.size);
    const out = new Map();
    for (const name of FRAMES) {
      const file = ["png", "webp"].map((ext) => join(folder, `${name}.${ext}`)).find((p) => existsSync(p));
      if (!file) throw new Error(`${join(folder, `${name}.png`)} is missing`);
      const meta = await sh(file).metadata();
      const side = Math.min(meta.width, meta.height);
      const top = Math.min(Math.round(meta.height * 0.02), meta.height - side);
      const sprite = await sh(file)
        .ensureAlpha()
        .extract({ left: Math.floor((meta.width - side) / 2), top, width: side, height: side })
        .resize(this.size, this.size, { fit: "fill" })
        .png()
        .toBuffer();
      const frame = await sh(bg, { raw: { width: this.size, height: this.size, channels: 3 } })
        .composite([{ input: sprite, blend: "over" }])
        .raw()
        .toBuffer();
      out.set(name, frame);
    }
    this.sets.set(mood, out);
    return out;
  }

  async stillPng(mood) {
    const frames = await this.frames(mood);
    const sh = await sharpLib();
    return sh(frames.get("open_closed"), { raw: { width: this.size, height: this.size, channels: 3 } }).png().toBuffer();
  }
}

// -- lip-sync ------------------------------------------------------------------------------------------------

/** RMS loudness per video frame. */
export function frameRms(y, fps) {
  const fs = Math.floor(SAMPLE_RATE / fps);
  const n = Math.max(1, Math.ceil(y.length / fs));
  const out = [];
  for (let i = 0; i < n; i++) {
    const part = y.slice(Math.min(i * fs, y.length), Math.min((i + 1) * fs, y.length));
    out.push(Math.sqrt(part.reduce((sum, v) => sum + v * v, 0) / fs));
  }
  return out;
}

/** numpy's `percentile` (linear). */
function percentile(values, q) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const at = (q / 100) * (s.length - 1);
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return s[lo] + (s[hi] - s[lo]) * (at - lo);
}

const peak = (rms) => (rms.some((v) => v !== 0) ? percentile(rms, 90) : 0);

/** The default lip-sync: open where the voice is loud, held two frames, closing one frame in seven. */
export function mouthTrack(y, fps) {
  const rms = frameRms(y, fps);
  return mouthFrom(rms, peak(rms));
}

export function mouthFrom(rms, peakValue) {
  const hold = 2;
  const flapEvery = 7;
  const limit = Math.max(0.003, peakValue * 0.35);
  const out = [];
  let run = 0;
  for (const v of rms) {
    let want = v > limit;
    if (out.length && want !== out[out.length - 1] && run < hold) want = out[out.length - 1];
    run = out.length && out[out.length - 1] === want ? run + 1 : 1;
    out.push(want);
  }
  let openRun = 0;
  for (let i = 0; i < out.length; i++) {
    openRun = out[i] ? openRun + 1 : 0;
    if (openRun > 0 && openRun % flapEvery === 0) out[i] = false;
  }
  return out;
}

/** Random blinks: three frames shut every 2.5 to 5 seconds. */
export function blinkTrack(frames, fps, rng = Math.random) {
  const out = new Array(frames).fill(false);
  let t = Math.floor((1 + rng() * 1.5) * fps);
  while (t < frames) {
    for (let i = t; i < Math.min(t + 3, frames); i++) out[i] = true;
    t += Math.floor((2.5 + rng() * 2.5) * fps);
  }
  return out;
}

/** Neku's volume class per 1/16 s (0 closed, 1 half, 2 open), median-smoothed. */
export function audioAnalysis(y) {
  const rms = frameRms(y, FPS);
  const p = peak(rms);
  const t1 = Math.max(0.003, p * 0.3);
  const t2 = Math.max(0.003 * 1.25, p * 0.6);
  const c = rms.map((v) => (v < t1 ? 0 : v < t2 ? 1 : 2));
  if (c.length < 3) return c;
  return c.map((_, i) => [c[i - 1] ?? c[i], c[i], c[i + 1] ?? c[i]].sort((a, b) => a - b)[1]);
}

/** The frame list and fps for a voice track, by lip-sync style. */
export async function framesFor(bank, y, mood, lipsync) {
  const frames = await bank.frames(mood);
  const pick = (name) => frames.get(name);
  if (lipsync === "neku") {
    const list = audioAnalysis(y).map((a, i) =>
      pick(`${BLINK_AT.includes(i % LOOP) ? "blink" : "open"}_${a === 0 ? "closed" : "talk"}`),
    );
    return [list, FPS];
  }
  const mouth = mouthTrack(y, SMOOTH_FPS);
  const blinks = blinkTrack(mouth.length, SMOOTH_FPS);
  const list = mouth.map((m, i) => pick(`${blinks[i] ? "blink" : "open"}_${m ? "talk" : "closed"}`));
  return [list, SMOOTH_FPS];
}

// -- subtitles ------------------------------------------------------------------------------------------------

/** `HH:MM:SS,mmm` from microseconds. */
export function srtTime(us) {
  const secs = Math.floor(us / 1_000_000);
  return `${String(Math.floor(secs / 3600)).padStart(2, "0")}:${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")},${String(Math.floor((us % 1_000_000) / 1000)).padStart(3, "0")}`;
}

export function srtText(entries) {
  return entries.map(([a, b, text], i) => `${i + 1}\n${srtTime(a)} --> ${srtTime(b)}\n${text}\n\n`).join("");
}

/** Quote a path for ffmpeg's `subtitles=` filter. */
export function escapeFilterPath(p) {
  return String(p).replaceAll("\\", "\\\\").replaceAll(":", "\\:").replaceAll("'", "\\'");
}

function run(name, args, input = null) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(name, args, { stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    } catch {
      resolve({ ok: false, error: `${name} is not installed` });
      return;
    }
    const out = [];
    const err = [];
    child.stdout.on("data", (b) => out.push(b));
    child.stderr.on("data", (b) => err.push(b));
    child.on("error", (e) => resolve({ ok: false, error: e.code === "ENOENT" ? `${name} is not installed` : `${name} failed: ${e.message}` }));
    child.on("close", (code) => {
      const stderr = Buffer.concat(err).toString("utf8");
      if (code !== 0) resolve({ ok: false, error: `${name} failed: ${tail(stderr, 400)}` });
      else resolve({ ok: true, stdout: Buffer.concat(out), stderr });
    });
    if (input) {
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }
  });
}

export async function duration(path) {
  const r = await run("ffprobe", ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", path]);
  if (!r.ok) throw new Error(`ffprobe couldn't read ${path}: ${r.error}`);
  let v;
  try {
    v = JSON.parse(r.stdout.toString("utf8"));
  } catch {
    throw new Error(`ffprobe couldn't read ${path}: no duration`);
  }
  const d = Number(v?.format?.duration);
  if (!Number.isFinite(d)) throw new Error(`ffprobe couldn't read ${path}: no duration`);
  return d;
}

/** One file per spoken line, timed with ffprobe into subtitles, joined into `out`. */
export async function merge(segments, out, srt, dir) {
  const paths = [];
  const entries = [];
  let at = 0;
  for (const [i, [text, audio]] of segments.entries()) {
    const p = join(dir, `segment_${i}.mp3`);
    writeFileSync(p, audio);
    const end = at + Math.round((await duration(p)) * 1e6);
    entries.push([at, end, text]);
    at = end;
    paths.push(p);
  }
  if (paths.length === 1) {
    const r = await run("ffmpeg", ["-v", "error", "-y", "-i", paths[0], out]);
    if (!r.ok) throw new Error(r.error);
  } else if (which("sox")) {
    const r = await run("sox", [...paths, out]);
    if (!r.ok) throw new Error(r.error);
  } else {
    const graph = paths.map((_, i) => `[${i}:a]`).join("") + `concat=n=${paths.length}:v=0:a=1[a]`;
    const r = await run("ffmpeg", ["-v", "error", "-y", ...paths.flatMap((p) => ["-i", p]), "-filter_complex", graph, "-map", "[a]", out]);
    if (!r.ok) throw new Error(r.error);
  }
  writeFileSync(srt, srtText(entries));
}

/** Any audio ffmpeg understands, as mono samples at 22050 Hz. */
export async function loadAudio(path) {
  const r = await run("ffmpeg", ["-v", "error", "-i", path, "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "pipe:1"]);
  if (!r.ok) throw new Error(`couldn't decode audio: ${r.error}`);
  const raw = r.stdout;
  const out = new Array(Math.floor(raw.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = raw.readInt16LE(i * 2) / 32768;
  return out;
}

/** Frames piped in, the voice muxed, the subtitles burned: one encode. */
export async function encode(frames, size, fps, audio, out, srt = null) {
  const args = [
    "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${size}x${size}`,
    "-r", String(fps), "-i", "pipe:0", "-i", audio, "-map", "0:v:0", "-map", "1:a:0",
  ];
  if (srt) args.push("-vf", `subtitles='${escapeFilterPath(srt)}':force_style='${SUBTITLE_STYLE}'`);
  args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-shortest", "-movflags", "+faststart", out);
  const child = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
  const err = [];
  child.stderr.on("data", (b) => err.push(b));
  let missing = false;
  child.on("error", (e) => {
    missing = e.code === "ENOENT";
  });
  // one frame at a time, with backpressure, so a long clip doesn't sit in memory twice
  for (const frame of frames) {
    if (!child.stdin.write(frame)) await new Promise((resolve) => child.stdin.once("drain", resolve));
  }
  child.stdin.end();
  const code = await new Promise((resolve) => child.on("close", resolve));
  if (missing) throw new Error("ffmpeg is not installed");
  if (code !== 0) throw new Error(`ffmpeg failed: ${tail(Buffer.concat(err).toString("utf8"), 400)}`);
}

/** Spoken lines in, the finished MP4 out. */
export async function avatarVideo(bank, segments, mood, lipsync, subtitles) {
  if (!segments.length) throw new Error("nothing to say");
  const dir = join(tmpdir(), `kitsune-${process.pid}-${Math.floor(Math.random() * 1e12)}`);
  mkdirSync(dir, { recursive: true });
  try {
    const merged = join(dir, "merged.wav");
    const srt = join(dir, "subs.srt");
    const out = join(dir, "kitsune.mp4");
    await merge(segments, merged, srt, dir);
    const [frames, fps] = await framesFor(bank, await loadAudio(merged), mood, lipsync);
    if (!frames.length) throw new Error("nothing to say");
    await encode(frames, bank.size, fps, merged, out, subtitles ? srt : null);
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
