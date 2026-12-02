// utils/when.py: reading and writing event times the way people type them, in a community's time zone.
// `parseWhen("friday 8pm", tz)`, `"tomorrow at 18:30"`, `"nov 20 7:30pm"`, `"2026-11-20 20:00"`, `"in 2h"`.

export class WhenError extends Error {}

export const REPEATS = ["none", "daily", "weekly", "biweekly", "monthly"];

const WEEKDAYS = Object.fromEntries([
  [["mon", "monday"], 0], [["tue", "tues", "tuesday"], 1], [["wed", "weds", "wednesday"], 2],
  [["thu", "thur", "thurs", "thursday"], 3], [["fri", "friday"], 4], [["sat", "saturday"], 5], [["sun", "sunday"], 6],
].flatMap(([names, i]) => names.map((n) => [n, i])));

const MONTHS = Object.fromEntries([
  ["jan", "january"], ["feb", "february"], ["mar", "march"], ["apr", "april"], ["may"], ["jun", "june"],
  ["jul", "july"], ["aug", "august"], ["sep", "sept", "september"], ["oct", "october"], ["nov", "november"], ["dec", "december"],
].flatMap((names, i) => names.map((n) => [n, i + 1])));

const UNITS = {
  m: 60, min: 60, mins: 60, minute: 60, minutes: 60, h: 3600, hr: 3600, hrs: 3600,
  hour: 3600, hours: 3600, d: 86400, day: 86400, days: 86400, w: 604800, week: 604800, weeks: 604800,
};

const TIME_RE = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/;
const ISO_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:t(\d{1,2}):(\d{2}))?$/;
const SLASH_RE = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/;
const SPAN_RE = /(\d+(?:\.\d+)?)\s*([a-z]+)/g;

/** A known IANA time zone (as typed), or WhenError. */
export function zone(name) {
  const t = String(name ?? "UTC").trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: t });
  } catch {
    throw new WhenError(`unknown time zone '${name}' (try America/New_York, Europe/London, UTC)`);
  }
  return t.toLowerCase() === "utc" ? "UTC" : t;
}

const partFormatters = new Map();
function partFormatter(tz) {
  let f = partFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short",
    });
    partFormatters.set(tz, f);
  }
  return f;
}

/** The wall-clock parts of an instant in tz. */
function parts(ms, tz) {
  const out = {};
  for (const { type, value } of partFormatter(tz).formatToParts(new Date(ms))) if (type !== "literal") out[type] = value;
  return out;
}

/** How far ahead of UTC tz is at this instant, in ms. */
function offset(ms, tz) {
  const p = parts(ms, tz);
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(ms / 1000) * 1000;
}

/** A wall-clock time in tz, as a UTC instant (Python's datetime(..., tzinfo=tz)). */
function localToUtc(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  return guess - offset(guess, tz);
}

const addDays = (date, n) => {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};
const weekdayOf = (date) => (new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay() + 6) % 7;
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function clockOf(tok) {
  if (tok === "noon" || tok === "midday") return [12, 0];
  if (tok === "midnight") return [0, 0];
  const m = TIME_RE.exec(tok);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = Number(m[2] ?? 0), ampm = m[3];
  if (mi > 59) return null;
  if (ampm) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (ampm.startsWith("p") ? 12 : 0);
  } else if (h > 23) return null;
  return [h, mi];
}

/** `2h`, `90m`, `1h30m`, `1.5 hours`, `45` (minutes) -> seconds. */
export function parseSpan(text) {
  const t = String(text).trim().toLowerCase();
  if (/^\d+$/.test(t)) return Number(t) * 60;
  const found = [...t.matchAll(SPAN_RE)];
  if (!found.length || t.replace(SPAN_RE, "").replaceAll("and", "").replaceAll(",", "").trim()) {
    throw new WhenError(`can't read '${text}' as a length of time (try 30m, 2h, 1h30m)`);
  }
  let total = 0;
  for (const [, n, unit] of found) {
    if (!(unit in UNITS)) throw new WhenError(`unknown unit '${unit}'`);
    total += Number(n) * UNITS[unit];
  }
  if (total <= 0) throw new WhenError("must be longer than zero");
  return Math.trunc(total);
}

function realDate(y, m, d, raw) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) throw new WhenError(`'${raw}' isn't a real date`);
  return { year: y, month: m, day: d };
}

/** A start time as typed, read in tz. Raises WhenError with a hint when it can't be read. */
export function parseWhen(text, tz, now = Date.now()) {
  const nowP = parts(now, tz);
  const today = { year: Number(nowP.year), month: Number(nowP.month), day: Number(nowP.day) };
  const nowClock = [Number(nowP.hour), Number(nowP.minute)];
  const raw = text;
  let s = String(text).trim().toLowerCase().replaceAll(",", " ").replace(/\s+/g, " ").trim();
  if (!s) throw new WhenError("say when, e.g. `friday 8pm`, `tomorrow 18:30`, `nov 20 7pm` or `in 2h`");
  if (s === "now") return new Date(Math.floor(now / 1000) * 1000);
  const inM = /^in\s+(.+)$/.exec(s);
  if (inM) return new Date(now + parseSpan(inM[1]) * 1000);

  // glue "8 pm" -> "8pm", drop filler words
  s = s.replace(/(\d)\s+(am|pm|a\.m\.|p\.m\.)\b/g, "$1$2").replaceAll("a.m.", "am").replaceAll("p.m.", "pm");
  const toks = s.split(" ").filter((t) => !["at", "on", "the", "@", "this"].includes(t));

  let date = null;
  let clock = null;
  let yearGiven = false;
  let nxt = false;
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (tok === "next") {
      nxt = true;
    } else if (tok === "today") {
      date = today;
    } else if (tok === "tonight") {
      date = today;
      clock ??= [20, 0];
    } else if (tok === "tomorrow" || tok === "tmrw") {
      date = addDays(today, 1);
    } else if (tok === "morning" || tok === "afternoon" || tok === "evening") {
      clock ??= { morning: [9, 0], afternoon: [15, 0], evening: [19, 0] }[tok];
    } else if (tok in WEEKDAYS) {
      let ahead = (WEEKDAYS[tok] - weekdayOf(today) + 7) % 7;
      if (nxt && ahead === 0) ahead = 7;
      date = addDays(today, ahead);
    } else if (ISO_RE.test(tok)) {
      const m = ISO_RE.exec(tok);
      if (m[4]) clock = [Number(m[4]), Number(m[5])];
      date = realDate(Number(m[1]), Number(m[2]), Number(m[3]), raw);
      yearGiven = true;
    } else if (SLASH_RE.test(tok)) {
      const m = SLASH_RE.exec(tok);
      const y = m[3];
      const year = y ? Number(y) + (y.length === 2 ? 2000 : 0) : today.year;
      date = realDate(year, Number(m[1]), Number(m[2]), raw);
      yearGiven = !!y;
    } else if (tok in MONTHS) {
      const month = MONTHS[tok];
      let day = null;
      const dayRe = /^\d{1,2}(st|nd|rd|th)?$/;
      if (i + 1 < toks.length && dayRe.test(toks[i + 1])) {
        day = Number(/^\d+/.exec(toks[i + 1])[0]);
        i++;
      } else if (i > 0 && dayRe.test(toks[i - 1]) && date === null) {
        day = Number(/^\d+/.exec(toks[i - 1])[0]);
        if (JSON.stringify(clock) === JSON.stringify(clockOf(toks[i - 1]))) clock = null;
      }
      if (day === null) throw new WhenError(`which day of ${tok}? e.g. \`${tok} 20 7pm\``);
      let year = today.year;
      if (i + 1 < toks.length && /^\d{4}$/.test(toks[i + 1])) {
        year = Number(toks[i + 1]);
        yearGiven = true;
        i++;
      }
      date = realDate(year, month, day, raw);
    } else if (/^\d{1,2}(st|nd|rd|th)$/.test(tok)) {
      // handled by the month that follows ("20th nov")
    } else {
      const c = clockOf(tok);
      if (c !== null) {
        // a bare number right before a month name is a day, not a time ("20 nov")
        if (i + 1 < toks.length && toks[i + 1] in MONTHS && /^\d{1,2}$/.test(tok)) continue;
        clock = c;
      } else {
        throw new WhenError(`I don't understand '${tok}' in '${raw}'. Try \`friday 8pm\`, \`tomorrow 18:30\`, \`nov 20 7pm\`, \`2026-11-20 20:00\` or \`in 2h\`.`);
      }
    }
  }

  if (date === null && clock === null) throw new WhenError(`can't find a date or time in '${raw}'`);
  if (date === null) {
    date = today;
    if (clock[0] * 60 + clock[1] <= nowClock[0] * 60 + nowClock[1]) date = addDays(date, 1); // "8pm" after 8pm means tomorrow
  }
  if (clock === null) clock = [12, 0]; // a date alone means midday
  let ms = localToUtc(date.year, date.month, date.day, clock[0], clock[1], tz);
  if (ms < now - 60_000) {
    if (!yearGiven && date.year === today.year && (date.month < today.month || (date.month === today.month && date.day < today.day))) {
      date = { ...date, year: date.year + 1 }; // "jan 3" in December means next year
      ms = localToUtc(date.year, date.month, date.day, clock[0], clock[1], tz);
    } else if (date.year === today.year && date.month === today.month && date.day === today.day && toks.some((t) => t in WEEKDAYS)) {
      date = addDays(date, 7); // "friday 8pm" late on a Friday means next week
      ms = localToUtc(date.year, date.month, date.day, clock[0], clock[1], tz);
    }
  }
  return new Date(ms);
}

/** The next start of a repeating event, keeping the same local wall-clock time across DST changes. */
export function nextOccurrence(start, repeat, tz) {
  const p = parts(Number(start), tz);
  let y = Number(p.year), m = Number(p.month), d = Number(p.day);
  const h = Number(p.hour), mi = Number(p.minute);
  if (repeat === "daily") ({ year: y, month: m, day: d } = addDays({ year: y, month: m, day: d }, 1));
  else if (repeat === "weekly") ({ year: y, month: m, day: d } = addDays({ year: y, month: m, day: d }, 7));
  else if (repeat === "biweekly") ({ year: y, month: m, day: d } = addDays({ year: y, month: m, day: d }, 14));
  else if (repeat === "monthly") {
    if (m === 12) { y++; m = 1; } else m++;
    d = Math.min(d, daysInMonth(y, m));
  } else throw new WhenError(`'${repeat}' doesn't repeat`);
  return new Date(localToUtc(y, m, d, h, mi, tz));
}

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const clockText = (h, mi) => `${h % 12 || 12}:${String(mi).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;

const tzNameFormatters = new Map();
function tzName(ms, tz) {
  let f = tzNameFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" });
    tzNameFormatters.set(tz, f);
  }
  return f.formatToParts(new Date(ms)).find((p) => p.type === "timeZoneName")?.value ?? tz;
}

/** `Fri, Nov 20 · 8:00 PM – 10:00 PM EST` (the end shows its date only when it's another day). */
export function fmtWhen(start, end, tz) {
  const s = parts(Number(start), tz);
  let out = `${s.weekday}, ${MONTH_ABBR[Number(s.month) - 1]} ${Number(s.day)} · ${clockText(Number(s.hour), Number(s.minute))}`;
  if (end !== null && end !== undefined) {
    const e = parts(Number(end), tz);
    out += e.year === s.year && e.month === s.month && e.day === s.day
      ? ` – ${clockText(Number(e.hour), Number(e.minute))}`
      : ` – ${e.weekday}, ${MONTH_ABBR[Number(e.month) - 1]} ${Number(e.day)} · ${clockText(Number(e.hour), Number(e.minute))}`;
  }
  return `${out} ${tzName(Number(start), tz)}`;
}

/** `in 3 days`, `in 2h 15m`, `5m ago`. */
export function fmtRelative(when, now = Date.now()) {
  let secs = Math.trunc((Number(when) - now) / 1000);
  const past = secs < 0;
  secs = Math.abs(secs);
  let text;
  if (secs < 60) text = "under a minute";
  else if (secs < 3600) text = `${Math.floor(secs / 60)}m`;
  else if (secs < 86400) {
    const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60);
    text = m ? `${h}h ${m}m` : `${h}h`;
  } else {
    const d = Math.floor(secs / 86400), rest = secs % 86400;
    text = `${d} day${d === 1 ? "" : "s"}` + (d < 3 && rest >= 3600 ? ` ${Math.floor(rest / 3600)}h` : "");
  }
  return past ? `${text} ago` : `in ${text}`;
}

export function fmtSpan(seconds) {
  const h = Math.floor(Number(seconds) / 3600), m = Math.floor((Number(seconds) % 3600) / 60);
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}
