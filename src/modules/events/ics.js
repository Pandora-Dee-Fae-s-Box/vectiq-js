// utils/ics.py: iCalendar (.ics) files, so members can add events to Google Calendar, Apple Calendar or Outlook.
import { Buffer } from "node:buffer";

const RRULE = { daily: "FREQ=DAILY", weekly: "FREQ=WEEKLY", biweekly: "FREQ=WEEKLY;INTERVAL=2", monthly: "FREQ=MONTHLY" };

const esc = (text) => String(text).replaceAll("\\", "\\\\").replaceAll(";", "\\;").replaceAll(",", "\\,")
  .replaceAll("\r\n", "\\n").replaceAll("\n", "\\n");

const stamp = (ts) => new Date(Number(ts) * 1000).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");

/** RFC 5545 lines are at most 75 octets; longer ones continue on lines starting with a space. */
function fold(line) {
  const out = [];
  let raw = Buffer.from(line, "utf8");
  while (raw.length > 75) {
    let cut = out.length ? 74 : 75;
    while (cut && (raw[cut] & 0xc0) === 0x80) cut--; // don't split a UTF-8 character
    out.push(raw.subarray(0, cut).toString("utf8"));
    raw = raw.subarray(cut);
  }
  out.push(raw.toString("utf8"));
  return [out[0], ...out.slice(1).map((x) => ` ${x}`)];
}

function vevent(event, { community = "", host = "vectiq" } = {}) {
  const lines = ["BEGIN:VEVENT", `UID:event-${event.id}@${host}`, `DTSTAMP:${stamp(event.created_at || event.starts_at)}`,
    `DTSTART:${stamp(event.starts_at)}`, `DTEND:${stamp(event.ends_at)}`, `SUMMARY:${esc(event.title)}`];
  const desc = `${event.description ?? ""}${community ? `\n\n${community}` : ""}`;
  if (desc.trim()) lines.push(`DESCRIPTION:${esc(desc.trim())}`);
  if (event.location) lines.push(`LOCATION:${esc(event.location)}`);
  if (event.repeat in RRULE) lines.push(`RRULE:${RRULE[event.repeat]}`);
  if (event.status === "cancelled") lines.push("STATUS:CANCELLED");
  for (const minutes of event.remind ?? []) {
    lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${esc(event.title)}`, `TRIGGER:-PT${Math.trunc(minutes)}M`, "END:VALARM");
  }
  lines.push("END:VEVENT");
  return lines;
}

export function calendarFile(events, { name = "Vectiq events", community = "" } = {}) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Vectiq//Events//EN", "CALSCALE:GREGORIAN", `X-WR-CALNAME:${esc(name)}`];
  for (const e of events) lines.push(...vevent(e, { community }));
  lines.push("END:VCALENDAR");
  return Buffer.from(lines.flatMap(fold).join("\r\n") + "\r\n", "utf8");
}
