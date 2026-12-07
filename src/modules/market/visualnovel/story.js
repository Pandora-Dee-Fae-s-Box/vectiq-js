// Visual Novel's story.py: the places, her expressions, the system prompt, the mood tag and the keyword
// fallback, plus the text helpers the dialogue box needs. Same lists and wording as the Python/Rust modules.

export const PLACES = [
  ["bridge", "an old iron bridge in a park, under pink autumn trees"],
  ["swing", "a wooden swing at the edge of the park, among tall bushes"],
  ["grove", "a quiet grove of tall red trees"],
  ["path", "a leafy path in the park that leads into the woods"],
  ["greenhouse", "a warm greenhouse full of plants"],
  ["house", "outside a cosy little house"],
  ["table", "a small table, sitting across from each other"],
];
export const PLACE_NAMES = PLACES.map(([name]) => name);
export const MOODS = ["normal", "smile", "smile_2", "delighted", "laugh", "smug", "shocked", "sad", "annoyed", "angry", "sleepy"];
export const DEFAULT_ASSETS = "https://raw.githubusercontent.com/lucky-edgelord/vectiq-marketplace/main/modules/media/visualnovel/assets/";
export const DEFAULT_PERSONA = "Gwen is a sweet, playful girl with silver hair and red glasses. She has a soft spot for the person " +
  "she's talking with and calls them Senpai. She gets flustered easily, but she's clever and teases " +
  "back, loves autumn, books and quiet walks in the park.";
export const ASSET_FILES = [
  "OpenSansEmoji.ttf", "ui/chat.webp",
  ...PLACES.map(([p]) => `backgrounds/${p}.webp`),
  ...MOODS.map((m) => `sprites/${m}.webp`),
];

export function describe(place) {
  return PLACES.find(([name]) => name === place)?.[1] ?? "";
}

/** python's str.capitalize(): first letter up, the rest down. */
export function cap(text) {
  const s = String(text ?? "");
  return s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : "";
}

export function systemPrompt(name, persona, place, user) {
  const at = describe(place) || place;
  const moods = MOODS.map((m) => `[${m}]`).join(", ");
  return `${String(persona ?? "").trim()}\n\n` +
    `You are ${name}, a character in a visual novel. You are talking with ${user}. Right now you are both at ${at}.\n` +
    "Stay in character. Reply in 1 to 4 short sentences of natural speech, no lists, no markdown, no stage directions in asterisks.\n" +
    `Start every reply with your expression in square brackets, one of: ${moods}. For example: [smile] It's nice out here, isn't it?`;
}

const KEYWORDS = [
  ["laugh", ["haha", "hehe", "lol", "funny", "laugh"]],
  ["delighted", ["yay", "amazing", "wonderful", "love it", "so happy", "!!"]],
  ["smug", ["obviously", "of course", "told you", "hmph", "smug"]],
  ["shocked", ["what?!", "wait", "really?", "no way", "whoa", "surprise"]],
  ["sad", ["sorry", "sad", "miss", "lonely", "cry", "unfortunately"]],
  ["annoyed", ["ugh", "seriously", "annoying", "whatever", "sigh"]],
  ["angry", ["angry", "how dare", "stop it", "furious", "idiot"]],
  ["sleepy", ["sleepy", "tired", "yawn", "bed", "late"]],
  ["smile_2", ["blush", "embarrass", "senpai", "cute"]],
  ["smile", ["happy", "glad", "nice", "thank", "sure", "of course"]],
];

/** A leading `[word]` tag: [word, the rest]. */
function tag(reply) {
  const m = /^\s*\[([\w]+)\]\s*/.exec(reply ?? "");
  if (!m) return null;
  return [m[1].toLowerCase(), String(reply).slice(m[0].length)];
}

export function guess(text) {
  const low = String(text ?? "").toLowerCase();
  let best = "normal";
  let hits = 0;
  for (const [mood, words] of KEYWORDS) {
    const n = words.reduce((sum, w) => sum + low.split(w).length - 1, 0);
    if (n > hits) {
      best = mood;
      hits = n;
    }
  }
  return best;
}

/** [mood, text without the tag]. Falls back to keywords when the model forgot the tag. */
export function splitMood(reply) {
  const t = tag(reply);
  if (t) {
    const [word, rest] = t;
    const text = String(rest).trim();
    return MOODS.includes(word) ? [word, text] : [guess(text), text];
  }
  const text = String(reply ?? "").trim();
  return [guess(text), text];
}

/** A place named (or numbered) in `text`. */
export function placeFrom(text) {
  const t = String(text ?? "").trim().toLowerCase();
  if (/^\d+$/.test(t)) {
    const i = Number(t);
    return i >= 1 && i <= PLACES.length ? PLACES[i - 1][0] : null;
  }
  return PLACE_NAMES.find((name) => t.includes(name)) ?? null;
}

/** Markdown would show as symbols on the picture. */
export function clean(text) {
  return String(text ?? "").replace(/[*_`#>]+/g, "").replace(/[ \t]+/g, " ").trim();
}

/** Approximate the width of a line in the dialogue font (the assets' OpenSansEmoji is not installed for librsvg). */
export function textWidth(text, size = 24) {
  let w = 0;
  for (const ch of String(text ?? "")) {
    const code = ch.codePointAt(0);
    if (ch === " ") w += 0.30 * size;
    else if (/[ilI.,'!|:;]/.test(ch)) w += 0.28 * size;
    else if (code >= 0x2e80 || /\p{Extended_Pictographic}/u.test(ch)) w += 1.0 * size;
    else if (/[A-Z]/.test(ch)) w += 0.66 * size;
    else w += 0.55 * size;
  }
  return w;
}

/** Split `text` into lines that fit `width`, like scene.wrap. */
export function wrap(text, width = 518, size = 24) {
  const lines = [];
  for (const para of String(text ?? "").split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const trial = line ? `${line} ${word}` : word;
      if (textWidth(trial, size) <= width || !line) line = trial;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines.filter((l) => l.trim());
}

/** Split `text` into pages that each fit the dialogue box (4 lines, as in scene.paginate). */
export function paginate(text, { size = 24, width = 518, linesPerPage = 4 } = {}) {
  const lines = wrap(clean(text), width, size);
  const pages = [];
  for (let i = 0; i < lines.length; i += linesPerPage) pages.push(lines.slice(i, i + linesPerPage).join("\n"));
  return pages.length ? pages : ["…"];
}
