// utils/durations.py: "90m", "1h30m", "2d" -> seconds; a bare number means minutes.
export class DurationError extends Error {}

const UNITS = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };
const PART = /(\d+)\s*([smhdw])/gi;

export function parseDuration(text) {
  const t = String(text).trim().toLowerCase();
  if (/^\d+$/.test(t)) return Number(t) * 60;
  const parts = [...t.matchAll(PART)];
  if (!parts.length || t.replace(PART, "").trim()) throw new DurationError(`can't read '${t}' as a duration (try 30m, 2h, 1d12h)`);
  const total = parts.reduce((sum, [, n, u]) => sum + Number(n) * UNITS[u], 0);
  if (total <= 0) throw new DurationError("duration must be positive");
  return total;
}

/** "1d2h", "45m", "12s": the two largest units. */
export function formatDuration(seconds) {
  let s = Math.trunc(seconds);
  if (s < 60) return `${s}s`;
  const out = [];
  for (const [name, size] of [["d", 86400], ["h", 3600], ["m", 60]]) {
    const n = Math.floor(s / size);
    s %= size;
    if (n) out.push(`${n}${name}`);
  }
  return out.slice(0, 2).join("") || "0m";
}
