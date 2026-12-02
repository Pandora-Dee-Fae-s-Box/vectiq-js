// market/ai_automod.rs + the marketplace's Python cog: an AI model reads each message against the community's
// rules and removes what breaks them. Same id, settings, command, wording and behaviour as the other two bots.
import { embed } from "../../../utils/embeds.js";
import { enforce, exempt } from "../../../utils/enforce.js";

const ID = "ai_automod";
const log = (...a) => console.warn("[AI automod]", ...a);

export const PROMPT = `You moderate a chat community. Its rules:
{rules}

Decide whether the message below breaks a rule. Answer with JSON only, like
{"flag": false, "rule": "", "reason": ""}
Set "flag" to true only for a clear break. Jokes, disagreement and swearing that isn't aimed at someone are fine.`;

export const DEFAULTS = {
  base_url: "http://localhost:11434/v1",
  model: "llama3.2",
  api_key_env: "",
  rules: "No harassment or hate. No spam or scams. No sexual content. No sharing personal information.",
  action: "delete",
  timeout_minutes: 10,
  min_chars: 12,
  max_per_minute: 30,
  exempt_roles: [],
  exempt_channels: [],
};

const field = (key, label, type, help = "", extra = {}) => ({ path: `${ID}.${key}`, label, type, help, options: [], restart: false, min: null, max: null, ...extra });

export const fields = [
  field("base_url", "API address", "text", "An OpenAI-compatible /v1 address (OpenAI, OpenRouter, Ollama, LM Studio...)"),
  field("model", "Model", "text"),
  field("api_key_env", "API key variable", "text", "Name of the .env variable with the key"),
  field("rules", "Your rules", "longtext", "Plain words; the model judges messages against them"),
  field("action", "What to do", "enum", "", { options: ["delete", "warn", "timeout", "log"] }),
  field("min_chars", "Shortest message to check", "int", "", { min: 1, max: 2000 }),
  field("max_per_minute", "Most checks per minute", "int", "", { min: 1, max: 10000 }),
];

export const meta = () => ({
  name: ID, label: "AI automod",
  help: "An AI model reads each message against your rules and removes what breaks them",
  group: "Safety", slot: "automod", provides: "automod", default: false, fields,
});

/** Defaults, then what config.yaml or the dashboard says under `ai_automod:`. */
export function settings(bot) {
  return { ...DEFAULTS, ...(bot.config.get(ID, {}) ?? {}) };
}

/** The model's answer: the first `{...}` in it, read as JSON. */
export function parse(reply) {
  const text = String(reply ?? "");
  const a = text.indexOf("{"), z = text.lastIndexOf("}");
  let data = {};
  if (a >= 0 && z > a) {
    try {
      const v = JSON.parse(text.slice(a, z + 1));
      if (v && typeof v === "object" && !Array.isArray(v)) data = v;
    } catch {
      data = {};
    }
  }
  const str = (k) => (data[k] === null || data[k] === undefined ? "" : String(data[k]));
  const raw = data.flag;
  const flag = typeof raw === "boolean" ? raw : typeof raw === "number" ? raw !== 0 : typeof raw === "string" ? raw.length > 0 : false;
  return { flag, rule: str("rule"), reason: str("reason") };
}

/** Ask the model about one message. Throws when the model can't be reached or doesn't answer. */
export async function ask(bot, cfg, text) {
  const env = String(cfg.api_key_env ?? "").trim();
  const key = env ? process.env[env] ?? "" : "";
  const base = String(cfg.base_url ?? DEFAULTS.base_url).trim().replace(/\/+$/, "");
  const body = {
    model: String(cfg.model ?? DEFAULTS.model),
    temperature: 0,
    messages: [
      { role: "system", content: PROMPT.replace("{rules}", String(cfg.rules ?? "")) },
      { role: "user", content: [...String(text)].slice(0, 2000).join("") },
    ],
  };
  const call = bot.fetch ?? fetch;
  const r = await call(`${base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const raw = typeof r.text === "function" ? await r.text() : JSON.stringify(await r.json());
  const reply = JSON.parse(raw)?.choices?.[0]?.message?.content;
  if (typeof reply !== "string") throw new Error("no answer in the reply");
  return parse(reply);
}

/** At most `perMinute` checks in any rolling minute; beyond that messages pass unchecked. */
function budgetOk(state, perMinute) {
  const now = Date.now();
  state.calls = (state.calls ?? []).filter((t) => now - t <= 60_000);
  if (state.calls.length >= perMinute) return false;
  state.calls.push(now);
  return true;
}

const verdictText = (v) => (v.flag ? "🚫 Would remove" : "✅ Fine") + (v.rule ? `\n**Rule:** ${v.rule}` : "") + (v.reason ? `\n**Why:** ${v.reason}` : "");

export default {
  name: ID,
  label: meta().label,
  group: meta().group,
  help: meta().help,
  provides: "automod",
  fields,
  meta,
  DEFAULTS,
  events: {
    async messageCreate(bot, message, state) {
      const guild = message.guild;
      if (!guild || !bot.serves(guild)) return;
      const cfg = settings(bot);
      if (exempt(bot, message, cfg)) return;
      const text = String(message.content ?? "");
      if ([...text.trim()].length < Number(cfg.min_chars ?? DEFAULTS.min_chars)) return;
      if (!budgetOk(state, Number(cfg.max_per_minute ?? DEFAULTS.max_per_minute))) return;
      let verdict;
      try {
        verdict = await ask(bot, cfg, text);
      } catch (e) {
        log(`the model didn't answer: ${e?.message ?? e}`); // the model being down must never remove messages
        return;
      }
      if (!verdict.flag) return;
      await enforce(bot, message, {
        source: "AI automod",
        reason: verdict.rule || "that breaks a rule",
        detail: verdict.reason,
        action: String(cfg.action ?? DEFAULTS.action),
        timeoutMinutes: Number(cfg.timeout_minutes ?? DEFAULTS.timeout_minutes),
        quote: false,
      });
    },
  },
  commands: [
    {
      name: "aicheck",
      help: "Ask the AI about a message without removing anything.",
      args: ["text:rest"],
      perms: ["ManageMessages"],
      async run(ctx, text) {
        let verdict;
        try {
          verdict = await ask(ctx.bot, settings(ctx.bot), text);
        } catch (e) {
          return ctx.send(`❌ The model didn't answer: ${e?.message ?? e}`);
        }
        await ctx.send({ embed: embed("AI automod", verdictText(verdict)) });
      },
    },
  ],
};
