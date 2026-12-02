// Message helpers, matching the Python bot's utils/embeds.py word for word.

/** A Discord-style embed object; vector-sdk-js renders it as formatted text. */
export function embed(title, description = "", { fields = [], footer = null, timestamp = false } = {}) {
  const e = { title, description: description || undefined, fields: fields.map(([name, value, inline]) => ({ name, value: value || "-", inline: !!inline })) };
  if (footer) e.footer = { text: footer };
  if (timestamp) e.timestamp = new Date().toISOString();
  return e;
}

export const ok = (text) => `✅ ${text}`;
export const fail = (text) => `❌ ${text}`;

/** A display name that never throws, with a short npub as the last resort. */
export function nameOf(user, fallback = "someone") {
  for (const k of ["displayName", "globalName", "username"]) if (user?.[k]) return String(user[k]);
  const id = String(user?.id ?? user?.npub ?? fallback);
  return id.length > 14 ? id.slice(0, 12) + "…" : id;
}

export function short(ident) {
  const s = String(ident);
  return s.length > 14 ? s.slice(0, 12) + "…" : s;
}

/** A plain-text table in a code block (works the same everywhere). */
export function table(rows, header = null) {
  const data = header ? [header, ...rows] : rows;
  if (!data.length) return "";
  const widths = data[0].map((_, i) => Math.max(...data.map((r) => String(r[i]).length)));
  const lines = data.map((r) => r.map((c, i) => String(c).padEnd(widths[i])).join("  ").trimEnd());
  if (header) lines.splice(1, 0, widths.map((w) => "-".repeat(w)).join("  "));
  return "```\n" + lines.join("\n") + "\n```";
}
