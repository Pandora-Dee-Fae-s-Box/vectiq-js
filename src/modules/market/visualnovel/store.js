// Visual Novel's store.py: each person's scene, the conversation, and which messages are her screens.
// Same tables as the Python and Rust modules, in its own <data>/visualnovel/vn.db.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS scenes (key TEXT PRIMARY KEY, place TEXT NOT NULL, mood TEXT NOT NULL,
    pages TEXT NOT NULL DEFAULT '[]', page INTEGER NOT NULL DEFAULT 0, at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, role TEXT NOT NULL,
    content TEXT NOT NULL, at REAL NOT NULL);
CREATE INDEX IF NOT EXISTS history_key ON history (key, id);
CREATE TABLE IF NOT EXISTS screens (message_id TEXT PRIMARY KEY, key TEXT NOT NULL, kind TEXT NOT NULL,
    user TEXT NOT NULL, at REAL NOT NULL);
`;

export class VisualNovelStore {
  constructor(path) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL");
    this.db.exec(SCHEMA);
  }

  static now() {
    return Date.now() / 1000;
  }

  one(sql, args = []) {
    return this.db.prepare(sql).get(...args) ?? null;
  }
  all(sql, args = []) {
    return this.db.prepare(sql).all(...args);
  }
  run(sql, args = []) {
    return this.db.prepare(sql).run(...args);
  }

  scene(key, place, mood = "smile") {
    const r = this.one("SELECT place, mood, pages, page FROM scenes WHERE key=?", [key]);
    if (!r) return { place, mood, pages: [], page: 0 };
    let pages = [];
    try {
      pages = JSON.parse(r.pages);
    } catch {
      pages = [];
    }
    return { place: r.place, mood: r.mood, pages: Array.isArray(pages) ? pages : [], page: Math.max(0, Number(r.page) || 0) };
  }

  saveScene(key, s) {
    this.run("INSERT OR REPLACE INTO scenes (key, place, mood, pages, page, at) VALUES (?,?,?,?,?,?)",
      [key, s.place, s.mood, JSON.stringify(s.pages ?? []), Math.trunc(s.page ?? 0), VisualNovelStore.now()]);
  }

  add(key, role, content, keep) {
    this.run("INSERT INTO history (key, role, content, at) VALUES (?,?,?,?)", [key, role, content, VisualNovelStore.now()]);
    this.run("DELETE FROM history WHERE key=? AND id NOT IN (SELECT id FROM history WHERE key=? ORDER BY id DESC LIMIT ?)", [key, key, Math.trunc(keep)]);
  }

  history(key) {
    return this.all("SELECT role, content FROM history WHERE key=? ORDER BY id", [key]);
  }

  forget(key) {
    this.run("DELETE FROM history WHERE key=?", [key]);
    this.run("DELETE FROM scenes WHERE key=?", [key]);
  }

  mark(messageId, key, kind, user) {
    this.run("INSERT OR REPLACE INTO screens (message_id, key, kind, user, at) VALUES (?,?,?,?,?)",
      [messageId, key, kind, user, VisualNovelStore.now()]);
    this.run("DELETE FROM screens WHERE at < ?", [VisualNovelStore.now() - 30 * 86400]);
  }

  screen(messageId) {
    return this.one("SELECT key, kind, user FROM screens WHERE message_id=?", [messageId]);
  }

  counts() {
    return {
      people: Number(this.one("SELECT COUNT(*) AS n FROM scenes")?.n ?? 0),
      lines: Number(this.one("SELECT COUNT(*) AS n FROM history WHERE role='assistant'")?.n ?? 0),
    };
  }

  close() {
    this.db.close();
  }
}
