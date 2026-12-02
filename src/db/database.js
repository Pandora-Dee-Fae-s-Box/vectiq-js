// SQLite through Node's built-in node:sqlite. The calls are synchronous (one Node thread owns the file),
// so a transaction is just a function run between BEGIN and COMMIT: nothing else can interleave.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { MIGRATIONS } from "./migrations.js";

export class Database {
  /** @param {string} path a file, or ":memory:" */
  constructor(path) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
    this.migrate();
  }

  get version() {
    return this.db.prepare("PRAGMA user_version").get().user_version;
  }

  /** Bring the schema up to date. Each migration runs in its own transaction. */
  migrate() {
    for (let v = this.version; v < MIGRATIONS.length; v++) {
      this.transaction(() => {
        this.db.exec(MIGRATIONS[v]);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  /** Run a statement; returns the number of rows changed. */
  execute(sql, args = []) {
    return Number(this.db.prepare(sql).run(...args).changes);
  }
  /** Insert a row; returns its id. */
  insert(sql, args = []) {
    return Number(this.db.prepare(sql).run(...args).lastInsertRowid);
  }
  one(sql, args = []) {
    return this.db.prepare(sql).get(...args) ?? null;
  }
  all(sql, args = []) {
    return this.db.prepare(sql).all(...args);
  }
  scalar(sql, args = [], fallback = null) {
    const row = this.one(sql, args);
    if (!row) return fallback;
    const v = Object.values(row)[0];
    return v ?? fallback;
  }

  /** Run fn(db) atomically. Throwing rolls back. */
  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn(this);
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  close() {
    this.db.close();
  }
}
