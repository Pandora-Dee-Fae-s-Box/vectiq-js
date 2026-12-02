// sentire/toml.py: a small TOML writer (Node ships none), enough for Sentire's config.
const BARE = /^[A-Za-z0-9_-]+$/;
const key = (k) => (BARE.test(k) ? k : JSON.stringify(k));
const isTableList = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === "object" && !Array.isArray(x));

function value(v) {
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : JSON.stringify(v);
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(value).join(", ") + "]";
  if (v && typeof v === "object") return "{ " + Object.entries(v).map(([k, x]) => `${key(k)} = ${value(x)}`).join(", ") + " }";
  throw new TypeError(`can't write ${v === null ? "null" : typeof v} to TOML`);
}

/** Scalars first, then sub-tables, then arrays of tables, as TOML wants. */
export function dumps(data, prefix = "") {
  const lines = [];
  for (const [k, v] of Object.entries(data)) {
    if (v === null || v === undefined || (typeof v === "object" && !Array.isArray(v)) || isTableList(v)) continue;
    lines.push(`${key(k)} = ${value(v)}`);
  }
  let out = lines.join("\n") + (lines.length ? "\n" : "");
  for (const [k, v] of Object.entries(data)) {
    const name = prefix ? `${prefix}.${key(k)}` : key(k);
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const body = dumps(v, name);
      const hasScalars = Object.values(v).some((x) => x !== null && x !== undefined && (typeof x !== "object" || Array.isArray(x)) && !isTableList(x));
      out += hasScalars || !Object.keys(v).length ? `\n[${name}]\n${body}` : body;
    } else if (isTableList(v)) {
      for (const item of v) out += `\n[[${name}]]\n${dumps(item, name)}`;
    }
  }
  return out;
}
