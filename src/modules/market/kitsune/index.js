// Kitsune (marketplace `kitsune`): the Fox Mafia's anime fox-girl. `!kit` answers in text, `!kitsune` in a short
// lip-synced video with subtitles. Per-person memory with compaction, 👍/👎 votes, mood reactions, chat channels,
// and an owner command that gives the bot her name and picture. Same id, settings, commands, wording and kitsune.db
// as the Python module and vectiq-rs.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { nameOf } from "../../../utils/embeds.js";
import { reactionInfo } from "../../../utils/reactions.js";
import { Store } from "./store.js";
import { guess, moodEmoji, MOODS, parseMood, splitLines } from "./text.js";
import { ollamaChat } from "./chat.js";
import { synthesize } from "./speech.js";
import { avatarVideo, Bank, which } from "./video.js";

const log = (...a) => console.log("[kitsune]", ...a);

export const ID = "kitsune";
export const DEFAULT_SPRITES = "https://raw.githubusercontent.com/lucky-edgelord/vectiq-marketplace/main/modules/media/kitsune/sprites/";
const THUMBS = [["👍", 1], ["👎", -1]];
const PROFILE_NAME = "Kitsune";
const PROFILE_ABOUT = "🦊 The Fox Mafia's anime fox-girl. Talk to me with !kit (text) or !kitsune (a short video).";
const MAX_TEXT = 3800;
let moduleBot = null; // the dashboard's panel call has no bot argument; setup remembers it
const TEXT_STYLE =
  "How you answer now: your reply is posted as a chat message, so talk the way you would in a chat: a few " +
  "sentences, at most about 100 words unless they ask for more. Light markdown is fine. No stage directions and " +
  "no *actions*. Stay in character.";
const PERSONA = readFileSync(new URL("./persona.md", import.meta.url), "utf8");
const AVATAR = new URL("./avatar.webp", import.meta.url);
const NOVELAI = "https://text.novelai.net";
const MOODS_UI = ["happy", "mad", "neutral", "sad", "shy"];
const SPRITE_FRAMES = ["open_closed", "open_talk", "blink_closed", "blink_talk"];

const COMPACT_PROMPT = `You maintain Kitsune's long-term memory of one person she chats with.
Rewrite the memory below so it also covers the new conversation. Keep: the person's name and how they like to be
addressed, facts about them, their tastes (anime, manga, genres, characters), opinions, running jokes, promises
and recommendations Kitsune made, and anything unresolved. Drop small talk. Write in third person about "{name}",
as short notes, at most {words} words. Reply with the memory only.

Current memory:
{summary}

New conversation:
{transcript}`;

export const DEFAULTS = {
  ollama_host: "https://ollama.com",
  model: "gpt-oss:120b",
  api_key_env: "OLLAMA_API_KEY",
  novelai_token_env: "NOVELAI_TOKEN",
  voice: "Aurae",
  sprites_url: DEFAULT_SPRITES,
  channels: [],
  chat_channels: [],
  chat_mode: "video",
  allow_dms: false,
  react_mood: true,
  emotion: "keywords",
  compact_after: 8,
  keep_recent: 2,
  video_size: 512,
  subtitles: true,
  lipsync: "smooth",
};

const field = (key, label, type, help = "", extra = {}) => ({ path: `${ID}.${key}`, label, type, help, options: [], restart: false, min: null, max: null, ...extra });
export const FIELDS = [
  field("ollama_host", "Ollama address", "text", "ollama.com (cloud, needs a key) or your own server, like http://localhost:11434"),
  field("model", "Model", "text"),
  field("api_key_env", "Ollama key variable", "text", "Name of the .env variable with the Ollama key", { private: true }),
  field("novelai_token_env", "NovelAI token variable", "text", "Name of the .env variable with the NovelAI token (her voice)", { private: true }),
  field("voice", "NovelAI voice", "text", "The voice seed. Her usual voice is Aurae."),
  field("sprites_url", "Sprite host", "text", "Where her 20 sprite frames are downloaded from, once. A folder path on the bot's computer works too (mood/frame.webp)."),
  field("channels", "Only in these channels", "list", "Names or ids. Leave empty for every channel."),
  field("chat_channels", "Chat in these channels", "list", "She answers every message here, no command needed (replies included)."),
  field("chat_mode", "Answer there with", "enum", "", { options: ["video", "text"] }),
  field("allow_dms", "Answer in DMs", "bool"),
  field("react_mood", "React with her mood", "bool", "Her mood as an emoji on the message she's answering."),
  field("emotion", "How she picks a mood", "enum", "keywords: no download. distilbert: the original model (needs transformers and torch installed).", { options: ["keywords", "distilbert"] }),
  field("compact_after", "Summarise memory after", "int", "", { min: 2, max: 50 }),
  field("keep_recent", "Exchanges kept word for word", "int", "", { min: 0, max: 20 }),
  field("video_size", "Video size (px)", "int", "", { min: 128, max: 512 }),
  field("subtitles", "Subtitles", "bool"),
  field("lipsync", "Lip-sync", "enum", "smooth: 24 fps. neku: 16 fps with three mouth levels.", { options: ["smooth", "neku"] }),
];

/** The module's settings: its defaults, then what config.yaml or the dashboard says under `kitsune:`. */
export function settings(bot) {
  return { ...DEFAULTS, ...(bot.config.get(ID, {}) ?? {}) };
}
const cfg = settings;

const or = (v, d) => (String(v ?? "").trim() ? String(v) : d);
const cut = (text, max) => [...String(text ?? "")].slice(0, max).join("");
const data = (bot) => join(bot.config.dataDir, ID);
const env = (bot, key, dflt) => process.env[or(cfg(bot)[key], dflt)] ?? "";

function listed(c, key) {
  return (Array.isArray(c[key]) ? c[key] : [])
    .map((v) => String(v).toLowerCase())
    .filter((x) => x.trim());
}

function shellHome(p) {
  return p.startsWith("~/") ? join(process.env.HOME ?? "", p.slice(2)) : p;
}

// -- state ---------------------------------------------------------------------------------------------------

const stores = new Map();
function store(bot) {
  const path = join(data(bot), "kitsune.db");
  if (!stores.has(path)) stores.set(path, Store.open(path));
  return stores.get(path);
}

let bankCache = new Map();
let lastError = "";
const chains = new Map();
const compacting = new Set();

/** One exchange at a time per person, in order. */
function serialize(key, fn) {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  chains.set(key, next.catch(() => {}));
  return next;
}

function setError(e) {
  lastError = String(e?.message ?? e ?? "");
}

/** Her sprites as files in the data folder, fetched once from the sprite host (a folder path works too). */
async function spriteDir(bot) {
  const root = join(data(bot), "sprites");
  const base = or(cfg(bot).sprites_url, DEFAULT_SPRITES).trim();
  const web = base.startsWith("http://") || base.startsWith("https://");
  const doFetch = bot.fetch ?? fetch;
  for (const mood of MOODS_UI) {
    for (const name of SPRITE_FRAMES) {
      const dest = join(root, mood, `${name}.webp`);
      try {
        if (statSync(dest).isFile() && statSync(dest).size > 0) continue;
      } catch {
        /* missing */
      }
      mkdirSync(dirname(dest), { recursive: true });
      const fail = (why) => new Error(`couldn't get her sprites from ${base} (${mood}/${name}: ${why})`);
      let bytes;
      if (web) {
        let r;
        try {
          r = await doFetch(`${base.replace(/\/+$/, "")}/${mood}/${name}.webp`, { headers: { "user-agent": "vectiq-kitsune" }, signal: AbortSignal.timeout(30_000) });
        } catch (e) {
          throw fail(e.message);
        }
        if (!r.ok) throw fail(`HTTP Error ${r.status}`);
        bytes = Buffer.from(await r.arrayBuffer()).subarray(0, 5_000_000);
      } else {
        try {
          bytes = readFileSync(join(shellHome(base), mood, `${name}.webp`));
        } catch (e) {
          throw fail(e.message);
        }
      }
      const tmp = dest.replace(/\.webp$/, ".part");
      writeFileSync(tmp, bytes);
      renameSync(tmp, dest);
    }
  }
  return root;
}

/** Her parts, ready: the store, and her sprites at the video size (the first call may download them). */
async function ready(bot) {
  const st = store(bot);
  const dir = await spriteDir(bot);
  const size = (Math.min(512, Math.max(128, Number(cfg(bot).video_size) || 512)) / 2) * 2;
  const key = `${dir}|${size}`;
  if (!bankCache.has(key)) bankCache.set(key, new Bank(dir, size));
  return { store: st, bank: bankCache.get(key) };
}

/** Why a video can't be made right now ("" when it can). */
export function videoProblem(bot) {
  if (!which("ffmpeg") || !which("ffprobe")) return "ffmpeg isn't installed on the bot's computer";
  if (!env(bot, "novelai_token_env", "NOVELAI_TOKEN")) return "no NovelAI token for her voice";
  return "";
}

// -- the model and her voice ----------------------------------------------------------------------------------

function systemPrompt(user, memory, style) {
  let p = style ? `${PERSONA.trim()}\n\n${style}\n\nYou are talking with ${user}.` : `${PERSONA.trim()}\n\nYou are talking with ${user}.`;
  if (memory) p += `\n\nWhat you remember about ${user} from earlier conversations:\n${memory}`;
  return p;
}

const compactAfter = (bot) => Math.max(1, Number(cfg(bot).compact_after) || 8);
const keepRecent = (bot) => Math.min(Math.max(0, Number(cfg(bot).keep_recent) || 0), compactAfter(bot) - 1);

function chat(bot, messages) {
  const c = cfg(bot);
  return ollamaChat(
    { host: or(c.ollama_host, "https://ollama.com"), model: or(c.model, "gpt-oss:120b"), key: env(bot, "api_key_env", "OLLAMA_API_KEY"), doFetch: bot.fetch ?? fetch },
    messages,
  );
}

/** One exchange with the model, in order per person. `style` is extra instructions for this one answer. */
async function think(bot, user, name, text, channel, style) {
  const st = store(bot);
  const reply = await serialize(`think|${user}`, async () => {
    const context = st.context(user);
    const messages = [
      { role: "system", content: systemPrompt(name, context.summary, style) },
      ...context.turns.map((t) => ({ role: t.role, content: t.content })),
      { role: "user", content: text },
    ];
    const answer = await chat(bot, messages);
    if (answer) st.append(user, [["user", text], ["assistant", answer]], channel);
    return answer;
  });
  if (reply && st.context(user).exchanges >= compactAfter(bot)) void compact(bot, user, name).catch((e) => log(`couldn't compact ${user}'s context: ${e.message}`));
  return reply;
}

/** Summarise all but the last keep_recent exchanges into the person's memory. */
async function compact(bot, user, name) {
  if (compacting.has(user)) return false;
  compacting.add(user);
  try {
    const st = store(bot);
    return await serialize(`compact|${user}`, async () => {
      const turns = st.uncompacted(user);
      const users = turns.map((t, i) => [t, i]).filter(([t]) => t.role === "user").map(([, i]) => i);
      const after = compactAfter(bot);
      const keep = keepRecent(bot);
      if (users.length < after) return false;
      const at = keep > 0 ? users[users.length - keep] : turns.length;
      const old = turns.slice(0, at);
      const last = old[old.length - 1];
      if (!last) return false;
      const transcript = old.map((t) => `${t.role === "user" ? name : "Kitsune"}: ${t.content}`).join("\n");
      const memory = st.memory(user);
      const prompt = COMPACT_PROMPT.replaceAll("{name}", name)
        .replaceAll("{words}", "150")
        .replaceAll("{summary}", memory || "(nothing yet)")
        .replaceAll("{transcript}", transcript);
      let summary;
      try {
        summary = await chat(bot, [{ role: "user", content: prompt }]);
      } catch (e) {
        log(`couldn't compact ${user}'s context: ${e.message}`);
        return false;
      }
      if (!summary.trim()) return false;
      const n = st.compact(user, summary.trim(), last.id);
      log(`compacted ${n} messages of ${user}'s context into memory`);
      return true;
    });
  } finally {
    compacting.delete(user);
  }
}

// -- talking --------------------------------------------------------------------------------------------------

function channelIn(message, wanted) {
  const name = String(message.channel?.name ?? "").toLowerCase();
  const id = String(message.channel?.id ?? "").toLowerCase();
  return wanted.some((w) => w === id || name.includes(w));
}

function allowed(bot, message) {
  const c = cfg(bot);
  if (!message.guild) return !!c.allow_dms;
  if (!bot.serves(message.guild)) return false;
  const wanted = listed(c, "channels");
  return !wanted.length || channelIn(message, wanted);
}

async function sendTo(message, payload) {
  if (typeof message.reply === "function") return message.reply(payload);
  return message.channel.send(payload);
}

const replyText = (message, text) => sendTo(message, text);

async function reactMood(message, mood) {
  try {
    await message.react?.(moodEmoji(mood));
  } catch {
    /* reactions are a nicety */
  }
}

/** Her answer to `message`, in text or video. Replies to it carry on the same way. */
async function talk(bot, message, text, mode) {
  text = String(text ?? "").trim();
  if (!text) return null;
  let st, bank;
  try {
    ({ store: st, bank } = await ready(bot));
  } catch (e) {
    setError(e);
    log(`Kitsune isn't ready: ${e.message}`);
    await replyText(message, `🦊 I'm not ready yet: ${e.message}.`).catch(() => {});
    return null;
  }
  const ref = message.reference?.messageId ?? message.reference?.message?.id;
  const said = ref ? st.replyText(String(ref)) : null;
  const prompt = said ? `(Replying to what you said: "${cut(said, 300)}")\n${text}` : text;
  const name = nameOf(message.member ?? message.author, "someone");
  const channel = String(message.channel?.id ?? "");
  let answerMode = mode;
  let note = "";
  if (answerMode === "video") {
    const why = videoProblem(bot);
    if (why) {
      answerMode = "text";
      note = `\n\n-# No video: ${why}.`;
    }
  }
  const react = cfg(bot).react_mood !== false;
  let answer, mood, clip = null, warning = null;
  try {
    if (answerMode === "video") {
      answer = await think(bot, String(message.author.id), name, prompt, channel, "");
      mood = answer ? guess(answer) : "neutral";
      if (answer) {
        if (react) await reactMood(message, mood);
        try {
          clip = await speak(bot, bank, answer, mood);
        } catch (e) {
          log(`no video for this reply: ${e.message}`);
          warning = e.message;
        }
      }
    } else {
      answer = await think(bot, String(message.author.id), name, prompt, channel, TEXT_STYLE);
      mood = answer ? guess(answer) : "neutral";
    }
  } catch (e) {
    setError(e);
    log(`Kitsune: the model didn't answer: ${e.message}`);
    await replyText(message, "🦊 My brain's offline right now (I can't reach the model). Try again in a bit.").catch(() => {});
    return null;
  }
  if (!answer) return null;
  if (answerMode === "text" && react) await reactMood(message, mood);
  if (warning) {
    setError(warning);
    note = `\n\n-# No video: ${cut(warning, 160)}.`;
  }
  let sent;
  if (clip) {
    // the words are in the subtitles, so the video goes alone
    sent = await sendTo(message, { files: [{ attachment: clip, name: "kitsune.mp4" }] });
  } else {
    answerMode = "text";
    sent = await replyText(message, cut(answer + note, MAX_TEXT));
  }
  if (sent?.id) {
    const id = String(sent.id);
    st.logReply(id, String(message.author.id), prompt, answer, mood, channel);
    st.setMode(id, answerMode);
    for (const [emoji] of THUMBS) {
      try {
        await sent.react?.(emoji);
      } catch {
        /* reactions are a nicety */
      }
    }
  }
  return sent;
}

/** Voice each line separately, then the lip-synced video with subtitles. */
async function speak(bot, bank, text, mood) {
  let lines = splitLines(text);
  if (!lines.length) lines = [text];
  const token = env(bot, "novelai_token_env", "NOVELAI_TOKEN");
  const api = process.env.KITSUNE_NOVELAI_URL || NOVELAI;
  const seed = or(cfg(bot).voice, "Aurae");
  const segments = [];
  for (const line of lines) {
    const audio = await synthesize({ token, api, seed, doFetch: bot.fetch ?? fetch }, line);
    segments.push([line, audio]);
  }
  const c = cfg(bot);
  return avatarVideo(bank, segments, mood, or(c.lipsync, "smooth"), c.subtitles !== false);
}

// -- profile --------------------------------------------------------------------------------------------------

async function avatarPng(bot) {
  const path = join(data(bot), "avatar.png");
  if (!existsSync(path)) {
    mkdirSync(data(bot), { recursive: true });
    const sh = (await import("sharp")).default;
    await sh(readFileSync(AVATAR)).png().toFile(path);
  }
  return path;
}

const isKitsune = (bot) => String(bot.config.get("profile.name", "")).trim().toLowerCase() === PROFILE_NAME.toLowerCase();

/** Her name, about text and picture on the bot's account, through the profile settings so they stick. */
async function becomeKitsune(bot, by) {
  const picture = await avatarPng(bot);
  const changes = { "profile.name": PROFILE_NAME, "profile.about": PROFILE_ABOUT, "profile.avatar": picture };
  const merged = { ...bot.config.overrides };
  for (const [path, value] of Object.entries(changes)) {
    bot.stores.overrides.set(path, value, by);
    merged[path] = value;
  }
  bot.config.applyOverrides(merged);
}

function isOwner(bot, message) {
  const owners = bot.config.owners;
  const author = String(message.author?.id ?? "");
  if (owners.length) return owners.some((o) => o.toLowerCase() === author.toLowerCase());
  return !!message.guild && String(message.guild.ownerId ?? "") === author;
}

// -- votes ----------------------------------------------------------------------------------------------------

const vote = (bot, emoji, by) =>
  by === String(bot.client.user?.id) ? null : THUMBS.find(([e]) => e === emoji || e === String(emoji).split(":")[1] || String(emoji).includes(e))?.[1] ?? null;

export default {
  name: ID,
  label: "Kitsune",
  group: "Fun",
  provides: "",
  help: "The Fox Mafia's anime fox-girl: !kit chats in text, !kitsune answers in a lip-synced talking video with subtitles.",
  settings: DEFAULTS,
  meta() {
    return { name: ID, label: "Kitsune", help: this.help, group: "Fun", slot: ID, fields: FIELDS };
  },
  commands: [
    {
      name: "kit",
      help: "Talk to Kitsune (she answers in text)",
      args: ["text:rest?"],
      async run(ctx, text) {
        if (!allowed(ctx.bot, ctx.message)) return;
        if (!String(text ?? "").trim()) return replyText(ctx.message, "🦊 Hm? Say something, kit. `!kit <message>` for text, `!kitsune <message>` for video.");
        await talk(ctx.bot, ctx.message, text, "text");
      },
    },
    {
      name: "kitsune",
      help: "Talk to Kitsune (she answers in a talking video)",
      args: ["text:rest?"],
      async run(ctx, text) {
        if (!allowed(ctx.bot, ctx.message)) return;
        if (!String(text ?? "").trim()) return replyText(ctx.message, "🦊 Hm? Say something, kit. `!kitsune <message>` for video, `!kit <message>` for text.");
        await talk(ctx.bot, ctx.message, text, "video");
      },
    },
    {
      name: "kitmemory",
      help: "What Kitsune remembers about you",
      async run(ctx) {
        if (!allowed(ctx.bot, ctx.message)) return;
        let st;
        try {
          ({ store: st } = await ready(ctx.bot));
        } catch (e) {
          return replyText(ctx.message, `🦊 I'm not ready yet: ${e.message}.`);
        }
        const summary = st.memory(String(ctx.author.id));
        if (summary) return replyText(ctx.message, cut(`🦊 What I remember about you:\n> ${summary}`, MAX_TEXT));
        const n = st.context(String(ctx.author.id)).exchanges;
        return replyText(ctx.message, n > 0 ? `🦊 I've kept our last ${n} exchange(s) in mind, but haven't written them into my notes yet.` : "🦊 Nothing yet, kit. Talk to me!");
      },
    },
    {
      name: "kitforget",
      help: "Make Kitsune forget you",
      async run(ctx) {
        if (!allowed(ctx.bot, ctx.message)) return;
        let st;
        try {
          ({ store: st } = await ready(ctx.bot));
        } catch (e) {
          return replyText(ctx.message, `🦊 I'm not ready yet: ${e.message}.`);
        }
        return replyText(ctx.message, st.forget(String(ctx.author.id)) > 0 ? "🦊 Forgotten. Who are you again?" : "🦊 We haven't even talked yet, kit.");
      },
    },
    {
      name: "kitface",
      help: "Show one of Kitsune's expressions: !kitface [happy|mad|neutral|sad|shy]",
      args: ["mood?"],
      async run(ctx, moodArg) {
        if (!allowed(ctx.bot, ctx.message)) return;
        let bank;
        try {
          ({ bank } = await ready(ctx.bot));
        } catch (e) {
          return replyText(ctx.message, `🦊 I'm not ready yet: ${e.message}.`);
        }
        const mood = parseMood(moodArg ?? "happy", "happy");
        const png = await bank.stillPng(mood);
        return sendTo(ctx.message, { content: `-# ${mood}`, files: [{ attachment: png, name: `${mood}.png` }] });
      },
    },
    {
      name: "kitprofile",
      help: "Owners: give the bot Kitsune's name, about text and picture",
      async run(ctx) {
        if (!allowed(ctx.bot, ctx.message)) return;
        if (!isOwner(ctx.bot, ctx.message)) return replyText(ctx.message, "Only the bot's owners can change the bot's profile.");
        try {
          await becomeKitsune(ctx.bot, String(ctx.author.id));
        } catch (e) {
          return replyText(ctx.message, `❌ Couldn't change the profile: ${e.message}`);
        }
        return replyText(ctx.message, "🦊 Done, I'm Kitsune now. It can take a minute to show everywhere.");
      },
    },
  ],
  events: {
    async messageCreate(bot, message) {
      const author = String(message.author?.id ?? "");
      if (message.author?.bot || author === String(bot.client.user?.id)) return;
      const text = String(message.content ?? "").trim();
      if (!text || text.startsWith(bot.config.prefix) || !allowed(bot, message)) return;
      const ref = message.reference?.messageId ?? message.reference?.message?.id;
      if (ref) {
        // a reply to one of her answers carries on the same way
        const mode = store(bot).mode(String(ref));
        if (mode) return talk(bot, message, text, mode);
      }
      const chatChannels = listed(cfg(bot), "chat_channels");
      if (chatChannels.length && channelIn(message, chatChannels)) {
        return talk(bot, message, text, or(cfg(bot).chat_mode, "video"));
      }
    },
    async messageReactionAdd(bot, reaction, user) {
      const r = reactionInfo(reaction, user);
      const rating = vote(bot, r.emoji, r.userId);
      if (rating) store(bot).rate(r.messageId, r.userId, rating);
    },
    async messageReactionRemove(bot, reaction, user) {
      const r = reactionInfo(reaction, user);
      const rating = vote(bot, r.emoji, r.userId);
      if (rating) store(bot).unrate(r.messageId, r.userId, rating);
    },
  },
  setup(bot, state) {
    state.bot = bot;
    moduleBot = bot;
    lastError = "";
  },
  teardown() { moduleBot = null; },
  dashboardPage: { label: "Kitsune", icon: "🦊", scope: "bot", owner_only: true },
  /** What the dashboard's Kitsune page shows (the same items, notes, latest chats and actions as Rust). */
  async dashboardPanel(guild) {
    void guild;
    const bot = moduleBot;
    if (!bot) return { title: "Kitsune", refresh: 15, sections: [] };
    const c = cfg(bot);
    const key = env(bot, "api_key_env", "OLLAMA_API_KEY");
    const host = or(c.ollama_host, "https://ollama.com");
    const cloud = host.includes("ollama.com");
    const why = videoProblem(bot);
    const st = store(bot);
    const stats = st.stats();
    const items = [
      { label: "Model", value: or(c.model, "gpt-oss:120b"), tone: key || !cloud ? "green" : "red" },
      { label: "API key", value: key ? "set" : "missing", tone: key ? "green" : cloud ? "red" : "amber" },
      { label: "Video", value: why ? "text only" : "ready", tone: why ? "amber" : "green" },
      { label: "People", value: stats.people },
      { label: "Answers", value: `${stats.text} text · ${stats.video} video` },
      { label: "Votes", value: `👍 ${stats.up}  👎 ${stats.down}` },
    ];
    const sections = [{ type: "status", items }];
    const notes = [];
    if (why) notes.push(`No videos yet: ${why}.`);
    if (!key && cloud) notes.push(`Put an Ollama API key in the bot's .env as ${or(c.api_key_env, "OLLAMA_API_KEY")}.`);
    if (lastError) notes.push(`Last problem: ${lastError}`);
    if (notes.length) sections.push({ type: "text", text: notes.join("\n\n") });
    const recent = st.recent(8);
    if (recent.length) {
      sections.push({
        type: "list",
        title: "Latest chats",
        items: recent.map((r) => {
          const when = new Date(r.at * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
          const score = r.score ? ` ${r.score > 0 ? "+" : ""}${r.score}` : "";
          return { title: cut(r.prompt, 120), detail: when, tag: `${r.mode} · ${r.mood}${score}` };
        }),
      });
    }
    const me = isKitsune(bot);
    if (!me) sections.splice(1, 0, { type: "text", text: "The bot isn't called Kitsune yet. “Make the bot Kitsune” gives its Vector account her name, about text and picture." });
    const actions = [];
    if (!me) actions.push({ id: "become", label: "Make the bot Kitsune", kind: "primary", owner: true });
    actions.push({ id: "forget_all", label: "Forget everyone", kind: "danger", owner: true, confirm: "Clear every conversation and memory? Votes are kept." });
    sections.push({ type: "actions", items: actions });
    return { title: "Kitsune", refresh: 15, sections };
  },
  async dashboardAction(action, guild, viewer) {
    void guild;
    const bot = moduleBot;
    if (action === "become") {
      await becomeKitsune(bot, viewer || "dashboard");
      return "Done: the bot is Kitsune now. It can take a minute to show everywhere.";
    }
    if (action === "forget_all") {
      store(bot).forgetAll();
      return "Every conversation and memory is cleared.";
    }
    throw new Error(`unknown action ${action}`);
  },
};

export { MOODS };
