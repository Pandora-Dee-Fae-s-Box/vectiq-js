// Kitsune's moods and spoken lines: the same keyword guesser and sentence breaking as the Rust and Python modules.

export const MOODS = ["happy", "mad", "neutral", "sad", "shy"];

export function moodEmoji(mood) {
  return { happy: "😄", mad: "😠", sad: "😢", shy: "😳" }[mood] ?? "😐";
}

const WORDS = [
  ["happy", ["haha", "hehe", "love it", "awesome", "great", "amazing", "yay", "fun", "nice", "glad", "excited", "wonderful", "best", "congrats", "thank", "happy", "cool", "perfect", "good one", "lol"]],
  ["mad", ["angry", "mad", "annoying", "annoyed", "hate", "spoiler", "ugh", "terrible", "worst", "stupid", "bad take", "seriously", "don't you dare", "furious", "grr", "rude"]],
  ["sad", ["sad", "sorry", "cancelled", "canceled", "miss", "cry", "lonely", "unfortunately", "sigh", "ended", "heartbroken", "tragic", "depressing", "scared", "afraid", "worried"]],
  ["shy", ["blush", "flustered", "embarrass", "stop it", "you're too nice", "you are too nice", "cute", "sweet", "compliment", "shy", "flattering", "my face", "love you", "aww"]],
];

/** `word` somewhere in `text` not straight after a letter, digit or underscore. */
function startsWord(text, word) {
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const before = at > 0 ? text[at - 1] : "";
    if (!before || !/[\p{L}\p{N}_]/u.test(before)) return true;
  }
  return false;
}

/** The mood with the most feeling words in her reply (neutral when none, or on a tie between moods). */
export function guess(text) {
  const low = String(text ?? "").toLowerCase();
  const scores = WORDS.map(([mood, words]) => [mood, words.filter((w) => startsWord(low, w)).length]);
  const best = Math.max(0, ...scores.map(([, n]) => n));
  const top = scores.filter(([, n]) => n === best).map(([m]) => m);
  return best > 0 && top.length === 1 ? top[0] : "neutral";
}

export function parseMood(value, fallback = "happy") {
  const v = String(value ?? "").trim().toLowerCase();
  return MOODS.includes(v) ? v : fallback;
}

/** Sentences: every line break ends one, and so does `.`, `!`, `?` or `…` before a space. */
export function sentences(text) {
  return String(text ?? "")
    .trim()
    .split("\n")
    .flatMap(punctSplit)
    .filter(Boolean);
}

export function punctSplit(line) {
  const out = [];
  let cur = "";
  const chars = [...line.trim()];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    cur += c;
    if ([".", "!", "?", "…"].includes(c) && /\s/.test(chars[i + 1] ?? "")) {
      while (/\s/.test(chars[i + 1] ?? "")) i++;
      out.push(cur.trim());
      cur = "";
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** A reply as spoken lines: sentences, long ones broken at a comma or space before 80 characters. */
export function splitLines(text) {
  return breakLines(sentences(text), 80);
}

/** Sentences as spoken lines: long ones broken at a comma or space before `max` characters. */
export function breakLines(lines, max = 80) {
  const out = [];
  for (const line of lines) {
    let chars = [...line];
    while (chars.length > max) {
      const head = chars.slice(0, max).join("");
      const at = Math.max(head.lastIndexOf(", "), head.lastIndexOf(" "));
      const cutAt = at > Math.floor(max / 3) ? [...head.slice(0, at)].length : max;
      const end = Math.min(cutAt + 1, chars.length);
      out.push(chars.slice(0, end).join("").trim());
      chars = [...chars.slice(end).join("").trim()];
    }
    if (chars.length) out.push(chars.join(""));
  }
  return out;
}
