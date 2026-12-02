// vectoria/video.rs: her voice (SAM), the lip-synced sprite, the VHS pass and C64 subtitles. `!vectoria` renders
// one short MP4 here; `!vec` stays text. The heavy bits are sharp (frames) and ffmpeg (style, encode).
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { duration, loadAudio, frameRms, mouthFrom, blinkTrack, srtText, escapeFilterPath } from "../kitsune/video.js";
import { breakLines, punctSplit } from "../kitsune/text.js";

export const SAM_REPO = "https://github.com/s-macke/SAM";
export const FPS = 24;
const AUDIO_KBPS = 40; // SAM is 22 kHz mono: it needs very little
export const canRender = true;

/** libass style for the burned-in subtitles: pale phosphor green on a black outline, like a C64 screen. */
export const SUBTITLE_STYLE =
  "FontName=Press Start 2P,FontSize=12,Bold=0,PrimaryColour=&H00C8FFD2,OutlineColour=&H00000000," +
  "BackColour=&H80000000,BorderStyle=1,Outline=1.2,Shadow=0,Alignment=2,MarginV=12,Spacing=0.3";

const asset = (name) => readFileSync(new URL(`./assets/${name}`, import.meta.url));
const SPRITES = {
  open_closed: asset("open_closed.webp"),
  open_talk: asset("open_talk.webp"),
  blink_closed: asset("blink_closed.webp"),
  blink_talk: asset("blink_talk.webp"),
};
const FONT = asset("PressStart2P-Regular.ttf");
const OFL = asset("OFL.txt");

const executable = (p) => {
  try {
    return statSync(p).isFile() && (statSync(p).mode & 0o111) !== 0;
  } catch {
    return false;
  }
};

/** Is prog on the PATH (and executable)? */
export function which(prog) {
  for (const dir of String(process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir, prog);
    if (executable(p)) return p;
  }
  return null;
}

export const samHome = (dataDir) => join(dataDir, "vectoria", "SAM");

/** The SAM binary: the configured path, the one built in the data folder, `$SAM_BIN`, or `sam` on the PATH. */
export function findSam(configured, dataDir) {
  const built = join(samHome(dataDir), "sam");
  const env = String(process.env.SAM_BIN ?? "");
  for (const c of [configured, built, env]) if (c && executable(c)) return c;
  return which("sam");
}

/** Why videos can't be made here, or "" when the pieces are there. */
export function ready(sam) {
  if (!which("ffmpeg") || !which("ffprobe")) return "ffmpeg isn't installed on the bot's computer";
  if (!sam) return "her voice (SAM) isn't built yet";
  if (!canRender) return "this bot doesn't render videos yet";
  return "";
}

const ABBREV = /(?:\b(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|st|no|approx)\.|\b[A-Za-z]\.)$/i;

/** Sentences, one thought per line: a line break always ends one. "e.g.", "Mr." and the like don't. */
export function sentences(text) {
  const out = [];
  for (const line of String(text).trim().split("\n").filter((l) => l !== "")) {
    const parts = [];
    for (const piece of punctSplit(line)) {
      if (parts.length && ABBREV.test(parts[parts.length - 1])) {
        parts[parts.length - 1] += ` ${piece}`;
      } else if (piece.trim()) {
        parts.push(piece.trim());
      }
    }
    out.push(...parts);
  }
  return out;
}

/** Short enough for a short video: the first sentences, within maxChars. */
export function trimSpoken(text, maxSentences, maxChars) {
  const out = [];
  let used = 0;
  for (const s of sentences(text)) {
    const n = [...s].length;
    if (out.length >= maxSentences || (out.length && used + n > maxChars)) break;
    out.push(s);
    used += n + 1;
  }
  let spoken = out.length ? out.join(" ") : String(text).trim();
  if ([...spoken].length > maxChars) {
    const head = [...spoken].slice(0, maxChars).join("");
    const at = Math.max(head.lastIndexOf(", "), head.lastIndexOf(" "));
    const cutAt = at > maxChars / 3 ? at : maxChars;
    spoken = [...spoken].slice(0, cutAt).join("").replace(/[ ,;:]+$/, "") + ".";
  }
  return spoken;
}

// -- what SAM can say ------------------------------------------------------------------------------------------

const SAY_RULES = [
  [/```.*?```/gs, " "],
  [/https?:\/\/\S+/g, "link"],
  [/`+/g, ""],
  [/[*_#>~|]+/g, ""],
  [/\bwebxdc\b/gi, "web ex dee cee"],
  [/\bxdc\b/gi, "ex dee cee"],
  [/\bnpub\b/gi, "en pub"],
  [/\bnsec\b/gi, "en sec"],
  [/\bsdk\b/gi, "ess dee kay"],
  [/\bapi\b/gi, "ay pee eye"],
  [/\bjs\b/gi, "jay ess"],
  [/\bnostr\b/gi, "nostur"],
  [/&/g, " and "],
  [/@/g, " at "],
  [/%/g, " percent "],
  [/\+/g, " plus "],
  [/=+/g, " equals "],
  [/[/\\]/g, " "],
  [/[‘’]/g, "'"],
  [/[“”]/g, '"'],
  [/[–—]/g, ", "],
  [/…/g, "..."],
];

/** SAM reads plain ASCII only, 250 characters at most. */
export function sayable(text) {
  const limit = 250;
  let t = String(text);
  for (const [re, rep] of SAY_RULES) t = t.replace(re, rep);
  t = [...t].filter((c) => /[\x20-\x7e]/.test(c)).map((c) => (/[A-Za-z0-9 .,?!'\-:;]/.test(c) ? c : " ")).join("");
  t = t.split(/\s+/).filter(Boolean).join(" ");
  if (t.length > limit) {
    const head = t.slice(0, limit);
    const at = Math.max(head.lastIndexOf(". "), head.lastIndexOf(", "), head.lastIndexOf(" "));
    const cutAt = at > limit / 3 ? at : limit;
    t = t.slice(0, cutAt).replace(/[ ,;:]+$/, "");
  }
  return t;
}

// -- the voice: SAM --------------------------------------------------------------------------------------------

function run(cmd, args, timeout) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: timeout * 1000 });
  if (r.error) throw new Error(`${cmd} is not installed`);
  if (r.status !== 0) throw new Error(`${cmd} failed: ${String(r.stderr ?? "").slice(-400)}`);
  return r.stdout;
}

const tail = (s, n) => [...String(s ?? "")].slice(-n).join("");

/** Run a command, optionally feeding stdin, with a limit. Resolves with stdout bytes. */
function runAsync(cmd, args, input = null, timeout = 300) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    } catch {
      reject(new Error(`${cmd} is not installed`));
      return;
    }
    const out = [];
    const err = [];
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill("SIGKILL");
      reject(new Error(`${cmd} took too long`));
    }, timeout * 1000);
    child.on("error", (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error(e.code === "ENOENT" ? `${cmd} is not installed` : `${cmd} failed: ${e.message}`));
    });
    child.stdout.on("data", (b) => out.push(b));
    child.stderr.on("data", (b) => err.push(b));
    child.on("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${cmd} failed: ${tail(Buffer.concat(err).toString("utf8"), 400)}`));
    });
    if (input) {
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }
  });
}

/** The C compiler to build SAM with. */
function compiler() {
  for (const c of ["cc", "gcc", "clang"]) if (which(c)) return c;
  throw new Error("no C compiler (on a Mac: xcode-select --install; on Linux: install gcc)");
}

/** Clone SAM and compile it into <data>/vectoria/SAM/sam (needs git and a C compiler). Blocking. */
export async function buildSam(dataDir) {
  const cc = compiler();
  const home = samHome(dataDir);
  if (existsSync(join(home, ".git"))) {
    spawnSync("git", ["-C", home, "pull", "--ff-only", "-q"], { encoding: "utf8", timeout: 120_000 });
  } else {
    rmSync(home, { recursive: true, force: true });
    mkdirSync(join(dataDir, "vectoria"), { recursive: true });
    run("git", ["clone", "-q", "--depth", "1", SAM_REPO, home], 180);
  }
  const sources = readdirSync(join(home, "src")).filter((f) => f.endsWith(".c")).sort().map((f) => join(home, "src", f));
  const bin = join(home, "sam");
  // -fcommon: SAM defines globals in headers; modern compilers default to -fno-common. No SDL needed for -wav.
  run(cc, ["-O2", "-fcommon", "-w", "-o", bin, ...sources], 300);
  accessSync(bin, constants.X_OK);
  await speak(bin, "Vectoria is alive.", {}); // it compiled, but does it talk?
  return bin;
}

/** One line through SAM, as WAV bytes. */
async function speak(binary, text, voice) {
  const said = sayable(text);
  if (!/[A-Za-z0-9]/.test(said)) throw new Error(`nothing speakable in ${JSON.stringify(text)}`);
  const dir = mkdtempSync(join(tmpdir(), "vectoria-sam-"));
  try {
    const out = join(dir, "line.wav");
    await runAsync(binary, [
      "-pitch", String(voice.pitch ?? 40), "-speed", String(voice.speed ?? 72),
      "-mouth", String(voice.mouth ?? 150), "-throat", String(voice.throat ?? 155),
      "-wav", out, said,
    ], null, 30);
    const wav = readFileSync(out);
    if (wav.length < 100) throw new Error("SAM made no sound");
    return wav;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// -- her face --------------------------------------------------------------------------------------------------

/** Press Start 2P (SIL OFL, unmodified, with its licence), written next to her other files once. */
export function fontDir(dataDir) {
  const d = join(dataDir, "vectoria", "fonts");
  if (!existsSync(join(d, "PressStart2P-Regular.ttf"))) {
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "PressStart2P-Regular.ttf"), FONT);
    writeFileSync(join(d, "OFL.txt"), OFL);
  }
  return d;
}

async function sharpLib() {
  try {
    return (await import("sharp")).default;
  } catch {
    throw new Error("the picture library (sharp) isn't installed");
  }
}

/** A dark backdrop with a soft green glow behind her. */
async function backdrop(size) {
  const s = size;
  const [x0, y0, x1, y1] = [-s * 0.15, s * 0.1, s * 1.15, s * 1.25];
  const [cx, cy, rx, ry] = [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2];
  const mask = Buffer.alloc(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const dy = (y + 0.5 - cy) / ry;
      mask[y * size + x] = dx * dx + dy * dy <= 1 ? 140 : 0;
    }
  }
  const sh = await sharpLib();
  const glow = await sh(mask, { raw: { width: size, height: size, channels: 1 } })
    .blur(Math.max(1, Math.floor(size / 5)))
    .raw()
    .toBuffer();
  const bg = [10, 14, 13];
  const green = [16, 70, 40];
  const out = Buffer.alloc(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    const a = glow[i] / 255;
    for (let k = 0; k < 3; k++) out[i * 3 + k] = Math.round(green[k] * a + bg[k] * (1 - a));
  }
  return out;
}

async function composite(size, sprite) {
  const sh = await sharpLib();
  const im = await sh(sprite).resize(size, size, { fit: "fill" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = await backdrop(size);
  for (let i = 0; i < size * size; i++) {
    const a = im.data[i * 4 + 3] / 255;
    for (let k = 0; k < 3; k++) out[i * 3 + k] = Math.round(im.data[i * 4 + k] * a + out[i * 3 + k] * (1 - a));
  }
  return out;
}

function pyround(x) {
  // Python's round(): halves to even
  const t = Math.trunc(x);
  const diff = x - t;
  if (Math.abs(diff) === 0.5) return t % 2 === 0 ? t : t + Math.sign(x);
  return Math.round(x);
}

/** The still part of the VHS look on one frame: soft blur, colour bleed, RGB shift, scanlines, vignette. */
async function styleFrame(raw, size, strength) {
  const s = Math.min(Math.max(strength, 0), 2);
  const sz = size;
  const shift = Math.max(1, pyround((sz / 170) * s));
  const chroma = Math.max(1, pyround((sz / 128) * s));
  const period = Math.max(4, pyround(sz / 85));
  const thick = Math.max(2, pyround(sz / 170));
  const dark = pyround(255 * (1 - 0.32 * Math.min(s, 1.5)));
  const mask = Buffer.alloc(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) mask[y * size + x] = y % period < thick ? dark : 255;
  const sh = await sharpLib();
  const png = await sh(mask, { raw: { width: size, height: size, channels: 1 } }).png().toBuffer();
  const dir = mkdtempSync(join(tmpdir(), "vectoria-style-"));
  try {
    const maskPath = join(dir, "scan.png");
    writeFileSync(maskPath, png);
    const sigma = (0.5 + 0.5 * Math.min(s, 1.5)).toFixed(2);
    const graph =
      `[0:v]gblur=sigma=${sigma}:steps=1,format=yuv444p,chromashift=crh=${chroma}:cbh=-${chroma},format=gbrp,` +
      `rgbashift=rh=-${shift}:bh=${shift}[c];[c][1:v]blend=all_mode=multiply,vignette=angle=PI/5,` +
      "eq=contrast=1.08:saturation=1.18:brightness=0.01,format=rgb24[v]";
    const out = await runAsync("ffmpeg", [
      "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${size}x${size}`, "-i", "pipe:0",
      "-loop", "1", "-i", maskPath, "-filter_complex", graph, "-map", "[v]", "-frames:v", "1", "-f", "rawvideo", "pipe:1",
    ], raw, 120);
    if (out.length !== size * size * 3) throw new Error("the VHS look couldn't be applied");
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const FRAME_CACHE = new Map();

/** The four sprite frames at `size` (raw RGB), with the still VHS look baked in once. */
async function frames(size, vhs, strength) {
  const key = `${size}|${vhs}|${Math.round(strength * 100)}`;
  if (FRAME_CACHE.has(key)) return FRAME_CACHE.get(key);
  const out = {};
  for (const [name, bytes] of Object.entries(SPRITES)) {
    const raw = await composite(size, bytes);
    out[name] = vhs && strength > 0 ? await styleFrame(raw, size, strength) : raw;
  }
  FRAME_CACHE.set(key, out);
  return out;
}

// -- the clip --------------------------------------------------------------------------------------------------

/** x264 settings that keep the whole file under `maxKb` (0 = quality target only). */
export function rateArgs(seconds, maxKb) {
  const crf = 31;
  if (maxKb <= 0 || seconds <= 0) return ["-crf", String(crf)];
  const kbps = Math.max(30, Math.round((maxKb * 8) / seconds - AUDIO_KBPS * 1.05));
  return ["-crf", String(crf), "-maxrate", `${kbps}k`, "-bufsize", `${kbps * 2}k`];
}

/** What moves, in the encoding pass: a tracking band that drifts and tears, tape noise, then the subtitles. */
function movingGraph(size, strength, subtitles) {
  const s = Math.min(Math.max(strength, 0), 2);
  const sz = size;
  const band = pyround(sz * 0.05);
  const amp = pyround((sz / 70) * s);
  const top = `clip(mod(t*${(sz * 0.27).toFixed(1)}\\,${size + band})-${band}\\,0\\,${size - band})`;
  return [
    "[0:v]split[a][b]",
    `[b]crop=iw:${band}:0:'${top}'[band]`,
    `[a][band]overlay=x='${amp}*sin(t*37)':y='${top}':eval=frame,format=yuv420p,noise=alls=${pyround(9 * s)}:allf=t+u${subtitles ? `,${subtitles}` : ""}[v]`,
  ].join(";");
}

function writeFrames(child, list) {
  return new Promise((resolve, reject) => {
    let i = 0;
    const pump = () => {
      while (i < list.length) {
        const ok = child.stdin.write(list[i++]);
        if (!ok) {
          child.stdin.once("drain", pump);
          return;
        }
      }
      child.stdin.end();
      resolve();
    };
    child.stdin.on("error", reject);
    pump();
  });
}

/** Encode piped frames and the voice into one MP4; the subtitles are burned in by libass. */
async function encodeWith(frames, args, outPath) {
  const child = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
  const err = [];
  child.stderr.on("data", (b) => err.push(b));
  const closed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("ffmpeg took too long"));
    }, 300_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(e.code === "ENOENT" ? "ffmpeg is not installed" : `ffmpeg failed: ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed: ${tail(Buffer.concat(err).toString("utf8"), 400)}`));
    });
  });
  await Promise.all([writeFrames(child, frames), closed]);
  return readFileSync(outPath);
}

/** The finished MP4 for `text` (already short). */
export async function render(text, sam, dataDir, opts = {}) {
  const size = Math.trunc(Math.min(Math.max(Number(opts.size ?? 512), 128), 512) / 2) * 2;
  let lines = breakLines(sentences(text), 80);
  if (!lines.length) lines = [String(text)];
  const dir = mkdtempSync(join(tmpdir(), "vectoria-"));
  try {
    const paths = [];
    const entries = [];
    let at = 0;
    for (const [i, line] of lines.entries()) {
      if (!/[A-Za-z0-9]/.test(sayable(line))) continue;
      const wav = await speak(sam, line, opts.voice ?? {});
      const path = join(dir, `line${i}.wav`);
      writeFileSync(path, wav);
      const end = at + Math.round((await duration(path)) * 1e6);
      entries.push([at, end, line.toUpperCase()]);
      paths.push(path);
      at = end;
    }
    if (!paths.length) throw new Error("nothing to say");
    const voice = join(dir, "voice.wav");
    if (paths.length === 1) {
      await runAsync("ffmpeg", ["-v", "error", "-y", "-i", paths[0], voice], null, 120);
    } else {
      const graph = paths.map((_, i) => `[${i}:a]`).join("") + `concat=n=${paths.length}:v=0:a=1[a]`;
      await runAsync("ffmpeg", ["-v", "error", "-y", ...paths.flatMap((p) => ["-i", p]), "-filter_complex", graph, "-map", "[a]", voice], null, 120);
    }
    const srtPath = join(dir, "subs.srt");
    writeFileSync(srtPath, srtText(entries));

    const y = await loadAudio(voice);
    const rms = frameRms(y, FPS);
    const sorted = [...rms].sort((a, b) => a - b);
    const peak = sorted[Math.floor(0.9 * Math.max(1, sorted.length - 1))] ?? 0;
    const mouth = mouthFrom(rms, peak);
    const blinks = blinkTrack(mouth.length, FPS);
    const faces = await frames(size, !!opts.vhs, Number(opts.strength ?? 1));
    const list = [];
    for (let i = 0; i < mouth.length; i++) list.push(faces[`${blinks[i] ? "blink" : "open"}_${mouth[i] ? "talk" : "closed"}`]);

    const subs = opts.subtitles
      ? `subtitles='${escapeFilterPath(srtPath)}':fontsdir='${escapeFilterPath(fontDir(dataDir))}':force_style='${SUBTITLE_STYLE}'`
      : null;
    const out = join(dir, "vectoria.mp4");
    const args = ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${size}x${size}`, "-r", String(FPS), "-i", "pipe:0", "-i", voice];
    if (opts.vhs && Number(opts.strength ?? 1) > 0) {
      args.push("-filter_complex", movingGraph(size, Number(opts.strength ?? 1), subs), "-map", "[v]", "-map", "1:a:0",
        "-af", "highpass=f=90,lowpass=f=6500,acompressor=threshold=0.25:ratio=3,volume=1.4");
    } else {
      args.push("-map", "0:v:0", "-map", "1:a:0");
      if (subs) args.push("-vf", subs);
    }
    args.push("-c:v", "libx264", "-preset", "veryfast", ...rateArgs(await duration(voice), Number(opts.max_kb ?? 450)),
      "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "1", "-b:a", `${AUDIO_KBPS}k`, "-shortest", "-movflags", "+faststart", out);
    return await encodeWith(list, args, out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
