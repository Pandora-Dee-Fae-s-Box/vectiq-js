// kitsune/store.rs: the same kitsune.db file and tables as the Python module and the Rust bot.
// Per-person turns, rolling memory summaries, her logged replies, the 👍/👎 votes on them, and each answer's mode.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
    channel TEXT, at REAL NOT NULL, compacted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS turns_by_user ON turns (user, compacted, id);
CREATE TABLE IF NOT EXISTS memories (
    user TEXT PRIMARY KEY, summary TEXT NOT NULL, turns_compacted INTEGER NOT NULL DEFAULT 0, updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS replies (
    message_id TEXT PRIMARY KEY, user TEXT NOT NULL, channel TEXT, prompt TEXT NOT NULL, reply TEXT NOT NULL,
    mood TEXT, at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback (
    message_id TEXT NOT NULL, rater TEXT NOT NULL, rating INTEGER NOT NULL, at REAL NOT NULL,
    PRIMARY KEY (message_id, rater)
);
CREATE TABLE IF NOT EXISTS reply_modes (message_id TEXT PRIMARY KEY, mode TEXT NOT NULL);
`;

const now = () => Date.now() / 1000;

export class Store {
  constructor(path) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
    this.db.exec(SCHEMA);
  }
  static open(path) {
    return new Store(path);
  }

  /** What the model sees for one person: their memory summary and their uncompacted turns. */
  context(user) {
    const summary = this.db.prepare("SELECT summary FROM memories WHERE user=?").get(user)?.summary ?? "";
    const turns = this.db.prepare("SELECT role, content FROM turns WHERE user=? AND compacted=0 ORDER BY id").all(user);
    return { summary, turns, exchanges: turns.filter((t) => t.role === "user").length };
  }

  append(user, messages, channel = null) {
    const t = now();
    const stmt = this.db.prepare("INSERT INTO turns (user, role, content, channel, at) VALUES (?,?,?,?,?)");
    for (const [role, content] of messages) stmt.run(user, role, content, channel, t);
  }

  /** (id, role, content) of the turns not yet folded into the memory. */
  uncompacted(user) {
    return this.db.prepare("SELECT id, role, content FROM turns WHERE user=? AND compacted=0 ORDER BY id").all(user);
  }

  /** Store the new summary and mark turns up to `upTo` as compacted. Returns how many were. */
  compact(user, summary, upTo) {
    const n = Number(this.db.prepare("UPDATE turns SET compacted=1 WHERE user=? AND compacted=0 AND id<=?").run(user, upTo).changes);
    this.db.prepare(
      "INSERT INTO memories (user, summary, turns_compacted, updated_at) VALUES (?,?,?,?) " +
        "ON CONFLICT(user) DO UPDATE SET summary=excluded.summary, " +
        "turns_compacted=memories.turns_compacted+excluded.turns_compacted, updated_at=excluded.updated_at",
    ).run(user, summary, n, now());
    return n;
  }

  memory(user) {
    return this.context(user).summary;
  }

  /** Clear someone's context and memory (their reply and vote logs are kept). */
  forget(user) {
    const a = Number(this.db.prepare("DELETE FROM turns WHERE user=?").run(user).changes);
    const b = Number(this.db.prepare("DELETE FROM memories WHERE user=?").run(user).changes);
    return a + b;
  }

  forgetAll() {
    this.db.exec("DELETE FROM turns; DELETE FROM memories;");
  }

  logReply(messageId, user, prompt, reply, mood, channel) {
    this.db.prepare("INSERT OR REPLACE INTO replies VALUES (?,?,?,?,?,?,?)").run(messageId, user, channel, prompt, reply, mood, now());
  }

  /** What she said in a logged reply (for when someone replies to it). */
  replyText(messageId) {
    return this.db.prepare("SELECT reply FROM replies WHERE message_id=?").get(messageId)?.reply ?? null;
  }

  /** A 👍 (+1) or 👎 (-1), only on her logged replies; a rater's latest vote wins. */
  rate(messageId, rater, rating) {
    if (!this.db.prepare("SELECT 1 FROM replies WHERE message_id=?").get(messageId)) return false;
    this.db.prepare("INSERT OR REPLACE INTO feedback VALUES (?,?,?,?)").run(messageId, rater, rating, now());
    return true;
  }

  unrate(messageId, rater, rating) {
    this.db.prepare("DELETE FROM feedback WHERE message_id=? AND rater=? AND rating=?").run(messageId, rater, rating);
  }

  setMode(messageId, mode) {
    this.db.prepare("INSERT OR REPLACE INTO reply_modes VALUES (?, ?)").run(messageId, mode);
  }

  mode(messageId) {
    return this.db.prepare("SELECT mode FROM reply_modes WHERE message_id=?").get(messageId)?.mode ?? null;
  }

  stats() {
    const one = (q) => this.db.prepare(q).get()?.n ?? 0;
    return {
      people: one("SELECT COUNT(DISTINCT user) n FROM turns"),
      text: one("SELECT COUNT(*) n FROM reply_modes WHERE mode='text'"),
      video: one("SELECT COUNT(*) n FROM reply_modes WHERE mode='video'"),
      up: one("SELECT COUNT(*) n FROM feedback WHERE rating>0"),
      down: one("SELECT COUNT(*) n FROM feedback WHERE rating<0"),
    };
  }

  recent(n) {
    return this.db
      .prepare(
        "SELECT r.prompt, r.mood, r.at, m.mode, COALESCE((SELECT SUM(rating) FROM feedback f " +
          "WHERE f.message_id=r.message_id), 0) score FROM replies r JOIN reply_modes m USING (message_id) " +
          "ORDER BY r.at DESC LIMIT ?",
      )
      .all(n)
      .map((r) => ({ ...r, mood: r.mood ?? "" }));
  }

  close() {
    this.db.close();
  }
}
