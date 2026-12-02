// Visual Novel (marketplace `visualnovel`), native in JavaScript: chat with a character who answers as a
// visual-novel screen — her expression, where you both are, her line in the dialogue box. One scene per person,
// pictures drawn in memory with sharp, reactions in place of buttons. Ported from the marketplace's cog.py and
// vectiq-rs's visualnovel.rs: the same commands, settings, wording and its own <data>/visualnovel/vn.db.
import { join } from "node:path";
import { reactionInfo } from "../../../utils/reactions.js";
import { Art, ensureAssets, mapScreen, screen } from "./scene.js";
import { VisualNovelStore } from "./store.js";
import {
  DEFAULT_ASSETS, DEFAULT_PERSONA, MOODS, PLACE_NAMES, PLACES, cap, describe, paginate,
  placeFrom, splitMood, systemPrompt,
} from "./story.js";

const ID = "visualnovel";
const PREV = "◀️";
const NEXT = "▶️";
const MAP = "🗺️";
const NUMBERS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣"];
const HELP = "Talk with Gwen, an AI visual-novel character who answers as a scene: her expression, where you are, her line in the dialogue box.";

export const DEFAULTS = {
  character_name: "Gwen", persona: "", start_place: "bridge", channels: [], allow_dms: true,
  ollama_host: "https://ollama.com", model: "gpt-oss:120b", api_key_env: "OLLAMA_API_KEY",
  temperature: 0.8, history_messages: 20, timeout: 90, assets_url: "",
};

const log = (...a) => console.log(new Date().toISOString(), "visualnovel", ...a);
// dashboardPanel() has no bot argument in the dashboard protocol; setup remembers the one running this module.
let module_bot = null;
const stateOf = (bot) => bot.loaded.get(ID)?.state ?? {};
const cfg = (bot) => ({ ...DEFAULTS, ...(bot.config.get(ID, {}) ?? {}) });
const name = (bot) => String(cfg(bot).character_name || "Gwen");
const prefix = (bot) => bot.config.prefix;
const startPlace = (bot) => {
  const p = String(cfg(bot).start_place || "bridge").toLowerCase();
  return PLACE_NAMES.includes(p) ? p : "bridge";
};
const dataDir = (bot) => join(bot.config.dataDir, ID);

function store(bot) {
  const state = stateOf(bot);
  if (!state.store) state.store = new VisualNovelStore(join(dataDir(bot), "vn.db"));
  return state.store;
}

const keyOf = (message) => `${message?.guild?.id ?? message?.guildId ?? "dm"}|${message?.author?.id ?? message?.member?.id}`;
const statusText = (bot, scene) => `${name(bot)}  ♥  ${cap(scene.place)}`;

/** Art for the configured pictures folder, downloaded once from the marketplace when it is a web address. */
async function artFor(bot) {
  const state = stateOf(bot);
  const src = String(cfg(bot).assets_url || DEFAULT_ASSETS);
  if (state.art && state.art.src === src) return state.art.art;
  const root = await ensureAssets(bot, src, join(dataDir(bot), "assets"));
  const art = new Art(root);
  state.art = { src, art };
  return art;
}

/** Only in a community the bot serves, or in DMs when allow_dms is on. */
function allowed(bot, message) {
  if (!message?.guild) return !!cfg(bot).allow_dms;
  return bot.serves(message.guild);
}

/** Is this channel one of the "Chat in these channels" ones? */
function chatChannel(bot, message) {
  if (!message?.guild) return false;
  const wanted = (cfg(bot).channels ?? []).map((c) => String(c).toLowerCase()).filter((c) => c.trim());
  if (!wanted.length) return false;
  const cid = String(message.channel?.id ?? "").toLowerCase();
  const cname = String(message.channel?.name ?? "").toLowerCase();
  return wanted.some((w) => w === cid || cname.includes(w));
}

async function ollama(bot, messages) {
  const c = cfg(bot);
  const host = String(c.ollama_host || "https://ollama.com").replace(/\/+$/, "");
  const env = String(c.api_key_env || "OLLAMA_API_KEY");
  const key = process.env[env] ?? "";
  const body = { model: String(c.model || "gpt-oss:120b"), messages, stream: false, options: { temperature: Number(c.temperature ?? 0.8) } };
  const headers = { "content-type": "application/json", "user-agent": "vectiq-visualnovel" };
  if (key) headers.authorization = `Bearer ${key}`;
  const r = await (bot.fetch ?? fetch)(`${host}/api/chat`, {
    method: "POST", headers, body: JSON.stringify(body),
    signal: AbortSignal.timeout(Math.max(1, Number(c.timeout ?? 90)) * 1000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const data = await r.json();
  return String(data?.message?.content ?? "").trim();
}

/** Send one card, with her picture when it could be drawn. Returns the sent message. */
async function sendCard(bot, channel, { title, description, footer, pic, file, replyTo }) {
  const embed = { title, description, footer: { text: footer } };
  let files;
  if (pic) {
    embed.image = { url: `attachment://${file}` };
    files = [{ attachment: pic, name: file }];
  }
  const payload = { embeds: [embed], ...(files ? { files } : {}) };
  if (replyTo?.id) payload.reply = { messageReference: replyTo.id, failIfNotExists: false };
  return channel.send(payload);
}

/** Draw her picture, or report why not (the card still goes out as text). */
async function picture(bot, make) {
  try {
    return await make();
  } catch (e) {
    stateOf(bot).lastError = e?.message ?? String(e);
    log(`couldn't draw the scene: ${e?.message ?? e}`);
    return null;
  }
}

async function show(bot, channel, { key, user, scene, replyTo = null }) {
  const pages = scene.pages?.length ? scene.pages : ["…"];
  const page = Math.max(0, Math.min(Number(scene.page) || 0, pages.length - 1));
  const pic = await picture(bot, async () => {
    const art = await artFor(bot);
    return screen(art, {
      place: scene.place, mood: scene.mood, page: pages[page], status: statusText(bot, scene),
      pageNo: page + 1, pages: pages.length, speaker: name(bot),
    });
  });
  const file = `vn-${scene.place}-${scene.mood}.jpg`;
  const hints = [...(pages.length > 1 ? ["◀️ ▶️ pages"] : []), "🗺️ map", "reply to keep talking"];
  const sent = await sendCard(bot, channel, {
    title: `🎀 ${name(bot)} · ${cap(scene.place)}`,
    description: pages.join(" ").replace(/\n/g, " "),
    footer: ["Visual Novel", ...hints].join(" · "),
    pic, file, replyTo,
  });
  if (sent?.id) {
    store(bot).mark(String(sent.id), key, "chat", user);
    const marks = [...(page > 0 ? [PREV] : []), ...(page < pages.length - 1 ? [NEXT] : []), MAP];
    for (const e of marks) {
      try {
        await sent.react?.(e);
      } catch {
        break;
      }
    }
  }
  return sent;
}

async function showMap(bot, channel, { key, user, scene, replyTo = null }) {
  const here = scene.place;
  const pic = await picture(bot, async () => mapScreen(await artFor(bot), { here, status: "Where to? React with a number" }));
  const places = PLACES.map(([place], i) => `${i + 1}. ${place}`).join("\n");
  const sent = await sendCard(bot, channel, {
    title: "🗺️ Where to?",
    description: `You're at the ${here}.${pic ? "" : `\n\n${places}`}`,
    footer: `Visual Novel · react 1️⃣-${PLACES.length}️⃣ to go · or ${prefix(bot)}vngo <place>`,
    pic, file: "vn-map.jpg", replyTo,
  });
  if (sent?.id) {
    store(bot).mark(String(sent.id), key, "map", user);
    for (const e of NUMBERS.slice(0, PLACES.length)) {
      try {
        await sent.react?.(e);
      } catch {
        break;
      }
    }
  }
  return sent;
}

/** One turn of the conversation: ask the model, then show her answer. */
async function talk(bot, { channel, key, user, text, replyTo = null, who = "" }) {
  const state = stateOf(bot);
  const busy = (state.busy ??= new Set());
  if (busy.has(key)) return null;
  busy.add(key);
  try {
    const st = store(bot);
    const scene = st.scene(key, startPlace(bot));
    const speaker = who || "Senpai";
    const persona = String(cfg(bot).persona || "").trim() || DEFAULT_PERSONA;
    const said = String(text ?? "").slice(0, 1500);
    const messages = [
      { role: "system", content: systemPrompt(name(bot), persona, scene.place, speaker) },
      ...st.history(key),
      { role: "user", content: said },
    ];
    let reply;
    try {
      reply = await ollama(bot, messages);
    } catch (e) {
      state.lastError = `${e?.name ?? "Error"}: ${e?.message ?? e}`;
      log(`model call failed: ${state.lastError}`);
      return channel.send(`❌ ${name(bot)} is lost in thought: I couldn't reach the AI model. An owner can check the Visual Novel settings.`);
    }
    let [mood, line] = splitMood(reply);
    if (!line) line = "…";
    const keep = Number(cfg(bot).history_messages ?? 20);
    st.add(key, "user", said, keep);
    st.add(key, "assistant", `[${mood}] ${line}`, keep);
    scene.mood = mood;
    scene.pages = paginate(line);
    scene.page = 0;
    st.saveScene(key, scene);
    return show(bot, channel, { key, user, scene, replyTo });
  } finally {
    busy.delete(key);
  }
}

async function travel(bot, { channel, key, user, place, replyTo = null }) {
  const st = store(bot);
  const scene = st.scene(key, startPlace(bot));
  if (scene.place === place) {
    await channel.send(`❌ You're already at the ${place}.`);
    return null;
  }
  scene.place = place;
  st.saveScene(key, scene);
  return talk(bot, { channel, key, user, text: `(We walk together to the ${place}: ${describe(place)}.)`, replyTo });
}

const senderName = (message) => message?.member?.displayName ?? message?.author?.displayName ?? message?.author?.username ?? "";

export default {
  name: ID,
  label: "Visual Novel",
  group: "Fun",
  help: HELP,
  settings: DEFAULTS,
  fields: [
    { path: `${ID}.character_name`, label: "Her name", type: "text", help: "", options: [] },
    { path: `${ID}.persona`, label: "Personality", type: "longtext", help: "Who she is and how she talks. Empty uses the built-in Gwen.", options: [] },
    { path: `${ID}.start_place`, label: "Where you meet", type: "enum", help: "", options: PLACE_NAMES },
    { path: `${ID}.channels`, label: "Chat in these channels", type: "list", help: "She answers every message in these channels without !vn", options: [] },
    { path: `${ID}.allow_dms`, label: "Also in DMs", type: "bool", help: "", options: [] },
    { path: `${ID}.ollama_host`, label: "Ollama address", type: "text", help: "ollama.com (cloud, needs a key) or your own server, like http://localhost:11434", options: [] },
    { path: `${ID}.model`, label: "Model", type: "text", help: "", options: [] },
    { path: `${ID}.api_key_env`, label: "API key variable in .env", type: "text", help: "", options: [] },
    { path: `${ID}.temperature`, label: "Creativity", type: "number", help: "0 is predictable, 1.5 is wild", options: [], min: 0, max: 2 },
    { path: `${ID}.history_messages`, label: "Messages she remembers", type: "int", help: "Per person; older ones are dropped", options: [], min: 2, max: 200 },
    { path: `${ID}.timeout`, label: "Seconds to wait for the model", type: "int", help: "", options: [], min: 10, max: 600 },
    { path: `${ID}.assets_url`, label: "Pictures from", type: "text", help: "Leave empty for this marketplace, or a folder on the bot's computer", options: [] },
  ],
  meta() {
    return { name: ID, label: "Visual Novel", help: HELP, group: "Fun", slot: ID, fields: this.fields, defaults: DEFAULTS };
  },
  dashboardPage: { label: "Visual Novel", icon: "🎀", scope: "bot", owner_only: true },
  async dashboardPanel(guild) {
    void guild;
    const bot = module_bot;
    if (!bot) return { title: "Visual Novel", refresh: 30, sections: [] };
    const c = store(bot).counts();
    const items = [
      { label: "Character", value: name(bot) },
      { label: "People talking", value: c.people },
      { label: "Lines spoken", value: c.lines },
      { label: "Model", value: String(cfg(bot).model || "gpt-oss:120b") },
    ];
    const sections = [{ type: "status", items }];
    const err = stateOf(bot).lastError;
    if (err) sections.push({ type: "text", text: `Last problem: ${err}` });
    return { title: "Visual Novel", refresh: 30, sections };
  },
  setup(bot, state) {
    module_bot = bot;
    state.busy = new Set();
  },
  teardown(bot, state) {
    state.store?.close?.();
    state.store = null;
    state.art = null;
  },
  events: {
    async messageCreate(bot, message) {
      if (message?.author?.bot || !message?.author) return;
      if (String(message.author.id) === String(bot.client.user?.id)) return;
      if (!allowed(bot, message)) return;
      const text = String(message.content ?? "").trim();
      if (!text || text.startsWith(prefix(bot))) return;
      const ref = message.reference?.messageId ?? message.reference?.message?.id;
      const shown = ref ? store(bot).screen(String(ref)) : null;
      if (shown && String(shown.user) === String(message.author.id)) {
        await talk(bot, { channel: message.channel, key: keyOf(message), user: String(message.author.id), text, replyTo: message, who: senderName(message) });
        return;
      }
      if (chatChannel(bot, message)) {
        await talk(bot, { channel: message.channel, key: keyOf(message), user: String(message.author.id), text, replyTo: message, who: senderName(message) });
      }
    },
    async messageReactionAdd(bot, reaction, user) {
      const r = reactionInfo(reaction, user);
      if (!r.userId || r.userId === String(bot.client.user?.id)) return;
      const st = store(bot);
      const shown = st.screen(r.messageId);
      if (!shown || String(shown.user) !== r.userId) return;
      const channel = r.channel;
      if (!channel) return;
      const scene = st.scene(shown.key, startPlace(bot));
      if (shown.kind === "map") {
        const i = NUMBERS.indexOf(r.emoji);
        if (i >= 0 && i < PLACES.length) {
          await travel(bot, { channel, key: shown.key, user: r.userId, place: PLACES[i][0] });
        }
        return;
      }
      if (shown.kind !== "chat") return;
      if (r.emoji === MAP) {
        await showMap(bot, channel, { key: shown.key, user: r.userId, scene });
        return;
      }
      if ((r.emoji === PREV || r.emoji === NEXT) && scene.pages.length) {
        const next = scene.page + (r.emoji === NEXT ? 1 : -1);
        scene.page = Math.max(0, Math.min(scene.pages.length - 1, next));
        st.saveScene(shown.key, scene);
        await show(bot, channel, { key: shown.key, user: r.userId, scene });
      }
    },
  },
  commands: [
    {
      name: "vn", aliases: ["novel"], help: "Talk to the visual-novel character: !vn <message>", args: ["text:rest?="],
      async run(ctx, text = "") {
        if (!allowed(ctx.bot, ctx.message)) return;
        const bot = ctx.bot;
        const key = keyOf(ctx.message);
        const said = String(text ?? "").trim();
        if (!said) {
          const scene = store(bot).scene(key, startPlace(bot));
          if (!scene.pages.length) {
            return talk(bot, { channel: ctx.channel, key, user: String(ctx.author.id), text: "(You walk up and say hello.)", replyTo: ctx.message, who: senderName(ctx.message) });
          }
          return show(bot, ctx.channel, { key, user: String(ctx.author.id), scene, replyTo: ctx.message });
        }
        return talk(bot, { channel: ctx.channel, key, user: String(ctx.author.id), text: said, replyTo: ctx.message, who: senderName(ctx.message) });
      },
    },
    {
      name: "vnmap", help: "Show the map to go somewhere else",
      async run(ctx) {
        if (!allowed(ctx.bot, ctx.message)) return;
        const key = keyOf(ctx.message);
        const scene = store(ctx.bot).scene(key, startPlace(ctx.bot));
        await showMap(ctx.bot, ctx.channel, { key, user: String(ctx.author.id), scene, replyTo: ctx.message });
      },
    },
    {
      name: "vngo", help: "Go somewhere: !vngo <place or number>", args: ["where:rest?="],
      async run(ctx, where = "") {
        if (!allowed(ctx.bot, ctx.message)) return;
        const place = placeFrom(where);
        if (!place) {
          const names = PLACES.map(([p], i) => `${i + 1}. ${p}`).join(", ");
          return ctx.send(`❌ Where to? ${names}`);
        }
        await travel(ctx.bot, { channel: ctx.channel, key: keyOf(ctx.message), user: String(ctx.author.id), place, replyTo: ctx.message });
      },
    },
    {
      name: "vnreset", help: "Start over: she forgets your conversation",
      async run(ctx) {
        if (!allowed(ctx.bot, ctx.message)) return;
        store(ctx.bot).forget(keyOf(ctx.message));
        await ctx.send(`✅ ${name(ctx.bot)} has forgotten your conversation. \`${prefix(ctx.bot)}vn\` to meet again.`);
      },
    },
    {
      name: "vnface", help: "Preview an expression: !vnface <mood>", args: ["mood:str?="],
      async run(ctx, mood = "") {
        if (!allowed(ctx.bot, ctx.message)) return;
        const wanted = String(mood ?? "").toLowerCase();
        if (!MOODS.includes(wanted)) return ctx.send(`❌ Expressions: ${MOODS.join(", ")}`);
        const bot = ctx.bot;
        const key = keyOf(ctx.message);
        const scene = store(bot).scene(key, startPlace(bot));
        scene.mood = wanted;
        scene.pages = [`(This is my ${wanted} face.)`];
        scene.page = 0;
        await show(bot, ctx.channel, { key, user: String(ctx.author.id), scene, replyTo: ctx.message });
      },
    },
  ],
};
