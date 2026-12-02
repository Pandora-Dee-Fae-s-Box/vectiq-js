// Reaction rules: what triggers a picture, how likely, and which one. A one-to-one port of the marketplace
// module's engine.py (and vectiq-rs's reactions.rs): nothing here talks to Vector.
//
// A rule line (the "Triggers" setting, one per line):
//   happy: yay, hooray, good news
//   sad@80: rip, f in chat        # @80 = this rule fires 80% of the time (default: the module's chance)
//   any: lol, lmao                # "any" picks a random category
// Phrases match whole words (or whole phrases), ignoring case. A line may start with # to switch it off.
import { readFileSync } from "node:fs";

export const CATALOG = JSON.parse(readFileSync(new URL("./catalog.json", import.meta.url), "utf8"));
export const CATEGORIES = Object.keys(CATALOG);

export const EMOJI = {
  angry: "😠", "calm-down": "😌", confused: "😕", dance: "💃", "embarrassed-nervous": "😅",
  happy: "😄", "lunch-break-time": "🍱", misc: "✨", no: "🙅", "pre-exercise": "💪", sad: "😢",
  smug: "😏", surprised: "😲", thinking: "🤔", yes: "👍",
};

// What "a category is mentioned" means in the general mode: the category's own name and a few close words.
export const RELATED = {
  angry: ["angry", "mad", "furious", "annoyed", "rage", "pissed", "irritated", "grr", "pout", "hate this"],
  "calm-down": ["calm down", "relax", "chill", "just kidding", "jk", "joking", "kidding", "it's a joke"],
  confused: ["confused", "confusing", "huh", "what?", "i don't get it", "dont get it", "no idea", "shrug",
    "what do you mean", "wdym", "idk"],
  dance: ["dance", "dancing", "party", "celebrate", "celebration", "let's go", "lets go", "boogie", "groove"],
  "embarrassed-nervous": ["embarrassed", "nervous", "awkward", "blush", "blushing", "sweating", "shy",
    "oops", "my bad", "cringe", "anxious", "yikes"],
  happy: ["happy", "yay", "hooray", "awesome", "great news", "love it", "so good", "cute", "aww", "wonderful",
    "congrats", "congratulations", "excited"],
  "lunch-break-time": ["lunch", "break time", "snack", "dinner", "hungry", "food", "coffee break", "eating",
    "donut", "donuts", "brb food", "time to eat"],
  misc: ["secret", "shh", "shhh", "psst", "sus", "peek", "flex", "pathetic", "tell me more"],
  no: ["no", "nope", "nah", "never", "no way", "hell no", "absolutely not", "denied", "stop", "don't"],
  "pre-exercise": ["good luck", "gl", "you got this", "you can do it", "go for it", "workout", "exercise",
    "gym", "wish me luck", "fighting"],
  sad: ["sad", "cry", "crying", "tears", "depressed", "unhappy", "miss you", "heartbroken", "sob", "rip",
    "bad day", "lonely"],
  smug: ["smug", "told you so", "i told you", "called it", "easy", "too easy", "gotcha", "easy win", "heh",
    "as expected", "obviously"],
  surprised: ["surprised", "shocked", "wow", "omg", "no way", "what the", "wtf", "unbelievable", "whoa",
    "can't believe", "cant believe", "oh my god"],
  thinking: ["thinking", "hmm", "hmmm", "let me think", "i wonder", "pondering", "interesting",
    "thoughts?", "good question", "let's see", "maybe"],
  yes: ["yes", "yep", "yeah", "sure", "okay", "ok", "of course", "agreed", "thumbs up", "sounds good",
    "deal", "roger", "will do", "affirmative"],
};

/** Lowercase, single spaces, trimmed (Python's norm). */
export function norm(text) {
  return String(text ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A phrase to look for in normalised text, as a whole word or anywhere. */
export function phraseRe(phrase, wholeWords = true) {
  const p = norm(phrase);
  if (!p) return null;
  const body = p.split(" ").map(escapeRe).join("\\s+");
  return new RegExp(wholeWords ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body, "u");
}

/** A category from what someone typed: exact, without dashes, or a unique prefix ("emb" -> embarrassed-nervous). */
export function resolveCategory(name) {
  const n = norm(name).replace(/[\s_]/g, "-");
  if (n === "any" || n === "random" || n === "*") return "any";
  if (CATEGORY_SET.has(n)) return n;
  const flat = n.replaceAll("-", "");
  let hits = CATEGORIES.filter((c) => c.replaceAll("-", "") === flat);
  if (!hits.length) hits = CATEGORIES.filter((c) => c.startsWith(n));
  return hits.length === 1 ? hits[0] : null;
}
const CATEGORY_SET = new Set(CATEGORIES);

const splitPhrases = (t) => t.split(/[,;\n]/).map(norm).filter(Boolean);
const stripChance = (head) => head.replace(/@.*/, "");

/** Rules, and a problem per bad line (a bad line is skipped, the others still work). */
export function parseRules(text, wholeWords = true) {
  const rules = [];
  const problems = [];
  String(text ?? "").split(/\r?\n/).forEach((raw, i) => {
    const no = i + 1;
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const at = line.indexOf(":");
    if (at < 0 || !line.slice(at + 1).trim()) {
      problems.push(`line ${no}: expected “category: word, phrase”`);
      return;
    }
    let head = line.slice(0, at);
    let chance = null;
    const m = /^\s*([^@]+?)\s*@\s*(\d+(?:\.\d+)?)\s*%?\s*$/.exec(head);
    if (m) {
      head = m[1];
      chance = Math.min(100, Number(m[2]));
    }
    const category = resolveCategory(head);
    if (category === null) {
      problems.push(`line ${no}: no category called “${head.trim()}”`);
      return;
    }
    const phrases = splitPhrases(line.slice(at + 1));
    const patterns = phrases.map((p) => phraseRe(p, wholeWords)).filter(Boolean);
    rules.push({
      category, phrases, chance, line: no, patterns,
      matches(t) {
        const i = patterns.findIndex((p) => p.test(t));
        return i < 0 ? null : phrases[i];
      },
    });
  });
  return [rules, problems];
}

/** The rules text with `phrase` added under `category` (a new line when the category has none). */
export function addPhrase(text, category, phrase) {
  const source = String(text ?? "");
  const lines = source ? source.replace(/\n$/, "").split(/\r?\n/) : [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const at = raw.indexOf(":");
    if (at < 0 || raw.trim().startsWith("#")) continue;
    if (resolveCategory(stripChance(raw.slice(0, at))) !== category) continue;
    const have = raw.slice(at + 1).split(/[,;]/).map(norm);
    if (!have.includes(norm(phrase))) lines[i] = `${raw.trimEnd().replace(/,+$/, "")}, ${norm(phrase)}`;
    return lines.join("\n");
  }
  lines.push(`${category}: ${norm(phrase)}`);
  return lines.join("\n");
}

/** [new rules text, whether anything was removed]. */
export function removePhrase(text, category, phrase) {
  let done = false;
  const out = [];
  const source = String(text ?? "");
  for (const raw of source ? source.replace(/\n$/, "").split(/\r?\n/) : []) {
    let line = raw;
    const at = raw.indexOf(":");
    if (at >= 0 && !raw.trim().startsWith("#") && resolveCategory(stripChance(raw.slice(0, at))) === category) {
      const items = raw.slice(at + 1).split(/[,;]/).map((p) => p.trim()).filter(Boolean);
      const keep = items.filter((p) => norm(p) !== norm(phrase));
      if (keep.length !== items.length) done = true;
      if (!keep.length) continue;
      line = `${raw.slice(0, at)}: ${keep.join(", ")}`;
    }
    out.push(line);
  }
  return [out.join("\n"), done];
}

/** Turns settings into rules once, then answers "does this message trigger something?". */
export class Matcher {
  static MODES = ["words", "category", "both"];

  constructor(rulesText, { mode = "both", categories = [], wholeWords = true, chance = 30, categoryChance = 15, rng = Math.random } = {}) {
    this.mode = Matcher.MODES.includes(mode) ? mode : "both";
    this.rng = typeof rng === "function" ? rng : Math.random;
    this.chance = Number(chance);
    this.categoryChance = Number(categoryChance);
    const wanted = (categories ?? []).map(resolveCategory).filter((c) => c && c !== "any");
    this.allowed = new Set(wanted.length ? wanted : CATEGORIES);
    [this.rules, this.problems] = parseRules(rulesText, wholeWords);
    this.related = Object.fromEntries(CATEGORIES.map((c) => [
      c,
      [c.replaceAll("-", " "), ...(RELATED[c] ?? [])].map((w) => phraseRe(w, wholeWords)).filter(Boolean),
    ]));
  }

  /** Everything the message would trigger: [category, why, source, chance], before any dice are thrown. */
  candidates(text) {
    const t = norm(text);
    const found = [];
    if (!t) return found;
    if (this.mode !== "category") {
      for (const r of this.rules) {
        const why = r.matches(t);
        if (why) found.push([r.category, why, "words", r.chance ?? this.chance]);
      }
    }
    if (this.mode !== "words") {
      for (const [cat, pats] of Object.entries(this.related)) {
        if (!this.allowed.has(cat)) continue;
        for (const p of pats) {
          const m = p.exec(t);
          if (m) {
            found.push([cat, m[0], "category", this.categoryChance]);
            break;
          }
        }
      }
    }
    return found;
  }

  /** One reaction (or null). Your own trigger words beat the general mode; each candidate gets its own roll. */
  pick(text) {
    const cands = this.candidates(text).map((c, i) => [c, i]);
    cands.sort((a, b) => Number(a[0][2] !== "words") - Number(b[0][2] !== "words") || a[1] - b[1]);
    for (const [[cat0, why, source, chance]] of cands) {
      let cat = cat0;
      if (cat === "any") {
        const all = [...this.allowed].sort();
        cat = all[Math.floor(this.rng() * all.length)] ?? cat;
      } else if (source === "category" && !this.allowed.has(cat)) {
        continue;
      }
      if (chance >= 100 || this.rng() * 100 < chance) return { category: cat, why, source, chance };
    }
    return null;
  }
}

/** A picture of the category that wasn't used lately. */
export function chooseFile(category, recent, { rng = Math.random, names = null } = {}) {
  const pool = [...(names ?? CATALOG[category] ?? [])];
  if (!pool.length) return null;
  const fresh = pool.filter((n) => !recent.includes(n));
  const from = fresh.length ? fresh : pool;
  return from[Math.floor(rng() * from.length)];
}
