// vectoria/brain.rs: Vectoria's mind. An Ollama model with Ollama's web search and fetch, her notes on the Vector
// SDKs and WebXDC, and a memory of each person (data/vectoria/vectoria.db, the same tables as the Python module).
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export const MODE_VIDEO = "How you answer now: your reply is spoken aloud by a retro synthesizer voice and shown as subtitles in a short video, so keep it SHORT: two plain sentences, three at the very most, under about 40 words in total. No markdown, no lists, no emoji, no code blocks, no stage directions. Spell out the key idea in words, for example say \"call sendUpdate with a payload\" instead of reading code. If someone needs actual code, say in a sentence what it does and tell them to ask with {prefix}vec for the snippet as text.";
export const MODE_TEXT = "How you answer now: your reply is posted as a chat message. Be clear and to the point: usually a few sentences, at most about 150 words unless they ask for more. Markdown is fine, and put code in fenced code blocks, short and correct. No stage directions.";
export const COMPACT_PROMPT = "You maintain Vectoria's long-term memory of one person she chats with.\nRewrite the memory below so it also covers the new conversation. Keep: the person's name and how they like to be\naddressed, what they are building (bots, Mini Apps, languages, SDKs), their skill level, problems they hit and\nhow they were solved, promises Vectoria made, and anything unresolved. Drop small talk. Write in third person\nabout \"{name}\", as short notes, at most 150 words. Reply with the memory only.\n\nCurrent memory:\n{summary}\n\nNew conversation:\n{transcript}";

export const PERSONA = readFileSync(new URL("./assets/persona.md", import.meta.url), "utf8");

export const tools = () => [
  { type: "function", function: { name: "web_search", description: "Search the web for current information, docs, GitHub repos or API references.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
  { type: "function", function: { name: "web_fetch", description: "Fetch one web page by URL and return its text (use after web_search, or for a given link).", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } } },
];

const cut = (text, max) => [...String(text)].slice(0, max).join("");

/** A JSON POST. Errors read like Python's (`<url> returned 500: ...`, `can't reach <url>: ...`). */
export async function postJson(url, body, key, secs = 180, doFetch = fetch) {
  let r;
  try {
    r = await doFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(secs * 1000),
    });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${url} returned ${r.status}: ${cut(text, 200)}`);
    return text.trim() ? JSON.parse(text) : {};
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error(`can't reach ${url}: ${e.message}`);
    if (String(e.message).includes(" returned ")) throw e;
    throw new Error(`can't reach ${url}: ${e.message}`);
  }
}

// -- her notes ------------------------------------------------------------------------------------------------

const STOP = new Set("a an and are as at be but by can do does for from has have how i if in is it its me my of on or so that the their then there this to up use using was we what when where which who why will with you your about would could should please tell explain".split(/\s+/));

function stem(w) {
  for (const end of ["ing", "ed", "es", "s"]) {
    if (w.endsWith(end) && w.length - end.length >= 3) return w.slice(0, -end.length);
  }
  return w;
}

/** Python's `[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+` over one ASCII token. */
function camel(tok) {
  const c = [...tok];
  const out = [];
  let i = 0;
  const lower = (j) => /[a-z]/.test(c[j] ?? "");
  const upper = (j) => /[A-Z]/.test(c[j] ?? "");
  while (i < c.length) {
    if (lower(i) || (upper(i) && lower(i + 1))) {
      const start = i++;
      while (lower(i)) i++;
      out.push(c.slice(start, i).join(""));
    } else if (upper(i)) {
      const start = i;
      while (upper(i)) i++;
      if (lower(i)) i--; // the last capital starts the next word
      out.push(c.slice(start, i).join(""));
    } else if (/[0-9]/.test(c[i])) {
      const start = i;
      while (/[0-9]/.test(c[i] ?? "")) i++;
      out.push(c.slice(start, i).join(""));
    } else {
      i++;
    }
  }
  return out;
}

/** Search words: lowercased, plurals and -ed/-ing dropped, camelCase names also split. */
export function words(text) {
  const out = new Set();
  for (const tok of String(text).match(/[A-Za-z0-9_]+/g) ?? []) {
    const low = tok.toLowerCase();
    const parts = new Set(camel(tok).map((p) => p.toLowerCase()));
    parts.add(low);
    for (const p of low.split("_")) parts.add(p);
    for (const p of parts) if (p && !STOP.has(p) && [...p].length > 1) out.add(stem(p));
  }
  return out;
}

const NOTE_FILES = ["kb_vector_miniapps.md", "kb_vector_platform.md", "kb_vector_sdk_py.md", "kb_vector_sdk_rust.md", "kb_webxdc.md"]
  .map((f) => readFileSync(new URL(`./assets/${f}`, import.meta.url), "utf8"));

export class Notes {
  constructor(files = NOTE_FILES) {
    this.chunks = [];
    for (const text of files) {
      // re.split(r"(?m)^# ", text)
      const blocks = [""];
      for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
        if (line.startsWith("# ")) blocks.push(line.slice(2));
        else blocks[blocks.length - 1] += line;
      }
      for (const block of blocks) {
        const trimmed = block.trim();
        if (!trimmed) continue;
        const nl = trimmed.indexOf("\n");
        const title = (nl < 0 ? trimmed : trimmed.slice(0, nl)).trim();
        const body = (nl < 0 ? "" : trimmed.slice(nl + 1)).trim();
        if (title) this.chunks.push({ title, body, all: words(`${title} ${body}`), titleWords: words(title) });
      }
    }
  }
  /** The best-matching notes for a question (at most k, within maxChars). */
  context(question, k = 3, maxChars = 3500) {
    const q = words(question);
    const scored = this.chunks.map((ch) => ({ ch, score: intersect(q, ch.all) + 2 * intersect(q, ch.titleWords) })).sort((a, b) => b.score - a.score);
    const out = [];
    let used = 0;
    for (const { ch, score } of scored.slice(0, k)) {
      if (score < 2) break;
      const piece = cut(`[${ch.title}]\n${ch.body}`, Math.max(0, maxChars - used));
      if (piece) {
        used += [...piece].length;
        out.push(piece);
      }
    }
    return out.join("\n\n");
  }
}

function intersect(a, b) {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
}

// -- memory ---------------------------------------------------------------------------------------------------

const SCHEMA = `
CREATE TABLE IF NOT EXISTS turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
    channel TEXT, at REAL NOT NULL, compacted INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS turns_by_user ON turns (user, compacted, id);
CREATE TABLE IF NOT EXISTS memories (user TEXT PRIMARY KEY, summary TEXT NOT NULL, updated_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS replies (
    message_id TEXT PRIMARY KEY, user TEXT NOT NULL, channel TEXT, prompt TEXT NOT NULL, reply TEXT NOT NULL,
    mode TEXT NOT NULL, at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS feedback (
    message_id TEXT NOT NULL, rater TEXT NOT NULL, rating INTEGER NOT NULL, at REAL NOT NULL,
    PRIMARY KEY (message_id, rater));
`;
const now = () => Date.now() / 1000;

export class Store {
  constructor(db) { this.db = db; }
  /** vectoria.db, the same tables as the Python module's. */
  static open(path) {
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(SCHEMA);
    return new Store(db);
  }
  /** [memory, uncompacted turns as [role, content]]. */
  context(user) {
    const memo = this.db.prepare("SELECT summary FROM memories WHERE user=?").get(user)?.summary ?? "";
    const turns = this.db.prepare("SELECT role, content FROM turns WHERE user=? AND compacted=0 ORDER BY id").all(user).map((r) => [r.role, r.content]);
    return [memo, turns];
  }
  append(user, question, answer, channel) {
    const t = now();
    for (const [role, content] of [["user", question], ["assistant", answer]]) {
      this.db.prepare("INSERT INTO turns (user, role, content, channel, at) VALUES (?,?,?,?,?)").run(user, role, content, channel, t);
    }
  }
  uncompacted(user) {
    return this.db.prepare("SELECT id, role, content FROM turns WHERE user=? AND compacted=0 ORDER BY id").all(user).map((r) => [r.id, r.role, r.content]);
  }
  compact(user, summary, upTo) {
    const n = Number(this.db.prepare("UPDATE turns SET compacted=1 WHERE user=? AND compacted=0 AND id<=?").run(user, upTo).changes);
    this.db.prepare("INSERT INTO memories VALUES (?,?,?) ON CONFLICT(user) DO UPDATE SET summary=excluded.summary, updated_at=excluded.updated_at").run(user, summary, now());
    return n;
  }
  memory(user) { return this.context(user)[0]; }
  forget(user) {
    return Number(this.db.prepare("DELETE FROM turns WHERE user=?").run(user).changes) + Number(this.db.prepare("DELETE FROM memories WHERE user=?").run(user).changes);
  }
  forgetAll() { this.db.exec("DELETE FROM turns; DELETE FROM memories;"); }
  logReply(messageId, user, prompt, reply, mode, channel) {
    this.db.prepare("INSERT OR REPLACE INTO replies VALUES (?,?,?,?,?,?,?)").run(messageId, user, channel, prompt, reply, mode, now());
  }
  replyMode(messageId) { return this.db.prepare("SELECT mode FROM replies WHERE message_id=?").get(messageId)?.mode ?? null; }
  rate(messageId, rater, rating) {
    if (this.replyMode(messageId) === null) return false;
    this.db.prepare("INSERT OR REPLACE INTO feedback VALUES (?,?,?,?)").run(messageId, rater, rating, now());
    return true;
  }
  unrate(messageId, rater, rating) {
    this.db.prepare("DELETE FROM feedback WHERE message_id=? AND rater=? AND rating=?").run(messageId, rater, rating);
  }
  stats() {
    const one = (q) => this.db.prepare(q).get()?.n ?? 0;
    return {
      people: one("SELECT COUNT(DISTINCT user) n FROM turns"),
      text: one("SELECT COUNT(*) n FROM replies WHERE mode='text'"),
      video: one("SELECT COUNT(*) n FROM replies WHERE mode='video'"),
      up: one("SELECT COUNT(*) n FROM feedback WHERE rating>0"),
      down: one("SELECT COUNT(*) n FROM feedback WHERE rating<0"),
    };
  }
  recent(n = 8) {
    return this.db.prepare("SELECT r.prompt, r.mode, r.at, COALESCE(SUM(f.rating), 0) score FROM replies r LEFT JOIN feedback f USING (message_id) GROUP BY r.message_id ORDER BY r.at DESC LIMIT ?").all(n)
      .map((r) => ({ prompt: r.prompt, mode: r.mode, at: r.at, score: r.score }));
  }
}

// -- thinking -------------------------------------------------------------------------------------------------

const MAX_TOOL_STEPS = 4;

/** The model, with up to four rounds of web tools; the last round has none, so she answers with what she found. */
export async function chat(s, messages, useTools, doFetch = fetch) {
  const convo = [...messages];
  const offerTools = useTools && s.web && !!s.key;
  for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
    const body = { model: s.model, messages: convo, stream: false };
    const offered = offerTools && step < MAX_TOOL_STEPS;
    if (offered) body.tools = tools();
    const data = await postJson(`${s.host}/api/chat`, body, s.key, 180, doFetch);
    const msg = data?.message ?? {};
    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    if (!calls.length || !offered) {
      const content = typeof msg.content === "string" ? msg.content : msg.content == null ? "" : JSON.stringify(msg.content);
      return content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    }
    convo.push({ role: "assistant", content: msg.content ?? "", tool_calls: calls });
    for (const call of calls) {
      const fn = call?.function ?? {};
      const name = String(fn.name ?? "");
      const content = await tool(s, name, fn.arguments, doFetch);
      convo.push({ role: "tool", tool_name: name, content });
    }
  }
  return "";
}

const textOf = (v) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));

/** Ollama's hosted web_search / web_fetch. Failures go back to the model as text. */
export async function tool(s, name, args, doFetch = fetch) {
  let a = args;
  if (typeof a === "string") {
    try { a = JSON.parse(a || "{}"); } catch { a = {}; }
  }
  if (!a || typeof a !== "object") a = {};
  const api = String(s.webApi ?? "").replace(/\/+$/, "");
  if (name === "web_search") {
    try {
      const d = await postJson(`${api}/api/web_search`, { query: textOf(a.query), max_results: 5 }, s.key, 30, doFetch);
      const hits = (d?.results ?? []).slice(0, 5).map((h) => `${textOf(h.title)}\n${textOf(h.url)}\n${cut(textOf(h.content), 1000)}`);
      return hits.length ? hits.join("\n\n") : "no results";
    } catch (e) {
      return `tool error: ${e.message}`;
    }
  }
  if (name === "web_fetch") {
    try {
      const d = await postJson(`${api}/api/web_fetch`, { url: textOf(a.url) }, s.key, 30, doFetch);
      const page = `${textOf(d?.title)}\n${cut(textOf(d?.content), 5000)}`.trim();
      return page || "empty page";
    } catch (e) {
      return `tool error: ${e.message}`;
    }
  }
  return `unknown tool ${name}`;
}
