// cogs/mcp.py: the MCP server module. Lets Claude or any MCP client manage your communities through Vectiq.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { embed } from "../utils/embeds.js";
import { mcpUrl, startMcpServer } from "../web/mcp.js";

const log = (...a) => console.log("[mcp]", ...a);
let activeBot = null; // the dashboard's panel call has no bot argument; setup remembers it

function howTo(bot) {
  const c = bot.config.section("mcp");
  return `**Address:** \`${mcpUrl(bot)}\`\n**Token:** sent as \`Authorization: Bearer <token>\`. It's in \`${bot.config.dataDir}/mcp-token\` on the bot's computer (or $${c.token_env ?? "VECTIQ_MCP_TOKEN"}).\n**Claude Desktop and other stdio apps:** add a server that runs \`vectiq --mcp\` in the bot's folder.\n**Mode:** ${c.read_only ? "read-only" : "can change things"}`;
}

export default {
  name: "mcp",
  dashboardPage: { label: "MCP", icon: "⌘", scope: "bot", owner_only: true },
  async dashboardPanel() {
    const bot = activeBot;
    if (!bot) return { title: "MCP", refresh: 15, sections: [] };
    const state = bot.mcp ?? {};
    const running = !!state.http?.listening;
    const c = bot.config.section("mcp");
    const tokenPath = join(bot.config.dataDir, "mcp-token");
    const sections = [{
      type: "status",
      items: [
        { label: "Server", value: running ? "Running" : "Not running", tone: running ? "green" : "red" },
        { label: "Mode", value: c.read_only ? "Read-only" : "Can change things" },
        { label: "Address", value: mcpUrl(bot), mono: true },
      ],
    }];
    sections.push({
      type: "text", title: "Connect",
      text: `Remote clients: use the address above with the header Authorization: Bearer <token>. The token is in ${tokenPath} on the bot's computer.\n` +
        "Claude Desktop: add a server whose command is `vectiq --mcp`, run in the bot's folder; it reads the token itself.\n" +
        "Everything an assistant changes is in the audit log as 'mcp'." + (state.error ? `\n⚠️ ${state.error}` : ""),
    });
    sections.push({ type: "actions", items: [{ id: "rotate", label: "New token", kind: "danger", confirm: "Connected assistants stop working until they get the new token.", owner: true }] });
    return { title: "MCP", subtitle: "Let Claude or another AI assistant manage your communities.", refresh: 15, sections };
  },
  async dashboardAction(action) {
    if (action !== "rotate") throw new Error("unknown action");
    const bot = activeBot;
    if (!bot) throw new Error("MCP isn't running");
    rmSync(join(bot.config.dataDir, "mcp-token"), { force: true });
    if (bot.mcp) await startMcpServer(bot, bot.mcp);
    return `New token written to ${bot.config.dataDir}/mcp-token.`;
  },
  setup(bot, state) {
    activeBot = bot;
    state.error = "";
    state.start = () => startMcpServer(bot, state).catch((e) => {
      state.error = e.message;
      log(`couldn't start: ${e.message}`);
    });
    bot.mcp = state;
    // Node's client emits `clientReady` once, before modules are usually loaded, so start now if it already is.
    if (bot.client?.isReady?.()) void state.start();
    else bot.client?.once?.("clientReady", state.start);
  },
  teardown(bot, state) {
    if (state.start) bot.client?.off?.("clientReady", state.start);
    state.http?.close();
    state.http = null;
    if (bot.mcp === state) delete bot.mcp;
    if (activeBot === bot) activeBot = null;
  },
  commands: [
    {
      name: "mcp",
      owner: true,
      help: "How to connect an AI assistant to Vectiq over MCP.",
      async run(ctx) {
        const state = ctx.bot.mcp ?? {};
        const running = !!state.http?.listening;
        const status = running ? "🟢 running" : `🔴 not running ${state.error ?? ""}`.trimEnd();
        await ctx.send({ embed: embed("MCP", `**State:** ${status}\n${howTo(ctx.bot)}`) });
      },
    },
  ],
};
