// Every SQL statement the bot runs lives here, one class per area, ported from the Python bot's stores/.
// Same tables, same queries: a database made by one Vectiq works with the others.
import { hamming } from "../imagecheck.js";
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
const now = () => Math.floor(Date.now() / 1000);
const DAY = 86400;

export class InsufficientFunds extends Error {
  constructor(needed, have) {
    super(`needs ${needed}, has ${have}`);
    this.needed = needed;
    this.have = have;
  }
}
export class NotFound extends Error {}
export class SoldOut extends Error {}

/** Per-community key/value settings (guild_settings), JSON-encoded. */
export class SettingsStore {
  constructor(db) { this.db = db; }
  get(gid, key, fallback = null) {
    const r = this.db.one("SELECT value FROM guild_settings WHERE guild_id=? AND key=?", [gid, key]);
    return r ? JSON.parse(r.value) : fallback;
  }
  set(gid, key, value) {
    this.db.execute("INSERT INTO guild_settings (guild_id,key,value) VALUES (?,?,?) ON CONFLICT(guild_id,key) DO UPDATE SET value=excluded.value", [gid, key, JSON.stringify(value)]);
  }
  unset(gid, key) { this.db.execute("DELETE FROM guild_settings WHERE guild_id=? AND key=?", [gid, key]); }
  all(gid) {
    return Object.fromEntries(this.db.all("SELECT key, value FROM guild_settings WHERE guild_id=? ORDER BY key", [gid]).map((r) => [r.key, JSON.parse(r.value)]));
  }
}

/** Dashboard and command changes to config.yaml (config_overrides). */
export class OverrideStore {
  constructor(db) { this.db = db; }
  all() { return Object.fromEntries(this.db.all("SELECT path, value FROM config_overrides").map((r) => [r.path, JSON.parse(r.value)])); }
  set(path, value, by) {
    this.db.execute("INSERT INTO config_overrides (path,value,updated_by,updated_at) VALUES (?,?,?,?) ON CONFLICT(path) DO UPDATE SET value=excluded.value, updated_by=excluded.updated_by, updated_at=excluded.updated_at", [path, JSON.stringify(value), by, now()]);
  }
  clear(path) { return this.db.execute("DELETE FROM config_overrides WHERE path=?", [path]) > 0; }
}

const toCase = (r) => ({ ...r, active: !!r.active });

export class ModerationStore {
  constructor(db) { this.db = db; }
  add(gid, uid, moderator, action, reason = "", { expiresAt = null } = {}) {
    const t = now();
    const id = this.db.insert("INSERT INTO mod_cases (guild_id,user_id,moderator,action,reason,created_at,expires_at) VALUES (?,?,?,?,?,?,?)", [gid, uid, moderator, action, reason, t, expiresAt]);
    return { id, guild_id: gid, user_id: uid, moderator, action, reason, created_at: t, expires_at: expiresAt, active: true };
  }
  get(gid, id) {
    const r = this.db.one("SELECT * FROM mod_cases WHERE guild_id=? AND id=?", [gid, id]);
    return r ? toCase(r) : null;
  }
  forUser(gid, uid, { action = null, activeOnly = false } = {}) {
    let sql = "SELECT * FROM mod_cases WHERE guild_id=? AND user_id=?";
    const args = [gid, uid];
    if (action) { sql += " AND action=?"; args.push(action); }
    if (activeOnly) sql += " AND active=1";
    return this.db.all(sql + " ORDER BY id DESC", args).map(toCase);
  }
  warnings(gid, uid) { return this.forUser(gid, uid, { action: "warn", activeOnly: true }); }
  deactivate(gid, id) { return this.db.execute("UPDATE mod_cases SET active=0 WHERE guild_id=? AND id=? AND active=1", [gid, id]) > 0; }
  clearWarnings(gid, uid) { return this.db.execute("UPDATE mod_cases SET active=0 WHERE guild_id=? AND user_id=? AND action='warn' AND active=1", [gid, uid]); }
  dueExpiries(at = now()) { return this.db.all("SELECT * FROM mod_cases WHERE active=1 AND expires_at IS NOT NULL AND expires_at<=?", [at]).map(toCase); }
  recent(gid, limit = 10) { return this.db.all("SELECT * FROM mod_cases WHERE guild_id=? ORDER BY id DESC LIMIT ?", [gid, limit]).map(toCase); }
}

/** Softbans: kicked again whenever they come back (stores/gate.py). */
/** Bound and normalise the browser's fingerprint before hashing (an untrusted anti-abuse signal). */
export function canonicalFingerprint(raw) {
  if (typeof raw !== "string" || raw.length > 4096) return null;
  let v;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(v) || v.length !== 11 || v[0] !== "v1" || !v[1] || v.some((x) => typeof x !== "string" || x.length > 512 || /[\x00-\x1f]/.test(x))) return null;
  // json.dumps(separators=(",", ":")) escapes non-ASCII; do the same so hashes match the Python bot
  return JSON.stringify(v).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Verification records, one-time web links, device marks and softbans (ideas from GateBot, MIT). */
export class GateStore {
  constructor(db) { this.db = db; this._key = null; }
  /** A random secret kept in the database, so device hashes can't be reversed by guessing IPs. */
  key() {
    if (!this._key) {
      const sql = "SELECT value FROM guild_settings WHERE guild_id='*' AND key='gate:hash_key'";
      if (!this.db.one(sql)) this.db.execute("INSERT OR IGNORE INTO guild_settings (guild_id,key,value) VALUES ('*','gate:hash_key',?)", [JSON.stringify(randomBytes(32).toString("hex"))]);
      this._key = Buffer.from(JSON.parse(this.db.one(sql).value), "hex");
    }
    return this._key;
  }
  deviceHashes(gid, { ip, cookie, fingerprint }) {
    const parts = [fingerprint && `fingerprint:${fingerprint}`, cookie && `cookie:${cookie}`, ip && `ip:${ip}`].filter(Boolean);
    return [...new Set(parts.map((p) => createHmac("sha256", this.key()).update(`${gid}|${p}`).digest("hex")))].sort();
  }
  isVerified(gid, uid) { return !!this.db.one("SELECT 1 FROM verified_members WHERE guild_id=? AND user_id=?", [gid, uid]); }
  isAdult(gid, uid) { return !!this.db.one("SELECT is_adult FROM verified_members WHERE guild_id=? AND user_id=?", [gid, uid])?.is_adult; }
  markVerified(gid, uid, { method, isAdult = false }, db = this.db) {
    db.execute("INSERT INTO verified_members (guild_id,user_id,verified_at,is_adult,method) VALUES (?,?,?,?,?) ON CONFLICT(guild_id,user_id) DO UPDATE SET verified_at=excluded.verified_at, is_adult=MAX(is_adult, excluded.is_adult), method=excluded.method", [gid, uid, now(), isAdult ? 1 : 0, method]);
  }
  /** Record the verification unless any device hash was used in the last `days`. False on a duplicate. */
  tryMarkDeviceVerified(gid, uid, hashes, { days, isAdult, method = "captcha" }) {
    const t = now();
    return this.db.transaction((db) => {
      db.execute("DELETE FROM verify_marks WHERE at <= ?", [t - days * DAY]);
      if (hashes.some((h) => db.one("SELECT 1 FROM verify_marks WHERE guild_id=? AND hash=?", [gid, h]))) return false;
      for (const h of hashes) db.execute("INSERT OR REPLACE INTO verify_marks (guild_id,hash,at) VALUES (?,?,?)", [gid, h, t]);
      this.markVerified(gid, uid, { method, isAdult }, db);
      return true;
    });
  }
  unverify(gid, uid) { return this.db.execute("DELETE FROM verified_members WHERE guild_id=? AND user_id=?", [gid, uid]) > 0; }
  reset(gid) { for (const t of ["verified_members", "verify_links", "verify_marks"]) this.db.execute(`DELETE FROM ${t} WHERE guild_id=?`, [gid]); }
  count(gid) { return this.db.scalar("SELECT COUNT(*) FROM verified_members WHERE guild_id=?", [gid], 0); }
  prune({ markDays, linkMinutes }) {
    this.db.execute("DELETE FROM verify_marks WHERE at <= ?", [now() - markDays * DAY]);
    this.db.execute("DELETE FROM verify_links WHERE created_at <= ?", [now() - Math.max(linkMinutes * 60, 3600)]);
  }
  /** A fresh link replaces the member's older ones, so only the newest works. */
  newLink(gid, uid, channelId = "") {
    const token = randomBytes(24).toString("base64url");
    this.db.transaction((db) => {
      db.execute("DELETE FROM verify_links WHERE guild_id=? AND user_id=?", [gid, uid]);
      db.execute("INSERT INTO verify_links (token,guild_id,user_id,channel_id,created_at) VALUES (?,?,?,?,?)", [token, gid, uid, channelId, now()]);
    });
    return token;
  }
  link(token, minutes) {
    const r = this.db.one("SELECT * FROM verify_links WHERE token=?", [token]);
    return !r || r.created_at < Date.now() / 1000 - minutes * 60 ? null : r;
  }
  claim(token) { return this.db.execute("UPDATE verify_links SET used=1 WHERE token=? AND used=0", [token]) > 0; }
  release(token) { this.db.execute("UPDATE verify_links SET used=0 WHERE token=?", [token]); }
  softban(gid, uid, reason = "", by = "") {
    this.db.execute("INSERT INTO softbans (guild_id,user_id,reason,by_id,kicks,banned_at) VALUES (?,?,?,?,0,?) ON CONFLICT(guild_id,user_id) DO UPDATE SET reason=excluded.reason, by_id=excluded.by_id", [gid, uid, reason, by, now()]);
  }
  isSoftbanned(gid, uid) { return !!this.db.one("SELECT 1 FROM softbans WHERE guild_id=? AND user_id=?", [gid, uid]); }
  addKick(gid, uid) {
    this.db.execute("UPDATE softbans SET kicks=kicks+1 WHERE guild_id=? AND user_id=?", [gid, uid]);
    return this.db.scalar("SELECT kicks FROM softbans WHERE guild_id=? AND user_id=?", [gid, uid], 0);
  }
  unsoftban(gid, uid) { return this.db.execute("DELETE FROM softbans WHERE guild_id=? AND user_id=?", [gid, uid]) > 0; }
  softbans(gid) { return this.db.all("SELECT * FROM softbans WHERE guild_id=? ORDER BY banned_at DESC", [gid]); }
}

/** Pending question-mode challenges (a small sum). */
export class VerificationStore {
  constructor(db) { this.db = db; }
  static makeQuestion(rng = (lo, hi) => randomInt(lo, hi + 1)) {
    const a = rng(2, 12), b = rng(2, 12);
    return [`What is ${a} + ${b}?`, String(a + b)];
  }
  start(gid, uid) {
    const [q, a] = VerificationStore.makeQuestion();
    this.db.execute("INSERT INTO verifications (guild_id,user_id,question,answer,created_at) VALUES (?,?,?,?,?) ON CONFLICT(guild_id,user_id) DO UPDATE SET question=excluded.question, answer=excluded.answer, attempts=0, created_at=excluded.created_at", [gid, uid, q, a, now()]);
    return q;
  }
  pending(gid, uid) { return this.db.one("SELECT question, attempts FROM verifications WHERE guild_id=? AND user_id=?", [gid, uid]); }
  /** ok, wrong, locked or none (no challenge pending). */
  attempt(gid, uid, given, maxAttempts) {
    return this.db.transaction((db) => {
      const r = db.one("SELECT answer, attempts FROM verifications WHERE guild_id=? AND user_id=?", [gid, uid]);
      if (!r) return "none";
      if (r.attempts >= maxAttempts) return "locked";
      const x = Buffer.from(r.answer), y = Buffer.from(String(given).trim());
      if (x.length === y.length && timingSafeEqual(x, y)) {
        db.execute("DELETE FROM verifications WHERE guild_id=? AND user_id=?", [gid, uid]);
        return "ok";
      }
      db.execute("UPDATE verifications SET attempts=attempts+1 WHERE guild_id=? AND user_id=?", [gid, uid]);
      return r.attempts + 1 >= maxAttempts ? "locked" : "wrong";
    });
  }
  clear(gid, uid) { this.db.execute("DELETE FROM verifications WHERE guild_id=? AND user_id=?", [gid, uid]); }
}

const ensureWallet = (db, gid, uid, start) => db.execute("INSERT OR IGNORE INTO wallets (guild_id,user_id,balance) VALUES (?,?,?)", [gid, uid, start]);
const logTx = (db, gid, uid, amount, reason, at = now()) => db.execute("INSERT INTO transactions (guild_id,user_id,amount,reason,created_at) VALUES (?,?,?,?,?)", [gid, uid, amount, reason, at]);

export class EconomyStore {
  constructor(db) { this.db = db; }
  wallet(gid, uid, { start = 0 } = {}) {
    ensureWallet(this.db, gid, uid, start);
    const r = this.db.one("SELECT balance, bank, daily_streak FROM wallets WHERE guild_id=? AND user_id=?", [gid, uid]);
    return { userId: uid, balance: r.balance, bank: r.bank, dailyStreak: r.daily_streak, total: r.balance + r.bank };
  }
  /** Add (or remove, if negative). Throws InsufficientFunds rather than going below 0. Returns the new cash. */
  adjust(gid, uid, amount, reason, { start = 0 } = {}) {
    return this.db.transaction((db) => {
      ensureWallet(db, gid, uid, start);
      const have = db.scalar("SELECT balance FROM wallets WHERE guild_id=? AND user_id=?", [gid, uid], 0);
      if (have + amount < 0) throw new InsufficientFunds(-amount, have);
      db.execute("UPDATE wallets SET balance=balance+? WHERE guild_id=? AND user_id=?", [amount, gid, uid]);
      logTx(db, gid, uid, amount, reason);
      return have + amount;
    });
  }
  transfer(gid, sender, receiver, amount, { start = 0 } = {}) {
    if (amount <= 0 || sender === receiver) throw new RangeError("amount must be positive and the receiver someone else");
    this.db.transaction((db) => {
      for (const u of [sender, receiver]) ensureWallet(db, gid, u, start);
      const have = db.scalar("SELECT balance FROM wallets WHERE guild_id=? AND user_id=?", [gid, sender], 0);
      if (have < amount) throw new InsufficientFunds(amount, have);
      db.execute("UPDATE wallets SET balance=balance-? WHERE guild_id=? AND user_id=?", [amount, gid, sender]);
      db.execute("UPDATE wallets SET balance=balance+? WHERE guild_id=? AND user_id=?", [amount, gid, receiver]);
      const t = now();
      logTx(db, gid, sender, -amount, `pay ${receiver}`, t);
      logTx(db, gid, receiver, amount, `pay from ${sender}`, t);
    });
  }
  deposit(gid, uid, amount) { this.#move(gid, uid, amount, true); }
  withdraw(gid, uid, amount) { this.#move(gid, uid, amount, false); }
  #move(gid, uid, amount, toBank) {
    if (amount <= 0) throw new RangeError("amount must be positive");
    const [src, dst] = toBank ? ["balance", "bank"] : ["bank", "balance"];
    this.db.transaction((db) => {
      const have = db.scalar(`SELECT ${src} FROM wallets WHERE guild_id=? AND user_id=?`, [gid, uid], 0);
      if (have < amount) throw new InsufficientFunds(amount, have);
      db.execute(`UPDATE wallets SET ${src}=${src}-?, ${dst}=${dst}+? WHERE guild_id=? AND user_id=?`, [amount, amount, gid, uid]);
    });
  }
  leaderboard(gid, limit = 10) {
    return this.db.all("SELECT user_id, balance, bank FROM wallets WHERE guild_id=? ORDER BY balance+bank DESC, user_id LIMIT ?", [gid, limit]).map((r) => ({ userId: r.user_id, total: r.balance + r.bank }));
  }
  history(gid, uid, limit = 10) {
    return this.db.all("SELECT amount, reason, created_at FROM transactions WHERE guild_id=? AND user_id=? ORDER BY id DESC LIMIT ?", [gid, uid, limit]);
  }
  /** [paid, streak], or [null, secondsToWait] when too early. */
  claimDaily(gid, uid, { amount, bonus, cap, start = 0, at = now() }) {
    return this.db.transaction((db) => {
      ensureWallet(db, gid, uid, start);
      const r = db.one("SELECT daily_at, daily_streak FROM wallets WHERE guild_id=? AND user_id=?", [gid, uid]);
      const since = at - r.daily_at;
      if (r.daily_at && since < DAY) return [null, DAY - since];
      const streak = r.daily_at && since < 2 * DAY ? r.daily_streak + 1 : 1;
      const paid = amount + bonus * Math.min(streak - 1, cap);
      db.execute("UPDATE wallets SET balance=balance+?, daily_at=?, daily_streak=? WHERE guild_id=? AND user_id=?", [paid, at, streak, gid, uid]);
      logTx(db, gid, uid, paid, "daily", at);
      return [paid, streak];
    });
  }
  /** [paid, 0], or [null, secondsToWait] while on cooldown. */
  claimWork(gid, uid, { low, high, cooldown, start = 0, at = now(), rng = Math.random }) {
    return this.db.transaction((db) => {
      ensureWallet(db, gid, uid, start);
      const last = db.scalar("SELECT work_at FROM wallets WHERE guild_id=? AND user_id=?", [gid, uid], 0);
      if (last && at - last < cooldown) return [null, cooldown - (at - last)];
      const paid = low + Math.floor(rng() * (high - low + 1));
      db.execute("UPDATE wallets SET balance=balance+?, work_at=? WHERE guild_id=? AND user_id=?", [paid, at, gid, uid]);
      logTx(db, gid, uid, paid, "work", at);
      return [paid, 0];
    });
  }
  addItem(gid, name, price, description = "", roleId = null, stock = null) {
    const id = this.db.insert("INSERT INTO shop_items (guild_id,name,price,description,role_id,stock) VALUES (?,?,?,?,?,?)", [gid, name, price, description, roleId, stock]);
    return { id, name, price, description, role_id: roleId, stock };
  }
  removeItem(gid, name) { return this.db.execute("DELETE FROM shop_items WHERE guild_id=? AND name=? COLLATE NOCASE", [gid, name]) > 0; }
  shop(gid) { return this.db.all("SELECT * FROM shop_items WHERE guild_id=? ORDER BY price, name", [gid]); }
  /** Charge, take stock and add to the inventory, atomically. */
  buy(gid, uid, name, { start = 0 } = {}) {
    return this.db.transaction((db) => {
      const item = db.one("SELECT * FROM shop_items WHERE guild_id=? AND name=? COLLATE NOCASE", [gid, name]);
      if (!item) throw new NotFound(name);
      if (item.stock !== null && item.stock <= 0) throw new SoldOut("out of stock");
      ensureWallet(db, gid, uid, start);
      const have = db.scalar("SELECT balance FROM wallets WHERE guild_id=? AND user_id=?", [gid, uid], 0);
      if (have < item.price) throw new InsufficientFunds(item.price, have);
      db.execute("UPDATE wallets SET balance=balance-? WHERE guild_id=? AND user_id=?", [item.price, gid, uid]);
      if (item.stock !== null) db.execute("UPDATE shop_items SET stock=stock-1 WHERE id=?", [item.id]);
      db.execute("INSERT INTO inventory (guild_id,user_id,item_id) VALUES (?,?,?) ON CONFLICT(guild_id,user_id,item_id) DO UPDATE SET quantity=quantity+1", [gid, uid, item.id]);
      logTx(db, gid, uid, -item.price, `bought ${item.name}`);
      return item;
    });
  }
  inventory(gid, uid) {
    return this.db.all("SELECT s.name, i.quantity FROM inventory i JOIN shop_items s ON s.id=i.item_id WHERE i.guild_id=? AND i.user_id=? ORDER BY s.name", [gid, uid]);
  }
}

export const xpForLevel = (level) => { let t = 0; for (let n = 0; n < level; n++) t += 5 * n * n + 50 * n + 100; return t; };
export const levelForXp = (xp) => { let l = 0; while (xp >= xpForLevel(l + 1)) l++; return l; };
export function rank(userId, xp, level, messages, position = 0) {
  return { userId, xp, level, messages, position, intoLevel: xp - xpForLevel(level), levelSpan: xpForLevel(level + 1) - xpForLevel(level) };
}

export class LevelStore {
  constructor(db) { this.db = db; }
  /** [rank, leveledUp], or null while on cooldown. */
  award(gid, uid, { xpMin, xpMax, cooldown, at = Date.now() / 1000, rng = Math.random }) {
    const amount = xpMin + Math.floor(rng() * (xpMax - xpMin + 1));
    return this.db.transaction((db) => {
      let row = db.one("SELECT xp, level, messages, last_xp_at FROM levels WHERE guild_id=? AND user_id=?", [gid, uid]);
      if (!row) {
        db.execute("INSERT INTO levels (guild_id,user_id) VALUES (?,?)", [gid, uid]);
        row = { xp: 0, level: 0, messages: 0, last_xp_at: 0 };
      }
      if (at - row.last_xp_at < cooldown) {
        db.execute("UPDATE levels SET messages=messages+1 WHERE guild_id=? AND user_id=?", [gid, uid]);
        return null;
      }
      const xp = row.xp + amount;
      const level = levelForXp(xp);
      db.execute("UPDATE levels SET xp=?, level=?, messages=messages+1, last_xp_at=? WHERE guild_id=? AND user_id=?", [xp, level, at, gid, uid]);
      return [rank(uid, xp, level, row.messages + 1), level > row.level];
    });
  }
  addXp(gid, uid, amount) {
    this.db.transaction((db) => {
      db.execute("INSERT OR IGNORE INTO levels (guild_id,user_id) VALUES (?,?)", [gid, uid]);
      const xp = Math.max(0, db.scalar("SELECT xp FROM levels WHERE guild_id=? AND user_id=?", [gid, uid], 0) + amount);
      db.execute("UPDATE levels SET xp=?, level=? WHERE guild_id=? AND user_id=?", [xp, levelForXp(xp), gid, uid]);
    });
    return this.rank(gid, uid);
  }
  rank(gid, uid) {
    const r = this.db.one("SELECT xp, level, messages FROM levels WHERE guild_id=? AND user_id=?", [gid, uid]) ?? { xp: 0, level: 0, messages: 0 };
    const ahead = this.db.scalar("SELECT COUNT(*) FROM levels WHERE guild_id=? AND xp>?", [gid, r.xp], 0);
    return rank(uid, r.xp, r.level, r.messages, ahead + 1);
  }
  leaderboard(gid, limit = 10, offset = 0) {
    return this.db.all("SELECT user_id, xp, level, messages FROM levels WHERE guild_id=? ORDER BY xp DESC, user_id LIMIT ? OFFSET ?", [gid, limit, offset]).map((r, i) => rank(r.user_id, r.xp, r.level, r.messages, offset + i + 1));
  }
  count(gid) { return this.db.scalar("SELECT COUNT(*) FROM levels WHERE guild_id=?", [gid], 0); }
  reset(gid, uid) { this.db.execute("DELETE FROM levels WHERE guild_id=? AND user_id=?", [gid, uid]); }
  setReward(gid, level, roleId) {
    this.db.execute("INSERT INTO level_rewards (guild_id,level,role_id) VALUES (?,?,?) ON CONFLICT(guild_id,level) DO UPDATE SET role_id=excluded.role_id", [gid, level, roleId]);
  }
  removeReward(gid, level) { return this.db.execute("DELETE FROM level_rewards WHERE guild_id=? AND level=?", [gid, level]) > 0; }
  rewards(gid) { return new Map(this.db.all("SELECT level, role_id FROM level_rewards WHERE guild_id=? ORDER BY level", [gid]).map((r) => [r.level, r.role_id])); }
}

export class ActivityStore {
  constructor(db) { this.db = db; }
  static today(at = Date.now()) { return new Date(at).toISOString().slice(0, 10); }
  bump(gid, channelId, { messages = 0, joins = 0, leaves = 0, day = null } = {}) {
    this.db.execute("INSERT INTO activity (guild_id,day,channel_id,messages,joins,leaves) VALUES (?,?,?,?,?,?) ON CONFLICT(guild_id,day,channel_id) DO UPDATE SET messages=messages+excluded.messages, joins=joins+excluded.joins, leaves=leaves+excluded.leaves", [gid, day ?? ActivityStore.today(), channelId, messages, joins, leaves]);
  }
  daily(gid, days = 7) { return this.db.all("SELECT day, SUM(messages) m, SUM(joins) j, SUM(leaves) l FROM activity WHERE guild_id=? GROUP BY day ORDER BY day DESC LIMIT ?", [gid, days]); }
  topChannels(gid, limit = 5) { return this.db.all("SELECT channel_id, SUM(messages) m FROM activity WHERE guild_id=? AND channel_id!='' GROUP BY channel_id ORDER BY m DESC LIMIT ?", [gid, limit]); }
}


export class RoleMenuStore {
  constructor(db) { this.db = db; }
  create(gid, channelId, messageId, title) {
    const id = this.db.insert("INSERT INTO role_menus (guild_id,channel_id,message_id,title) VALUES (?,?,?,?)", [gid, channelId, messageId, title]);
    return { id, guild_id: gid, channel_id: channelId, message_id: messageId, title };
  }
  addOption(menuId, emoji, roleId, label = "") {
    this.db.execute("INSERT INTO role_menu_options (menu_id,emoji,role_id,label) VALUES (?,?,?,?)", [menuId, emoji, roleId, label]);
  }
  roleFor(messageId, emoji) {
    return this.db.scalar("SELECT o.role_id FROM role_menu_options o JOIN role_menus m ON m.id=o.menu_id WHERE m.message_id=? AND o.emoji=?", [messageId, emoji], null);
  }
  menus(gid) { return this.db.all("SELECT * FROM role_menus WHERE guild_id=? ORDER BY id", [gid]); }
  delete(gid, id) { return this.db.execute("DELETE FROM role_menus WHERE guild_id=? AND id=?", [gid, id]) > 0; }
}

const toGiveaway = (r) => (r ? { ...r, ended: !!r.ended } : null);
export class GiveawayStore {
  constructor(db) { this.db = db; }
  create(gid, channelId, hostId, prize, winners, endsAt) {
    const id = this.db.insert("INSERT INTO giveaways (guild_id,channel_id,host_id,prize,winners,ends_at) VALUES (?,?,?,?,?,?)", [gid, channelId, hostId, prize, winners, endsAt]);
    return { id, guild_id: gid, channel_id: channelId, host_id: hostId, prize, winners, ends_at: endsAt, ended: false };
  }
  setMessage(id, messageId) { this.db.execute("UPDATE giveaways SET message_id=? WHERE id=?", [messageId, id]); }
  get(id) { return toGiveaway(this.db.one("SELECT * FROM giveaways WHERE id=?", [id])); }
  byMessage(messageId) { return toGiveaway(this.db.one("SELECT * FROM giveaways WHERE message_id=?", [messageId])); }
  active(gid) { return this.db.all("SELECT * FROM giveaways WHERE guild_id=? AND ended=0 ORDER BY ends_at", [gid]).map(toGiveaway); }
  due(at = now()) { return this.db.all("SELECT * FROM giveaways WHERE ended=0 AND ends_at<=?", [at]).map(toGiveaway); }
  enter(id, uid) { return this.db.execute("INSERT OR IGNORE INTO giveaway_entries (giveaway_id,user_id) VALUES (?,?)", [id, uid]) > 0; }
  leave(id, uid) { this.db.execute("DELETE FROM giveaway_entries WHERE giveaway_id=? AND user_id=?", [id, uid]); }
  entries(id) { return this.db.all("SELECT user_id FROM giveaway_entries WHERE giveaway_id=? ORDER BY rowid", [id]).map((r) => r.user_id); }
  /** Mark ended (once) and draw winners. [] if it was already ended or nobody entered. */
  finish(id, rng = Math.random) {
    const r = this.db.transaction((db) => {
      const g = db.one("SELECT winners FROM giveaways WHERE id=? AND ended=0", [id]);
      if (!g) return null;
      db.execute("UPDATE giveaways SET ended=1 WHERE id=?", [id]);
      return { winners: g.winners, pool: db.all("SELECT user_id FROM giveaway_entries WHERE giveaway_id=?", [id]).map((x) => x.user_id) };
    });
    if (!r) return [];
    const pool = [...r.pool];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, Math.min(r.winners, pool.length));
  }
  cancel(id) { return this.db.execute("UPDATE giveaways SET ended=1 WHERE id=? AND ended=0", [id]) > 0; }
}

export class TicketStore {
  constructor(db) { this.db = db; }
  openCount(gid, uid) { return this.db.scalar("SELECT COUNT(*) FROM tickets WHERE guild_id=? AND user_id=? AND status='open'", [gid, uid], 0); }
  create(gid, uid, subject) {
    const t = now();
    const id = this.db.insert("INSERT INTO tickets (guild_id,user_id,subject,created_at) VALUES (?,?,?,?)", [gid, uid, subject, t]);
    return { id, guild_id: gid, channel_id: null, user_id: uid, subject, status: "open", claimed_by: null, created_at: t };
  }
  setChannel(id, channelId) { this.db.execute("UPDATE tickets SET channel_id=? WHERE id=?", [channelId, id]); }
  get(id) { return this.db.one("SELECT * FROM tickets WHERE id=?", [id]); }
  byChannel(channelId) { return this.db.one("SELECT * FROM tickets WHERE channel_id=?", [channelId]); }
  claim(id, staff) { return this.db.execute("UPDATE tickets SET claimed_by=? WHERE id=? AND status='open' AND claimed_by IS NULL", [staff, id]) > 0; }
  close(id, closer) { return this.db.execute("UPDATE tickets SET status='closed', closed_at=?, closed_by=? WHERE id=? AND status='open'", [now(), closer, id]) > 0; }
  log(id, authorId, content) { this.db.execute("INSERT INTO ticket_messages (ticket_id,author_id,content,sent_at) VALUES (?,?,?,?)", [id, authorId, content, now()]); }
  transcript(id) { return this.db.all("SELECT author_id, content, sent_at FROM ticket_messages WHERE ticket_id=? ORDER BY id", [id]); }
  openTickets(gid) { return this.db.all("SELECT * FROM tickets WHERE guild_id=? AND status='open' ORDER BY id", [gid]); }
}

export class AppealStore {
  constructor(db) { this.db = db; }
  start(gid, uid) {
    this.db.execute("UPDATE ban_appeals SET status='cancelled' WHERE user_id=? AND status='drafting'", [uid]);
    const t = now();
    const id = this.db.insert("INSERT INTO ban_appeals (guild_id,user_id,status,created_at) VALUES (?,?,'drafting',?)", [gid, uid, t]);
    return { id, guild_id: gid, user_id: uid, text: "", status: "drafting", created_at: t };
  }
  get(id) { return this.db.one("SELECT * FROM ban_appeals WHERE id=?", [id]); }
  draftOf(uid) { return this.db.one("SELECT * FROM ban_appeals WHERE user_id=? AND status='drafting' ORDER BY id DESC LIMIT 1", [uid]); }
  byMessage(messageId) { return this.db.one("SELECT * FROM ban_appeals WHERE message_id=? AND status='pending'", [messageId]); }
  latest(gid, uid, ...statuses) {
    return this.db.one(`SELECT * FROM ban_appeals WHERE guild_id=? AND user_id=? AND status IN (${statuses.map(() => "?").join(",")}) ORDER BY id DESC LIMIT 1`, [gid, uid, ...statuses]);
  }
  pending(gid) { return this.db.all("SELECT * FROM ban_appeals WHERE guild_id=? AND status='pending' ORDER BY id", [gid]); }
  saveDraft(id, text) { this.db.execute("UPDATE ban_appeals SET text=? WHERE id=? AND status='drafting'", [text, id]); }
  submit(id, text, channelId, messageId) { this.db.execute("UPDATE ban_appeals SET text=?, status='pending', channel_id=?, message_id=? WHERE id=?", [text, channelId, messageId, id]); }
  vote(id, voter, approve) {
    this.db.execute("INSERT INTO ban_appeal_votes (appeal_id,voter_id,approve,at) VALUES (?,?,?,?) ON CONFLICT(appeal_id,voter_id) DO UPDATE SET approve=excluded.approve, at=excluded.at", [id, voter, approve ? 1 : 0, now()]);
    return this.tally(id);
  }
  tally(id) {
    const n = Object.fromEntries(this.db.all("SELECT approve, COUNT(*) AS n FROM ban_appeal_votes WHERE appeal_id=? GROUP BY approve", [id]).map((r) => [r.approve, r.n]));
    return [n[1] ?? 0, n[0] ?? 0];
  }
  decide(id, status) { return this.db.execute("UPDATE ban_appeals SET status=?, decided_at=? WHERE id=? AND status='pending'", [status, now(), id]) > 0; }
  cancel(id) { this.db.execute("UPDATE ban_appeals SET status='cancelled' WHERE id=? AND status='drafting'", [id]); }
}

export class ImageBlockStore {
  constructor(db) { this.db = db; }
  add(gid, hash, note = "", byId = "") {
    this.db.execute("INSERT OR IGNORE INTO image_blocks (guild_id,hash,note,by_id,at) VALUES (?,?,?,?,?)", [gid, hash, String(note).slice(0, 200), byId, now()]);
    return this.db.scalar("SELECT id FROM image_blocks WHERE guild_id=? AND hash=?", [gid, hash]);
  }
  remove(gid, id) { return this.db.execute("DELETE FROM image_blocks WHERE guild_id=? AND id=?", [gid, id]) > 0; }
  list(gid) { return this.db.all("SELECT * FROM image_blocks WHERE guild_id=? ORDER BY id DESC", [gid]); }
  /** The closest blocked picture within `distance` differing bits, or null. */
  match(gid, hash, distance) {
    let best = null;
    for (const r of this.db.all("SELECT id, hash, note FROM image_blocks WHERE guild_id=?", [gid])) {
      const d = hamming(r.hash, hash);
      if (d <= distance && (!best || d < best.distance)) best = { id: r.id, note: r.note, distance: d };
    }
    return best;
  }
}

export class GameStatsStore {
  constructor(db) { this.db = db; }
  record(gid, uid, game, { won = false, drawn = false, score = 0 } = {}) {
    this.db.execute("INSERT INTO game_stats (guild_id,user_id,game,played,won,drawn,score) VALUES (?,?,?,1,?,?,?) ON CONFLICT(guild_id,user_id,game) DO UPDATE SET played=played+1, won=won+excluded.won, drawn=drawn+excluded.drawn, score=score+excluded.score", [gid, uid, game, won ? 1 : 0, drawn ? 1 : 0, score]);
  }
  forUser(gid, uid) { return this.db.all("SELECT game, played, won, drawn, score FROM game_stats WHERE guild_id=? AND user_id=? ORDER BY game", [gid, uid]); }
  leaderboard(gid, game, limit = 10) { return this.db.all("SELECT user_id, played, won, drawn, score FROM game_stats WHERE guild_id=? AND game=? ORDER BY won DESC, score DESC, user_id LIMIT ?", [gid, game, limit]); }
}

export class Stores {
  constructor(db) {
    this.settings = new SettingsStore(db);
    this.overrides = new OverrideStore(db);
    this.moderation = new ModerationStore(db);
    this.gate = new GateStore(db);
    this.economy = new EconomyStore(db);
    this.levels = new LevelStore(db);
    this.activity = new ActivityStore(db);
    this.roleMenus = new RoleMenuStore(db);
    this.giveaways = new GiveawayStore(db);
    this.tickets = new TicketStore(db);
    this.appeals = new AppealStore(db);
    this.imageBlocks = new ImageBlockStore(db);
    this.games = new GameStatsStore(db);
    this.verification = new VerificationStore(db);
  }
}
