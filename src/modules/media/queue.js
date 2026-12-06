// media/queue.py: the queue is pure logic, no audio, so every rule is easy to test.
export const LOOP_MODES = ["off", "track", "queue"];

/** One song: the page or a direct audio link, plus who asked for it. */
export class Track {
  constructor({ title, url, duration = 0, uploader = "", thumbnail = "", requester = "", requesterName = "", live = false, video = false } = {}) {
    // video: play the picture too (Bot TV), not just the sound
    Object.assign(this, { title, url, duration, uploader, thumbnail, requester, requesterName, live, video });
  }
  length() {
    return this.live ? "live" : this.duration ? clock(this.duration) : "?";
  }
}

/** Seconds as m:ss or h:mm:ss. */
export function clock(seconds) {
  const s = Math.trunc(Math.max(0, Number(seconds) || 0));
  const h = Math.floor(s / 3600), rem = s % 3600, m = Math.floor(rem / 60), sec = rem % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

/** "90", "1:30", "1:02:03", "1m30s", "2m" -> seconds. Throws on anything else. */
export function parseTime(text) {
  const t = String(text).trim().toLowerCase();
  if (t.includes(":")) {
    let total = 0;
    for (const part of t.split(":")) {
      if (!/^\d+$/.test(part)) throw new RangeError(text);
      total = total * 60 + Number(part);
    }
    return total;
  }
  if (/^\d+$/.test(t)) return Number(t);
  const units = { h: 3600, m: 60, s: 1 };
  let total = 0, num = "";
  for (const ch of t) {
    if (/\d/.test(ch)) num += ch;
    else if (units[ch] && num) {
      total += Number(num) * units[ch];
      num = "";
    } else throw new RangeError(text);
  }
  if (num) throw new RangeError(text);
  return total;
}

export class Queue {
  constructor(maxSize = 500) {
    this.maxSize = maxSize;
    this.tracks = [];
    this.history = [];
    this.current = null;
    this.loop = "off";
  }
  get length() { return this.tracks.length; }
  /** Add tracks (at the end, or next up). Returns how many fit. */
  add(tracks, { front = false } = {}) {
    const room = Math.max(0, this.maxSize - this.tracks.length);
    const fits = tracks.slice(0, room);
    if (front) this.tracks.unshift(...fits);
    else this.tracks.push(...fits);
    return fits.length;
  }
  /** Move to the next track and return it. Track loop repeats unless the track was skipped. */
  advance({ skipped = false } = {}) {
    const prev = this.current;
    if (prev) {
      if (this.loop === "track" && !skipped) return prev;
      this.history.push(prev);
      if (this.history.length > 50) this.history.shift();
      if (this.loop === "queue") this.tracks.push(prev);
    }
    this.current = this.tracks.shift() ?? null;
    return this.current;
  }
  /** Go back to the previous track (the current one goes to the front of the queue). */
  back() {
    if (!this.history.length) return null;
    if (this.current) this.tracks.unshift(this.current);
    this.current = null;
    this.tracks.unshift(this.history.pop());
    return this.tracks[0];
  }
  /** Drop everything before position (1 = next up), so it plays next. */
  skipTo(position) {
    if (!(1 <= position && position <= this.tracks.length)) throw new RangeError(String(position));
    for (let i = 0; i < position - 1; i++) {
      const t = this.tracks.shift();
      if (this.loop === "queue") this.tracks.push(t);
    }
  }
  remove(position) {
    if (!(1 <= position && position <= this.tracks.length)) throw new RangeError(String(position));
    return this.tracks.splice(position - 1, 1)[0];
  }
  move(src, dest) {
    if (!(1 <= src && src <= this.tracks.length && 1 <= dest && dest <= this.tracks.length)) throw new RangeError(`${src},${dest}`);
    const t = this.remove(src);
    this.tracks.splice(dest - 1, 0, t);
    return t;
  }
  shuffle(rng = Math.random) {
    for (let i = this.tracks.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [this.tracks[i], this.tracks[j]] = [this.tracks[j], this.tracks[i]];
    }
  }
  clear() {
    const n = this.tracks.length;
    this.tracks = [];
    return n;
  }
  dedupe() {
    const seen = new Set();
    const out = [];
    for (const t of this.tracks) {
      if (!seen.has(t.url)) {
        seen.add(t.url);
        out.push(t);
      }
    }
    const removed = this.tracks.length - out.length;
    this.tracks = out;
    return removed;
  }
  removeBy(requester) {
    const before = this.tracks.length;
    this.tracks = this.tracks.filter((t) => t.requester !== requester);
    return before - this.tracks.length;
  }
  totalSeconds() { return this.tracks.reduce((n, t) => n + (t.duration || 0), 0); }
  page(n, size = 10) {
    const start = (n - 1) * size;
    return this.tracks.slice(start, start + size).map((t, i) => [start + i + 1, t]);
  }
}
