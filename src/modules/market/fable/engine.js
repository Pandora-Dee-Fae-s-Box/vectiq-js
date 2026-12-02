// Fable's rules (marketplace `fable`, engine.py): the characters, the pull odds, stealing and merging.
// Rules ported from Fable (github.com/ker0olos/fable, MIT): 1-5 stars with the odds 50/30/15/4/1, stealing by
// rating, and five characters of one rating merging into one of the next. The 2,500 characters came from AniList.
import { readFileSync } from "node:fs";

export const ODDS = [[1, 50], [2, 30], [3, 15], [4, 4], [5, 1]];
export const STEAL_BASE = [0, 50, 25, 15, 3, 1];
export const VALUE = [0, 10, 25, 60, 150, 400]; // coins you get when a character is released
export const MERGE_COST = 5;
export const SHOP = new Map([["reset", 150], ["guarantee3", 300], ["guarantee4", 900], ["guarantee5", 2500]]);
export const STAR = "★", EMPTY = "☆";

export function stars(n) {
  const k = Math.min(Math.max(Number(n) || 0, 0), 5);
  return STAR.repeat(k) + EMPTY.repeat(5 - k);
}

export const starRun = (n) => STAR.repeat(Math.min(Math.max(Number(n) || 0, 0), 5));

/** Lowercase words only: "Satoru  Gojou!" -> "satoru gojou" (engine.norm). */
export const norm = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export class Catalog {
  /** @param {{host: string, rows: [number, string, string, string, number][]}} data characters.json */
  constructor(data = JSON.parse(readFileSync(new URL("./data/characters.json", import.meta.url), "utf8"))) {
    this.host = data.host ?? "";
    this.chars = data.rows.map(([id, name, series, pic, stars]) => ({ id, name, series, pic, stars, key: norm(name) }));
    this.byId = new Map(this.chars.map((c) => [c.id, c]));
    this.byStars = new Map(ODDS.map(([s]) => [s, []]));
    for (const c of this.chars) {
      if (!this.byStars.has(c.stars)) this.byStars.set(c.stars, []);
      this.byStars.get(c.stars).push(c);
    }
    this.index = this.chars.map((c) => [norm(c.name), norm(c.series), c]);
  }

  url(c) {
    return this.host + c.pic;
  }

  /** Characters matching `query`: exact name first, then names starting with it, then every word found. */
  find(query, limit = 8) {
    const q = norm(query);
    if (!q) return [];
    const words = q.split(" ");
    const scored = [];
    for (const [name, series, c] of this.index) {
      let score;
      if (name === q) score = 0;
      else if (name.startsWith(q)) score = 1;
      else if (words.every((w) => name.split(" ").includes(w) || name.includes(w))) score = 2;
      else if (words.every((w) => `${name} ${series}`.includes(w))) score = 3;
      else continue;
      scored.push([score, -c.stars, name, c]);
    }
    scored.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
    return scored.slice(0, limit).map((t) => t[3]);
  }

  /** A rating by the pull odds; `atLeast` is a guarantee (the odds of the ratings from there up). */
  rollStars(rng, atLeast = 1) {
    const options = ODDS.filter(([s]) => s >= atLeast);
    const total = options.reduce((n, [, w]) => n + w, 0);
    let x = Math.floor(rng() * total);
    for (const [s, w] of options) {
      if (x < w) return s;
      x -= w;
    }
    return options.at(-1)?.[0] ?? 1;
  }

  /** A random character of that rating, not one in `taken` unless every one is. */
  pick(rng, stars, taken = null) {
    const pool = this.byStars.get(stars) ?? [];
    const free = taken ? pool.filter((c) => !taken.has(c.id)) : pool;
    const from = free.length ? free : pool;
    return from.length ? from[Math.floor(rng() * from.length)] : null;
  }
}

/** Percent: the rating's base chance, plus a bonus when the owner hasn't been around, at most 90. */
export function stealChance(stars, inactiveDays) {
  const base = STEAL_BASE[stars] ?? 0;
  const bonus = inactiveDays > 30 ? 90 : inactiveDays >= 14 ? 50 : inactiveDays >= 7 ? 25 : 0;
  return Math.min(base + bonus, 90);
}

/** [is a new allowance window due, seconds until the current one ends] (engine.window). */
export function window(now, started, hours = 1) {
  const length = hours * 3600;
  if (!started || now - started >= length) return [true, 0];
  return [false, started + length - now];
}

export function wait(seconds) {
  const s = Math.max(0, Math.trunc(seconds));
  const h = Math.trunc(s / 3600), m = Math.trunc((s % 3600) / 60);
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${s}s`;
}

/** The five characters to give up for a `target`-star one: the lowest-sorted of the rating below. */
export function mergeGroup(owned, target, protectedIds = new Set()) {
  if (!(target >= 2 && target <= 5)) return null;
  const pool = owned.filter((c) => c.stars === target - 1 && !protectedIds.has(c.id)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return pool.length >= MERGE_COST ? pool.slice(0, MERGE_COST) : null;
}
