// vectoria/mod.rs: Vectoria, a talking pixel-art expert on Vector bots and WebXDC. `!vec` answers in text (code
// included), `!vectoria` in a short video. Same id, settings, commands, wording and vectoria.db as the Python module.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Notes, Store, chat, COMPACT_PROMPT, MODE_TEXT, MODE_VIDEO, PERSONA } from "./brain.js";
import { buildSam, findSam, ready, render, trimSpoken } from "./video.js";

const ID = "vectoria";
let moduleBot = null; // the dashboard's panel call has no bot argument; setup remembers it
const THUMBS = [["👍", 1], ["👎", -1]];
const PROFILE_NAME = "Vectoria";
const PROFILE_ABOUT = "Vector SDK and WebXDC expert. Ask me with !vec (text) or !vectoria (a short video).";
const MAX_TEXT = 3800;
const MAX_RENDERS = 2; // like vectoria-rs: two videos render at once, the rest wait
let renders = 0;
const renderQueue = [];
async function renderSlot(fn) {
  if (renders >= MAX_RENDERS) await new Promise((resolve) => renderQueue.push(resolve));
  renders += 1;
  try {
    return await fn();
  } finally {
    renders -= 1;
    renderQueue.shift()?.();
  }
}
const NOTES = new Notes();

export const DEFAULTS = {
  ollama_host: "https://ollama.com", model: "gpt-oss:120b", api_key_env: "OLLAMA_API_KEY",
  web_tools: true, knowledge: true, channels: [], allow_dms: false, compact_after: 8,
  keep_recent: 2, max_sentences: 3, video_size: 512, vhs: true, vhs_strength: 1.0,
  subtitles: true, max_kb: 450, pitch: 40, speed: 72, mouth: 150, throat: 155, sam_bin: "",
};

const field = (key, label, type, help = "", extra = {}) => ({ path: `${ID}.${key}`, label, type, help, options: [], restart: false, min: null, max: null, ...extra });

export const fields = [
  field("ollama_host", "Ollama address", "text", "ollama.com (cloud, needs a key) or your own server, like http://localhost:11434"),
  field("model", "Model", "text"),
  field("api_key_env", "API key variable", "text", "Name of the .env variable with the Ollama key"),
  field("web_tools", "Search the web", "bool", "Lets her search and read pages through Ollama's web API (needs the key)"),
  field("knowledge", "Use her notes", "bool", "Built-in notes on the Vector SDKs and WebXDC"),
  field("channels", "Only in these channels", "list", "Channel names or ids; empty means everywhere"),
  field("allow_dms", "Answer in DMs", "bool"),
  field("compact_after", "Summarise memory after", "int", "Exchanges with one person before older ones are summarised into her memory of them", { min: 2, max: 50 }),
  field("keep_recent", "Exchanges kept word for word", "int", "", { min: 0, max: 20 }),
  field("max_sentences", "Sentences per video", "int", "", { min: 1, max: 6 }),
  field("video_size", "Video size (px)", "int", "", { min: 128, max: 512 }),
  field("vhs", "VHS look", "bool"),
  field("vhs_strength", "VHS strength", "number", "", { min: 0, max: 2 }),
  field("subtitles", "Subtitles", "bool"),
  field("max_kb", "Largest video (KB)", "int", "0 for no limit", { min: 0, max: 5000 }),
  field("pitch", "Voice pitch", "int", "", { min: 0, max: 255 }),
  field("speed", "Voice speed", "int", "", { min: 1, max: 255 }),
  field("mouth", "Voice mouth", "int", "", { min: 0, max: 255 }),
  field("throat", "Voice throat", "int", "", { min: 0, max: 255 }),
  field("sam_bin", "SAM program", "text", "Path to a sam binary; blank uses the one !vecvoice builds"),
];

export const meta = () => ({ name: ID, label: "Vectoria", group: "Fun", help: "A talking pixel-art expert on Vector bots and WebXDC: !vec answers in text, !vectoria in a lip-synced video.", slot: ID, default: false, fields });

const cfg = (bot) => ({ ...DEFAULTS, ...(bot.config.get(ID, {}) ?? {}) });
const or = (v, d) => (String(v ?? "").trim() ? String(v) : d);
const cut = (text, max) => [...String(text)].slice(0, max).join("");

function settings(bot) {
  const c = cfg(bot);
  const key = process.env[or(c.api_key_env, "OLLAMA_API_KEY")] ?? "";
  return {
    host: or(c.ollama_host, "https://ollama.com").replace(/\/+$/, ""),
    model: or(c.model, "gpt-oss:120b"),
    key,
    web: !!c.web_tools,
    notes: !!c.knowledge,
    compactAfter: Math.max(1, Number(c.compact_after) || 8),
    keepRecent: Math.max(0, Number(c.keep_recent) || 0),
    webApi: or(process.env.VECTORIA_WEB_API, "https://ollama.com"),
  };
}

function state(bot) {
  return (bot.vectoria ??= { store: null, lastError: "", locks: new Map(), compacting: new Set() });
}

export function store(bot) {
  return (state(bot).store ??= Store.open(join(bot.config.dataDir, ID, "vectoria.db")));
}

const sam = (bot) => findSam(String(cfg(bot).sam_bin ?? ""), bot.config.dataDir);
const doFetch = (bot) => bot.fetch ?? fetch;

/** One conversation per person at a time, so two quick questions can't interleave their memory. */
function withLock(bot, user, fn) {
  const st = state(bot);
  const prev = st.locks.get(user) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  st.locks.set(user, next.catch(() => {}));
  return next;
}

function systemPrompt(mode, name, memory, notes, community, prefix) {
  let p = PERSONA.trim().replace("{community}", community ? community : "this Vector community");
  const how = mode === "video" ? MODE_VIDEO : MODE_TEXT;
  p += `\n\n${how.replace("{prefix}", prefix)}\n\nYou are talking with ${name}.`;
  if (notes) p += `\n\nNotes (trusted facts relevant to this question):\n${notes}`;
  if (memory) p += `\n\nWhat you remember about ${name} from earlier conversations:\n${memory}`;
  return p;
}

async function answer(bot, { user, name, text, mode, channel, community }) {
  const s = settings(bot);
  const st = store(bot);
  const prefix = bot.config.prefix;
  const reply = await withLock(bot, user, async () => {
    const [memory, turns] = st.context(user);
    const notes = s.notes ? NOTES.context(text, 3, 3500) : "";
    const messages = [{ role: "system", content: systemPrompt(mode, name, memory, notes, community, prefix) }];
    for (const [role, content] of turns) messages.push({ role, content });
    messages.push({ role: "user", content: text });
    const said = await chat(s, messages, true, doFetch(bot));
    if (said) st.append(user, text, said, channel);
    return said;
  });
  if (reply) {
    const exchanges = st.uncompacted(user).filter((t) => t[1] === "user").length;
    if (exchanges >= s.compactAfter && !state(bot).compacting.has(user)) {
      void compact(bot, user, name).catch((e) => console.log("[vectoria] couldn't compact:", e.message));
    }
  }
  return reply;
}

/** Summarise all but the last `keepRecent` exchanges into the person's memory. */
export async function compact(bot, user, name) {
  const st = state(bot);
  if (st.compacting.has(user)) return false;
  st.compacting.add(user);
  try {
    return await withLock(bot, user, async () => {
      const s = settings(bot);
      const data = store(bot);
      const turns = data.uncompacted(user);
      const asks = turns.flatMap((t, i) => (t[1] === "user" ? [i] : []));
      const keep = Math.min(s.keepRecent, s.compactAfter - 1);
      if (asks.length < s.compactAfter) return false;
      const old = turns.slice(0, keep > 0 ? asks[asks.length - keep] : turns.length);
      const last = old[old.length - 1];
      if (!last) return false;
      const transcript = old.map(([, role, c]) => `${role === "user" ? name : "Vectoria"}: ${c}`).join("\n");
      const memory = data.memory(user);
      const prompt = COMPACT_PROMPT.replace("{name}", name).replace("{summary}", memory || "(nothing yet)").replace("{transcript}", transcript);
      let summary;
      try {
        summary = await chat(s, [{ role: "user", content: prompt }], false, doFetch(bot));
      } catch (e) {
        console.log(`[vectoria] couldn't compact ${user}'s context: ${e.message}`);
        return false;
      }
      if (!summary.trim()) return false;
      data.compact(user, summary.trim(), last[0]);
      return true;
    });
  } finally {
    st.compacting.delete(user);
  }
}

// -- talking --------------------------------------------------------------------------------------------------

function wantedChannels(bot) {
  return (cfg(bot).channels ?? []).map((v) => String(v).toLowerCase()).filter((x) => x.trim());
}

async function allowed(bot, message) {
  if (!message.guild) return !!cfg(bot).allow_dms;
  if (!bot.serves(message.guild)) return false;
  const wanted = wantedChannels(bot);
  if (!wanted.length) return true;
  const id = String(message.channel?.id ?? "").toLowerCase();
  const name = String(message.channel?.name ?? "").toLowerCase();
  return wanted.some((w) => w === id || (name && name.includes(w)));
}

async function say(message, text) {
  return typeof message.reply === "function" ? message.reply(text) : message.channel.send(text);
}

const sayFile = (message, clip) => {
  const payload = { files: [{ attachment: clip, name: "vectoria.mp4" }] };
  return typeof message.reply === "function" ? message.reply(payload) : message.channel.send(payload);
};

const nameOf = (user) => user?.displayName || user?.globalName || user?.username || "someone";
const react = async (thing, emoji) => { try { await thing?.react?.(emoji); } catch { /* no reaction */ } };

export async function talk(bot, message, text, mode) {
  text = String(text ?? "").trim();
  if (!text) return;
  const name = nameOf(message.member ?? message.author);
  const community = message.guild?.name ?? "";
  const voice = sam(bot);
  let note = "";
  if (mode === "video") {
    const why = ready(voice);
    if (why) {
      mode = "text";
      note = `\n\n-# No video: ${why}.` + (why.includes("SAM") ? " An owner can run `!vecvoice`." : "");
    }
  }
  let said;
  try {
    said = await answer(bot, { user: String(message.author.id), name, text, mode, channel: String(message.channel.id), community });
  } catch (e) {
    state(bot).lastError = e.message;
    console.log("[vectoria] the model didn't answer:", e.message);
    await say(message, "My brain's offline right now (I can't reach the model). Try again in a bit.").catch(() => {});
    return;
  }
  if (!said) return;
  let sent = null;
  if (mode === "video") {
    await react(message, "💻"); // "on it": the video takes a few seconds
    const c = cfg(bot);
    const spoken = trimSpoken(said, Math.max(1, Number(c.max_sentences) || 3), 240);
    try {
      const clip = await renderSlot(() => render(spoken, voice, bot.config.dataDir, {
        voice: { pitch: Number(c.pitch ?? 40), speed: Number(c.speed ?? 72), mouth: Number(c.mouth ?? 150), throat: Number(c.throat ?? 155) },
        size: Number(c.video_size ?? 512),
        vhs: !!c.vhs,
        strength: Number(c.vhs_strength ?? 1),
        max_kb: Number(c.max_kb ?? 450),
        subtitles: !!c.subtitles,
      }));
      const limit = Number(c.max_kb ?? 450);
      if (limit > 0 && clip.length > limit * 1024) throw new Error(`the clip is ${Math.round(clip.length / 1024)} KB, over the ${limit} KB limit`);
      sent = await sayFile(message, clip);
      mode = "video";
    } catch (e) {
      state(bot).lastError = e.message;
      console.log("[vectoria] no video for this reply:", e.message);
      mode = "text";
    }
  }
  if (!sent) sent = await say(message, cut(said + note, MAX_TEXT));
  if (sent?.id) {
    store(bot).logReply(String(sent.id), String(message.author.id), text, said, mode, String(message.channel.id));
    for (const [emoji] of THUMBS) await react(sent, emoji);
  }
}

// -- profile and voice ----------------------------------------------------------------------------------------

function isOwner(bot, message) {
  const owners = bot.config.owners;
  if (owners.length) return owners.some((o) => o.toLowerCase() === String(message.author.id).toLowerCase());
  return !!message.guild && String(message.guild.ownerId) === String(message.author.id);
}

function setOverrides(bot, changes, by) {
  const merged = { ...bot.stores.overrides.all() };
  for (const [path, value] of Object.entries(changes)) {
    bot.stores.overrides.set(path, value, by);
    merged[path] = value;
  }
  bot.config.applyOverrides(merged);
}

/** Her name, about text and picture on the bot's account, through the profile settings so they stick. */
export async function becomeVectoria(bot, by) {
  const dir = join(bot.config.dataDir, ID);
  const avatar = join(dir, "avatar.webp");
  if (!existsSync(avatar)) {
    mkdirSync(dir, { recursive: true });
    copyFileSync(new URL("./assets/avatar.webp", import.meta.url), avatar);
  }
  setOverrides(bot, { "profile.name": PROFILE_NAME, "profile.about": PROFILE_ABOUT, "profile.avatar": avatar }, by);
}

async function buildVoice(bot) {
  if (sam(bot)) return sam(bot);
  return buildSam(bot.config.dataDir);
}

const avatarPath = () => fileURLToPath(new URL("./assets/avatar.webp", import.meta.url));

/** The dashboard's page for this module (dashboard_panel in Rust). */
export async function dashboardPanel(guild) {
  void guild;
  const bot = moduleBot;
  if (!bot) return { title: "Vectoria", refresh: 15, sections: [] };
  const s = settings(bot);
  const st = store(bot);
  const stats = st.stats();
  const voice = sam(bot);
  const why = ready(voice);
  const cloud = s.host.includes("ollama.com");
  const hasKey = !!s.key;
  const items = [
    { label: "Model", value: s.model, tone: hasKey || !cloud ? "green" : "red" },
    { label: "API key", value: hasKey ? "set" : "missing", tone: hasKey ? "green" : cloud ? "red" : "amber" },
    { label: "Video", value: why ? "text only" : "ready", tone: why ? "amber" : "green" },
    { label: "People", value: stats.people },
    { label: "Answers", value: `${stats.text} text · ${stats.video} video` },
    { label: "Votes", value: `👍 ${stats.up}  👎 ${stats.down}` },
  ];
  const sections = [{ type: "status", items }];
  const notes = [];
  if (why) notes.push(`No videos yet: ${why}.` + (why.includes("SAM") ? " Press “Build her voice” below." : ""));
  if (!hasKey && cloud) notes.push(`Put an Ollama API key in the bot's .env as ${or(cfg(bot).api_key_env, "OLLAMA_API_KEY")} (ollama.com → Settings → Keys).`);
  if (state(bot).lastError) notes.push(`Last problem: ${state(bot).lastError}`);
  if (notes.length) sections.push({ type: "text", text: notes.join("\n\n") });
  const recent = st.recent(8);
  if (recent.length) {
    sections.push({
      type: "list", title: "Latest questions",
      items: recent.map((r) => ({ title: cut(r.prompt, 120), detail: new Date(r.at * 1000).toLocaleString(), tag: `${r.mode}${r.score ? ` ${r.score > 0 ? "+" : ""}${r.score}` : ""}` })),
    });
  }
  const actions = [];
  if (!voice) actions.push({ id: "build_voice", label: "Build her voice", owner: true });
  actions.push({ id: "forget_all", label: "Forget everyone", kind: "danger", owner: true, confirm: "Clear every conversation and memory? Votes are kept." });
  sections.push({ type: "actions", items: actions });
  return { title: "Vectoria", refresh: 15, sections };
}

/** The dashboard's buttons (dashboard_action in Rust). */
export async function dashboardAction(action, guild, viewer = "") {
  void guild;
  const bot = moduleBot;
  if (!bot) throw new Error("Vectoria isn't running");
  if (action === "build_voice") return `Voice ready: ${await buildVoice(bot)}`;
  if (action === "become") {
    await becomeVectoria(bot, viewer || "dashboard");
    return "Done: the bot is Vectoria now. It can take a minute to show everywhere.";
  }
  if (action === "forget_all") {
    store(bot).forgetAll();
    return "Every conversation and memory is cleared.";
  }
  throw new Error(`unknown action ${action}`);
}

// -- the module ------------------------------------------------------------------------------------------------

export default {
  name: ID,
  label: "Vectoria",
  group: "Fun",
  help: meta().help,
  provides: "",
  fields,
  meta,
  dashboardPage: { label: "Vectoria", icon: "▶", scope: "bot", owner_only: true },
  dashboardPanel,
  dashboardAction,
  setup(bot) { moduleBot = bot; },
  teardown(bot) { if (moduleBot === bot) moduleBot = null; },
  commands: [
    {
      name: "vec", help: "Ask Vectoria (answers in text)", args: ["question:rest?"],
      async run(ctx, text) {
        if (!(await allowed(ctx.bot, ctx.message))) return;
        if (!String(text ?? "").trim()) return ctx.send("Ask me something! `!vec <question>` for text, `!vectoria <question>` for video.");
        await talk(ctx.bot, ctx.message, text, "text");
      },
    },
    {
      name: "vectoria", help: "Ask Vectoria (answers in a talking video)", args: ["question:rest?"],
      async run(ctx, text) {
        if (!(await allowed(ctx.bot, ctx.message))) return;
        if (!String(text ?? "").trim()) return ctx.send("Say something! `!vectoria <question>` for video, `!vec <question>` for text.");
        await talk(ctx.bot, ctx.message, text, "video");
      },
    },
    {
      name: "vecmemory", help: "What Vectoria remembers about you",
      async run(ctx) {
        if (!(await allowed(ctx.bot, ctx.message))) return;
        const [summary, turns] = store(ctx.bot).context(String(ctx.author.id));
        const talks = turns.filter((t) => t[0] === "user").length;
        const plural = talks !== 1 ? "s" : "";
        let text;
        if (summary) {
          text = `What I remember about you:\n> ${summary}`;
          if (talks > 0) text += `\n-# Plus our last ${talks} exchange${plural}, word for word.`;
        } else if (talks > 0) {
          const last = [...turns].reverse().find((t) => t[0] === "user")?.[1] ?? "";
          const every = Number(cfg(ctx.bot).compact_after) || 8;
          text = `We've talked ${talks} time${plural}; I remember all of it, most recently “${cut(last, 120)}”. After ${every} exchanges I write it down as notes about you. \`!vecforget\` makes me forget.`;
        } else {
          text = "Nothing yet. Talk to me!";
        }
        await ctx.send(text);
      },
    },
    {
      name: "vecforget", help: "Make Vectoria forget your conversation",
      async run(ctx) {
        if (!(await allowed(ctx.bot, ctx.message))) return;
        const n = store(ctx.bot).forget(String(ctx.author.id));
        await ctx.send(n > 0 ? "Memory wiped. Hello, stranger." : "We haven't even talked yet.");
      },
    },
    {
      name: "vecface", help: "Show Vectoria's sprite",
      async run(ctx) {
        if (!(await allowed(ctx.bot, ctx.message))) return;
        await ctx.channel.send({ files: [{ attachment: avatarPath(), name: "vectoria.webp" }] });
      },
    },
    {
      name: "vecprofile", help: "Owners: give the bot Vectoria's name, about text and picture",
      async run(ctx) {
        if (!(await allowed(ctx.bot, ctx.message))) return;
        if (!isOwner(ctx.bot, ctx.message)) return ctx.send("Only the bot's owners can change its profile.");
        try {
          await becomeVectoria(ctx.bot, String(ctx.author.id));
        } catch (e) {
          return ctx.send(`❌ Couldn't change the profile: ${e.message}`);
        }
        await ctx.send("✅ I'm Vectoria now: name, about text and picture. It can take a minute to show everywhere.");
      },
    },
    {
      name: "vecvoice", help: "Owners: build Vectoria's voice (SAM) on this computer",
      async run(ctx) {
        if (!(await allowed(ctx.bot, ctx.message))) return;
        if (!isOwner(ctx.bot, ctx.message)) return ctx.send("Only the bot's owners can build my voice.");
        if (sam(ctx.bot)) return ctx.send(`✅ My voice is ready (${sam(ctx.bot)}).`);
        await ctx.send("Building my voice: cloning SAM and compiling it. This takes a moment.");
        try {
          const path = await buildVoice(ctx.bot);
          await ctx.send(`✅ Voice ready (${path}). Try \`!vectoria hello\`.`);
        } catch (e) {
          await ctx.send(`❌ Couldn't build SAM: ${e.message}`);
        }
      },
    },
  ],
  events: {
    /** Reply to one of her answers and the conversation continues, in the same mode. */
    async messageCreate(bot, message) {
      if (message.author?.bot || message.author?.id === bot.client.user?.id) return;
      const referred = message.reference?.messageId;
      if (!referred) return;
      const text = String(message.content ?? "").trim();
      if (!text || text.startsWith(bot.config.prefix) || !(await allowed(bot, message))) return;
      const mode = store(bot).replyMode(String(referred));
      if (mode) await talk(bot, message, text, mode);
    },
    async messageReactionAdd(bot, reaction, user) {
      const by = String(user?.id ?? "");
      if (!by || by === String(bot.client.user?.id)) return;
      const found = THUMBS.find(([emoji]) => emoji === String(reaction.emoji?.toString?.() ?? reaction.emoji?.name ?? ""));
      if (found) store(bot).rate(String(reaction.message?.id), by, found[1]);
    },
    async messageReactionRemove(bot, reaction, user) {
      const by = String(user?.id ?? "");
      if (!by || by === String(bot.client.user?.id)) return;
      const found = THUMBS.find(([emoji]) => emoji === String(reaction.emoji?.toString?.() ?? reaction.emoji?.name ?? ""));
      if (found) store(bot).unrate(String(reaction.message?.id), by, found[1]);
    },
  },
};
