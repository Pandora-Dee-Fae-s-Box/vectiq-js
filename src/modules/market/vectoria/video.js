// vectoria/video.rs: the voice (SAM) and the short spoken lines. The sprite/VHS video renderer itself isn't in
// vectiq-js yet, so `!vectoria` falls back to a text answer and says why (see index.js).
import { accessSync, constants, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { spawnSync } from "node:child_process";

export const SAM_REPO = "https://github.com/s-macke/SAM";
export const canRender = false;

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
  for (const line of String(text).trim().split("\n").filter(Boolean)) {
    const parts = [];
    for (const piece of line.split(/(?<=[.!?])\s+/)) {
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

function run(cmd, args, timeout) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: timeout * 1000 });
  if (r.error) throw new Error(`${cmd} is not installed`);
  if (r.status !== 0) throw new Error(`${cmd} failed: ${String(r.stderr ?? "").slice(-400)}`);
  return r.stdout;
}

/** The C compiler to build SAM with. */
function compiler() {
  for (const c of ["cc", "gcc", "clang"]) if (which(c)) return c;
  throw new Error("no C compiler (on a Mac: xcode-select --install; on Linux: install gcc)");
}

/** Clone SAM and compile it into <data>/vectoria/SAM/sam (needs git and a C compiler). Blocking. */
export function buildSam(dataDir) {
  const cc = compiler();
  const home = samHome(dataDir);
  if (existsSync(join(home, ".git"))) {
    spawnSync("git", ["-C", home, "pull", "--ff-only", "-q"], { encoding: "utf8", timeout: 120_000 });
  } else {
    mkdirSync(join(dataDir, "vectoria"), { recursive: true });
    run("git", ["clone", "-q", "--depth", "1", SAM_REPO, home], 180);
  }
  const sources = readdirSync(join(home, "src")).filter((f) => f.endsWith(".c")).sort().map((f) => join(home, "src", f));
  const bin = join(home, "sam");
  // -fcommon: SAM defines globals in headers; modern compilers default to -fno-common. No SDL needed for -wav.
  run(cc, ["-O2", "-fcommon", "-w", "-o", bin, ...sources], 300);
  accessSync(bin, constants.X_OK);
  return bin;
}
