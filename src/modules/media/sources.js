// media/sources.py: find tracks with yt-dlp and turn one into 48 kHz mono PCM with ffmpeg.
// The binaries are looked up when a track is found or played, so the bot starts (and runs with media off)
// without them; `yt-dlp` and `ffmpeg` must be on PATH the way the media guide describes.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Track } from "./queue.js";

const URL_RE = /^https?:\/\//i;
export const NEEDS = "media needs `yt-dlp` and `ffmpeg` on your PATH";

export class MediaUnavailable extends Error {}

// ffmpeg audio filters. Names follow what people know from the big Discord music bots.
export const FILTERS = {
  bassboost: "bass=g=10,dynaudnorm=f=200",
  nightcore: "asetrate=48000*1.25,aresample=48000,atempo=1.0",
  vaporwave: "asetrate=48000*0.8,aresample=48000,atempo=1.0",
  slowed: "atempo=0.85",
  speed: "atempo=1.25",
  "8d": "apulsator=hz=0.08",
  karaoke: "stereotools=mlev=0.03",
  treble: "treble=g=5",
  soft: "lowpass=f=3000",
  loud: "dynaudnorm=f=150:g=15",
  mono: "pan=mono|c0=.5*c0+.5*c1",
};

/** Run a program and collect its output. Missing binaries become MediaUnavailable, not a crash. */
function run(cmd, args, { capture = true } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["ignore", capture ? "pipe" : "ignore", "pipe"] });
    } catch (e) {
      return reject(e.code === "ENOENT" ? new MediaUnavailable(NEEDS) : e);
    }
    const out = [];
    let err = "";
    let settled = false;
    const fail = (e) => {
      if (!settled) {
        settled = true;
        reject(e);
      }
    };
    child.stdout?.on("data", (d) => out.push(d));
    child.stderr?.on("data", (d) => {
      if (err.length < 8192) err += d;
    });
    child.on("error", (e) => fail(e.code === "ENOENT" ? new MediaUnavailable(NEEDS) : e));
    child.on("close", (code) => {
      if (settled) return;
      if (code === 0) {
        settled = true;
        resolve(Buffer.concat(out).toString("utf8"));
      } else {
        const last = err.trim().split("\n").filter(Boolean).at(-1);
        fail(new Error(last || `${cmd} exited ${code}`));
      }
    });
  });
}

const trackOf = (info, requester, requesterName) => {
  let url = info.webpage_url || info.original_url || info.url || "";
  if (!URL_RE.test(url) && info.id && String(info.ie_key ?? "").toLowerCase().startsWith("youtube")) url = `https://www.youtube.com/watch?v=${info.id}`;
  const thumbs = (info.thumbnails ?? []).map((t) => t?.url).filter(Boolean);
  return new Track({
    title: info.title || url,
    url,
    duration: Math.trunc(Number(info.duration) || 0),
    uploader: info.uploader || info.channel || info.artist || "",
    thumbnail: info.thumbnail || thumbs.at(-1) || "",
    requester,
    requesterName,
    live: !!info.is_live,
    video: hasVideo(info),
  });
};

/** Does a fully looked-up link have a picture? (Flat search and playlist entries don't say, so: no.) */
export function hasVideo(info) {
  if (info._type === "url" || (info.ie_key && !info.formats)) return false;
  if (info.vcodec && info.vcodec !== "none") return true;
  return (info.formats ?? []).some((f) => f && (f.vcodec || "none") !== "none");
}

/** yt-dlp's pick for Bot TV: one file with both picture and sound (ffmpeg plays a single link). */
export function videoFormat(maxHeight = 720) {
  const h = Math.max(144, Number(maxHeight) || 720);
  return `best[vcodec!=none][acodec!=none][height<=${h}]/best[vcodec!=none][acodec!=none]/best[height<=${h}]/best`;
}

/** The direct link for a track's picture and sound together. */
export async function videoUrl(track, cookies = "", maxHeight = 720) {
  const args = ["-f", videoFormat(maxHeight), "-g", "--no-warnings", "--no-playlist"];
  if (cookies) args.push("--cookies", cookies);
  args.push(track.url);
  const url = (await run("yt-dlp", args)).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  if (!url) throw new MediaUnavailable("yt-dlp gave no video for that link");
  return url;
}

/** A link (video, playlist, SoundCloud, Bandcamp, direct audio...) or search words -> tracks. */
export async function search(query, { limit = 1, playlist = true, maxPlaylist = 100, site = "ytsearch", requester = "", requesterName = "", cookies = "" } = {}) {
  const isUrl = URL_RE.test(query);
  const target = isUrl ? query : `${site}${limit}:${query}`;
  const args = ["--dump-single-json", "--no-warnings", "--skip-download", "--flat-playlist"];
  if (!playlist) args.push("--no-playlist");
  else args.push("--playlist-end", String(maxPlaylist));
  if (cookies) args.push("--cookies", cookies);
  args.push(target);
  const raw = await run("yt-dlp", args);
  let info;
  try {
    info = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!info) return [];
  if (!info.entries) return [trackOf(info, requester, requesterName)];
  const cap = isUrl ? maxPlaylist : limit;
  return info.entries.filter(Boolean).slice(0, cap).map((e) => trackOf(e, requester, requesterName));
}

/** The direct audio link for a track, resolved just before it plays (links expire). */
export async function streamUrl(track, cookies = "") {
  const args = ["-f", "bestaudio/best", "-g", "--no-warnings", "--no-playlist"];
  if (cookies) args.push("--cookies", cookies);
  args.push(track.url);
  const url = (await run("yt-dlp", args)).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  if (!url) throw new MediaUnavailable("yt-dlp gave no audio for that link");
  return url;
}

/** Decode a stream into a WAV file the voice connection can play. Returns { path, cleanup }. */
export async function renderWav(url, { start = 0, volume = 1, filter = "", ffmpeg = "ffmpeg" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "vectiq-media-"));
  const path = join(dir, "track.wav");
  const chain = [];
  if (FILTERS[filter]) chain.push(FILTERS[filter]);
  if (Math.abs(Number(volume) - 1) > 1e-3) chain.push(`volume=${Number(volume).toFixed(2)}`);
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error"];
  if (Number(start) > 0) args.push("-ss", Number(start).toFixed(2));
  args.push("-i", url, "-vn");
  if (chain.length) args.push("-af", chain.join(","));
  args.push("-ac", "2", "-ar", "48000", "-f", "wav", path); // stereo: the SDK plays files in stereo
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  try {
    await run(ffmpeg, args, { capture: false });
    return { path, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/** Swappable in tests: the module always goes through this object. */
export const sources = { search, streamUrl, renderWav, videoUrl };
