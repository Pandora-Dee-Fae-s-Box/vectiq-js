// Fable's saves (store.py): who owns which character in each community, rolls left, coins, wishes and the party.
// A database of its own in <data>/fable/fable.db, the same tables as the Python and Rust bots.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS players (
    guild TEXT NOT NULL, user TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
    window_start REAL NOT NULL DEFAULT 0, rolls_used INTEGER NOT NULL DEFAULT 0, bonus_rolls INTEGER NOT NULL DEFAULT 0,
    last_claim REAL NOT NULL DEFAULT 0, coins INTEGER NOT NULL DEFAULT 0, daily_at REAL NOT NULL DEFAULT 0,
    last_steal REAL NOT NULL DEFAULT 0, last_seen REAL NOT NULL DEFAULT 0, guarantee INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild, user));
CREATE TABLE IF NOT EXISTS owned (
    guild TEXT NOT NULL, char_id INTEGER NOT NULL, user TEXT NOT NULL, at REAL NOT NULL,
    PRIMARY KEY (guild, char_id));
CREATE INDEX IF NOT EXISTS owned_by_user ON owned (guild, user);
CREATE TABLE IF NOT EXISTS wishes (
    guild TEXT NOT NULL, user TEXT NOT NULL, char_id INTEGER NOT NULL, PRIMARY KEY (guild, user, char_id));
CREATE TABLE IF NOT EXISTS party (
    guild TEXT NOT NULL, user TEXT NOT NULL, slot INTEGER NOT NULL, char_id INTEGER NOT NULL,
    PRIMARY KEY (guild, user, slot));
CREATE TABLE IF NOT EXISTS rolls (
    message_id TEXT PRIMARY KEY, guild TEXT NOT NULL, channel TEXT NOT NULL, char_id INTEGER NOT NULL,
    roller TEXT NOT NULL, at REAL NOT NULL, claimed_by TEXT);
CREATE TABLE IF NOT EXISTS log (at REAL NOT NULL, guild TEXT NOT NULL, user TEXT NOT NULL, what TEXT NOT NULL,
    char_id INTEGER);
`;

const FIELDS = new Set(["window_start", "rolls_used", "bonus_rolls", "last_claim", "coins", "daily_at", "last_steal", "last_seen", "guarantee", "name"]);
const INTS = new Set(["rolls_used", "bonus_rolls", "coins", "guarantee"]);

export class FableStore {
  constructor(path) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  player(guild, user, name = "") {
    this.db.prepare("INSERT OR IGNORE INTO players (guild, user) VALUES (?, ?)").run(guild, user);
    if (name) this.db.prepare("UPDATE players SET name=? WHERE guild=? AND user=?").run(name, guild, user);
    return this.db.prepare("SELECT name, window_start, rolls_used, last_claim, coins, daily_at, last_steal, last_seen, guarantee FROM players WHERE guild=? AND user=?").get(guild, user);
  }

  /** Set some of a player's numbers: {column: value}. Columns come from this file only. */
  update(guild, user, fields = {}) {
    this.player(guild, user, "");
    for (const [key, value] of Object.entries(fields)) {
      if (!FIELDS.has(key)) throw new RangeError(`can't set ${key}`);
      this.db.prepare(`UPDATE players SET ${key}=? WHERE guild=? AND user=?`).run(INTS.has(key) ? Math.trunc(Number(value)) : String(value), guild, user);
    }
  }

  addCoins(guild, user, n) {
    this.player(guild, user, "");
    this.db.prepare("UPDATE players SET coins = MAX(0, coins + ?) WHERE guild=? AND user=?").run(Math.trunc(n), guild, user);
    return this.player(guild, user, "").coins;
  }

  owner(guild, charId) {
    return this.db.prepare("SELECT user FROM owned WHERE guild=? AND char_id=?").get(guild, charId)?.user ?? null;
  }

  /** Give a free character to `user`. False if someone already has it. */
  claim(guild, charId, user) {
    return Number(this.db.prepare("INSERT OR IGNORE INTO owned VALUES (?, ?, ?, ?)").run(guild, charId, user, now()).changes) === 1;
  }

  transfer(guild, charId, to) {
    this.db.prepare("UPDATE owned SET user=?, at=? WHERE guild=? AND char_id=?").run(to, now(), guild, charId);
    this.db.prepare("DELETE FROM party WHERE guild=? AND char_id=?").run(guild, charId);
  }

  release(guild, charId) {
    this.db.prepare("DELETE FROM owned WHERE guild=? AND char_id=?").run(guild, charId);
    this.db.prepare("DELETE FROM party WHERE guild=? AND char_id=?").run(guild, charId);
  }

  ownedBy(guild, user) {
    return this.db.prepare("SELECT char_id FROM owned WHERE guild=? AND user=? ORDER BY at").all(guild, user).map((r) => r.char_id);
  }

  taken(guild) {
    return new Set(this.db.prepare("SELECT char_id FROM owned WHERE guild=?").all(guild).map((r) => r.char_id));
  }

  wish(guild, user, charId, on) {
    if (on) this.db.prepare("INSERT OR IGNORE INTO wishes VALUES (?, ?, ?)").run(guild, user, charId);
    else this.db.prepare("DELETE FROM wishes WHERE guild=? AND user=? AND char_id=?").run(guild, user, charId);
  }

  wishes(guild, user) {
    return this.db.prepare("SELECT char_id FROM wishes WHERE guild=? AND user=?").all(guild, user).map((r) => r.char_id);
  }

  wishers(guild, charId) {
    return this.db.prepare("SELECT user FROM wishes WHERE guild=? AND char_id=?").all(guild, charId).map((r) => r.user);
  }

  setParty(guild, user, slot, charId = null) {
    this.db.prepare("DELETE FROM party WHERE guild=? AND user=? AND slot=?").run(guild, user, slot);
    if (charId !== null) {
      this.db.prepare("DELETE FROM party WHERE guild=? AND user=? AND char_id=?").run(guild, user, charId);
      this.db.prepare("INSERT INTO party VALUES (?, ?, ?, ?)").run(guild, user, slot, charId);
    }
  }

  party(guild, user) {
    return new Map(this.db.prepare("SELECT slot, char_id FROM party WHERE guild=? AND user=?").all(guild, user).map((r) => [r.slot, r.char_id]));
  }

  addRoll(messageId, guild, channel, charId, roller) {
    this.db.prepare("INSERT OR REPLACE INTO rolls VALUES (?, ?, ?, ?, ?, ?, NULL)").run(messageId, guild, channel, charId, roller, now());
  }

  roll(messageId) {
    return this.db.prepare("SELECT message_id, guild, channel, char_id, roller, at, claimed_by FROM rolls WHERE message_id=?").get(messageId) ?? null;
  }

  latestRoll(channel) {
    return this.db.prepare("SELECT message_id, guild, channel, char_id, roller, at, claimed_by FROM rolls WHERE channel=? ORDER BY at DESC LIMIT 1").get(channel) ?? null;
  }

  /** True if this call took the roll (first one wins). */
  markClaimed(messageId, user) {
    return Number(this.db.prepare("UPDATE rolls SET claimed_by=? WHERE message_id=? AND claimed_by IS NULL").run(user, messageId).changes) === 1;
  }

  log(guild, user, what, charId = null) {
    this.db.prepare("INSERT INTO log VALUES (?, ?, ?, ?, ?)").run(now(), guild, user, what, charId);
  }

  /** [players, owned, rolls, claims] for one community, or all of them. */
  stats(guild = null) {
    const where = guild ? "WHERE guild=?" : "";
    const one = (sql) => Number(this.db.prepare(sql).get(...(guild ? [guild] : [])).n ?? 0);
    return [
      one(`SELECT COUNT(*) n FROM players ${where}`),
      one(`SELECT COUNT(*) n FROM owned ${where}`),
      one(`SELECT COUNT(*) n FROM rolls ${where}`),
      one(`SELECT COUNT(*) n FROM log ${where}${guild ? " AND" : " WHERE"} what='claim'`),
    ];
  }

  recent(limit = 10) {
    return this.db.prepare("SELECT at, what, char_id FROM log ORDER BY at DESC LIMIT ?").all(limit);
  }
}

const now = () => Date.now() / 1000;
