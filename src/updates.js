// updates.py: is there a newer Vectiq, and update a git checkout in place.
import { execFile, spawn } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
/** The shared config.example.yaml points at the Python bot; this port updates from its own repo. */
export const repoFor = (repo) => (!repo || repo === "lucky-edgelord/aio-vector-bot" ? "lucky-edgelord/vectiq-js" : repo);

export const versionKey = (text) => (String(text).split("-")[0].match(/\d+/g) ?? []).slice(0, 4).map(Number);
export function newer(a, b) {
  const x = versionKey(a), y = versionKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
export const changedFiles = (status) => status.split("\n").filter((l) => l.trim()).map((l) => l.trim().split(/\s+/).slice(1).join(" ") || l.trim());

export function installKind(root = ROOT) {
  if (existsSync(join(root, ".git")) && existsSync(join(root, "package.json"))) return "git";
  return existsSync("/.dockerenv") ? "docker" : "package";
}

export function sh(cmd, args, { cwd = ROOT, timeout = 120_000 } = {}) {
  return new Promise((done) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      const out = `${stdout ?? ""}${stderr ?? ""}`.trim();
      done([err ? (err.killed ? 124 : err.code || 1) : 0, err?.killed ? "timed out" : out]);
    });
  });
}

async function latestRelease(repo) {
  const get = async (path) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { "User-Agent": "vectiq-update-check", Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`GitHub said ${r.status}`);
    return r.json();
  };
  try {
    const rel = await get("releases/latest");
    return [String(rel.tag_name).replace(/^v/, ""), rel.html_url ?? ""];
  } catch (e) {
    const tags = await get("tags?per_page=1");
    if (!tags.length) throw e;
    return [String(tags[0].name).replace(/^v/, ""), `https://github.com/${repo}/releases`];
  }
}

export async function check(repo, { root = ROOT, kind = null, run = sh } = {}) {
  repo = repoFor(repo);
  kind ??= installKind(root);
  const info = { kind, current: VERSION, latest: "", behind: 0, changes: [], url: `https://github.com/${repo}`, checkedAt: Date.now() / 1000, error: "", dirty: false, canUpdate: false, how: "" };
  try {
    if (kind === "git") {
      const [, branch] = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root });
      let [rc, out] = await run("git", ["fetch", "--quiet", "origin", branch], { cwd: root, timeout: 60_000 });
      if (rc) throw new Error(out || "git fetch failed");
      let count;
      [rc, count] = await run("git", ["rev-list", "--count", "HEAD..FETCH_HEAD"], { cwd: root });
      if (rc) throw new Error("no FETCH_HEAD to compare with");
      info.behind = Number(count || 0);
      const [, log] = await run("git", ["log", "--format=%s", "-n", "12", "HEAD..FETCH_HEAD"], { cwd: root });
      info.changes = log.split("\n").filter((l) => l.trim());
      [, info.latest] = await run("git", ["rev-parse", "--short", "FETCH_HEAD"], { cwd: root });
      const [, status] = await run("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: root });
      info.dirty = changedFiles(status).some((f) => f !== "config.yaml");
      info.canUpdate = !info.dirty;
      if (info.dirty) info.how = "You've edited Vectiq's own files. Commit or undo those edits, then update.";
    } else {
      [info.latest, info.url] = await latestRelease(repo);
      info.behind = newer(info.latest, info.current) ? 1 : 0;
      info.how = kind === "docker" ? "Pull the new image and restart: docker compose pull && docker compose up -d" : "Upgrade the copy you installed from, then restart Vectiq.";
    }
  } catch (e) {
    info.error = String(e?.message ?? e).slice(0, 300) || e?.name || "error";
  }
  return info;
}

/** Update a git checkout: pull (keeping your config.yaml), then refresh the packages. */
export async function apply({ root = ROOT, npm = true, run = sh } = {}) {
  if (installKind(root) !== "git") return [false, "This copy of Vectiq wasn't installed with git, so it can't update itself."];
  const [, status] = await run("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: root });
  const files = changedFiles(status);
  if (files.some((f) => f !== "config.yaml")) return [false, "You've edited Vectiq's own files; update by hand or undo those edits first."];
  const cfg = join(root, "config.yaml"), aside = join(root, ".config.yaml.yours");
  const kept = files.includes("config.yaml");
  if (kept) {
    copyFileSync(cfg, aside);
    await run("git", ["checkout", "-q", "--", "config.yaml"], { cwd: root });
  }
  const [, branch] = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root });
  let [rc, out] = await run("git", ["pull", "--ff-only", "-q", "origin", branch], { cwd: root, timeout: 180_000 });
  if (kept) renameSync(aside, cfg);
  if (rc) return [false, `git pull failed: ${out.slice(-300)}`];
  if (npm) {
    [rc, out] = await run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: root, timeout: 900_000 });
    if (rc) return [false, `The new code is in place but installing its packages failed: ${out.slice(-300)}`];
  }
  return [true, "Updated."];
}

/** Start a fresh copy of this process (same arguments) and leave. A service manager sees a quick exit/restart. */
export function restart() {
  spawn(process.execPath, process.argv.slice(1), { stdio: "inherit", detached: true }).unref();
  process.exit(0);
}
