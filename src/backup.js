// backup.py: restore points, like System Restore. A point is one zip with the database, config.yaml, the
// settings with dashboard changes applied, and event pictures (never the bot's key). Rolling back saves the current
// state first, so it can be undone. The same zip layout as the Python bot, so points move between them.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { unzipSync, zipSync } from "fflate";
import YAML from "yaml";

export const KINDS = ["scheduled", "automatic", "manual"];
const NAME = /^vectiq-(\d{8}-\d{6})-[0-9a-f]{4}\.zip$/;
const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const pad = (n) => String(n).padStart(2, "0");
const stamp = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
export const when = (t) => { const d = new Date(t * 1000); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

export function size(n) {
  for (const unit of ["B", "KB", "MB", "GB"]) {
    if (n < 1024 || unit === "GB") return unit === "B" ? `${Math.round(n)} B` : `${n.toFixed(1)} ${unit}`;
    n /= 1024;
  }
  return String(n);
}

export class RestorePoints {
  constructor(bot) {
    this.bot = bot;
  }
  get dir() {
    const d = String(this.bot.config.get("backup.dir", "") ?? "").trim();
    return d || join(this.bot.config.dataDir, "restore-points");
  }
  get pictures() {
    return join(this.bot.config.dataDir, "event-images");
  }
  list() {
    if (!existsSync(this.dir)) return [];
    const out = [];
    for (const f of readdirSync(this.dir)) {
      if (!NAME.test(f)) continue;
      const path = join(this.dir, f);
      try {
        const z = unzipSync(readFileSync(path), { filter: (e) => e.name === "manifest.json" });
        const m = JSON.parse(new TextDecoder().decode(z["manifest.json"]));
        out.push({ id: f.slice(0, -4), label: m.label ?? "", kind: m.kind ?? "manual", created_at: m.created_at ?? statSync(path).mtimeMs / 1000, version: m.version ?? "?", schema: m.schema ?? 0, size: statSync(path).size, get when() { return when(this.created_at); } });
      } catch { /* an unreadable point is skipped */ }
    }
    return out.sort((a, b) => b.created_at - a.created_at);
  }
  /** By id, or by its number in the list (1 = newest). */
  get(ident) {
    const points = this.list();
    if (/^\d+$/.test(ident) && Number(ident) >= 1 && Number(ident) <= points.length) return points[Number(ident) - 1];
    return points.find((p) => p.id === ident) ?? null;
  }
  last(kind) {
    return this.list().find((p) => !kind || p.kind === kind) ?? null;
  }
  create(label, kind = "manual") {
    const now = Date.now() / 1000;
    mkdirSync(this.dir, { recursive: true });
    const id = `vectiq-${stamp(new Date(now * 1000))}-${randomBytes(2).toString("hex")}`;
    const tmp = mkdtempSync(join(tmpdir(), "vectiq-rp-"));
    try {
      const dbCopy = join(tmp, "vectiq.db");
      this.bot.db.snapshot(dbCopy);
      const files = { "manifest.json": null };
      const pictures = !!this.bot.config.get("backup.include_pictures", true);
      files["vectiq.db"] = readFileSync(dbCopy);
      if (existsSync(this.bot.config.path)) files["config.yaml"] = readFileSync(this.bot.config.path);
      files["settings-export.yaml"] = new TextEncoder().encode(YAML.stringify(this.bot.config.data));
      if (pictures && existsSync(this.pictures)) for (const p of readdirSync(this.pictures)) files[`event-images/${p}`] = readFileSync(join(this.pictures, p));
      const manifest = { label: String(label).trim().slice(0, 200) || kind, kind, created_at: now, version: VERSION, schema: this.bot.db.version, pictures };
      files["manifest.json"] = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
      const part = join(this.dir, `${id}.part`);
      writeFileSync(part, zipSync(files, { level: 6 }));
      renameSync(part, join(this.dir, `${id}.zip`));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    this.prune();
    return this.get(id);
  }
  /** Keep the newest keep_automatic scheduled/automatic points and keep_manual manual ones. */
  prune() {
    const points = this.list();
    for (const [group, keep] of [[points.filter((p) => p.kind !== "manual"), Number(this.bot.config.get("backup.keep_automatic", 14))], [points.filter((p) => p.kind === "manual"), Number(this.bot.config.get("backup.keep_manual", 20))]]) {
      for (const old of group.slice(Math.max(keep, 1))) rmSync(join(this.dir, `${old.id}.zip`), { force: true });
    }
  }
  /** Go back to a point. Saves the current state first. */
  rollback(point) {
    const safety = this.create(`Before rolling back to ${point.when} (${point.label})`, "automatic");
    const z = unzipSync(readFileSync(join(this.dir, `${point.id}.zip`)));
    const result = { undo: safety.id, database: false, config: false, pictures: 0 };
    if (z["vectiq.db"]) {
      const tmp = mkdtempSync(join(tmpdir(), "vectiq-rp-"));
      try {
        writeFileSync(join(tmp, "vectiq.db"), z["vectiq.db"]);
        this.bot.db.restoreFrom(join(tmp, "vectiq.db"));
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
      result.database = true;
    }
    if (z["config.yaml"]) {
      const cur = this.bot.config.path;
      if (!existsSync(cur) || !Buffer.from(readFileSync(cur)).equals(Buffer.from(z["config.yaml"]))) {
        writeFileSync(cur, z["config.yaml"]);
        result.config = true;
      }
    }
    const manifest = JSON.parse(new TextDecoder().decode(z["manifest.json"]));
    const pics = Object.keys(z).filter((n) => n.startsWith("event-images/") && !n.endsWith("/"));
    if (manifest.pictures ?? pics.length) {
      rmSync(this.pictures, { recursive: true, force: true });
      mkdirSync(this.pictures, { recursive: true });
      for (const n of pics) writeFileSync(join(this.pictures, n.split("/").pop()), z[n]);
      result.pictures = pics.length;
    }
    this.bot.config.reload();
    this.bot.config.applyOverrides(this.bot.stores.overrides.all());
    return result;
  }
}
