import { test } from "node:test";
import assert from "node:assert/strict";
import { statSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { setup, ALICE } from "./fake.js";
import { createMcpHttp, tokenFor } from "../src/web/mcp.js";
import mcpModule from "../src/modules/mcp.js";

/** Start an MCP endpoint on a free loopback port. */
async function endpoint(bot, { token = "test-token", readOnly = false } = {}) {
  const http = createMcpHttp(bot, { token, readOnly, path: "/mcp" });
  await new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", resolve);
  });
  return { http, port: http.address().port, token };
}

async function connect(port, token) {
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

const textOf = (result) => result.content.map((c) => c.text ?? "").join("\n");

test("mcp: the token is made once, kept private, and re-read", () => {
  const t = setup();
  const path = join(t.config.dataDir, "mcp-token");
  const token = tokenFor(t.config, t.config.dataDir);
  assert.match(token, /^vq_/);
  assert.equal(readFileSync(path, "utf8").trim(), token);
  assert.equal(statSync(path).mode & 0o077, process.platform === "win32" ? 0o066 : 0, `mcp-token should be owner-readable only; got mode ${(statSync(path).mode & 0o777).toString(8)}`);
  assert.equal(tokenFor(t.config, t.config.dataDir), token);
  const envName = t.config.get("mcp.token_env", "VECTIQ_MCP_TOKEN");
  process.env[envName] = "from-env";
  try {
    assert.equal(tokenFor(t.config, t.config.dataDir), "from-env");
  } finally {
    delete process.env[envName];
  }
  assert.ok(existsSync(path));
});

test("mcp: requests need the bearer token", async () => {
  const t = setup();
  const { http, port } = await endpoint(t.bot);
  try {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
    const noAuth = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    assert.equal(noAuth.status, 401);
    const wrong = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer nope" }, body });
    assert.equal(wrong.status, 401);
    const missing = await fetch(`http://127.0.0.1:${port}/nope`, { method: "POST", headers: { Authorization: "Bearer test-token" } });
    assert.equal(missing.status, 404);
  } finally {
    http.close();
  }
});

test("mcp: the tools read and change a community, and changes are audited", async () => {
  const t = setup();
  const { http, port } = await endpoint(t.bot);
  t.channel.messages.fetch = async () => new Map([["m1", { id: "m1", author: { id: ALICE, displayName: "alice" }, content: "hello there", createdAt: new Date(), attachments: [] }]]);
  const client = await connect(port, "test-token");
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name);
    for (const name of ["list_communities", "get_structure", "list_members", "read_messages", "list_modules", "get_settings", "create_channel", "send_message", "set_module", "change_setting"]) {
      assert.ok(names.includes(name), `missing tool ${name}`);
    }

    const communities = JSON.parse(textOf(await client.callTool({ name: "list_communities", arguments: {} })));
    assert.deepEqual(communities.map((c) => c.name), ["Test"]);

    const messages = JSON.parse(textOf(await client.callTool({ name: "read_messages", arguments: { channel: "general" } })));
    assert.equal(messages[0].text, "hello there");

    const sent = JSON.parse(textOf(await client.callTool({ name: "send_message", arguments: { channel: "general", text: "hi from mcp" } })));
    assert.equal(sent.channel, "general");
    assert.equal(t.sent.at(-1), "hi from mcp");
    const audit = t.bot.stores.dashboard.auditLog(null, 5);
    assert.equal(audit[0].action, "sent message");
    assert.equal(audit[0].npub, "mcp");

    const modules = JSON.parse(textOf(await client.callTool({ name: "list_modules", arguments: {} })));
    assert.ok(modules.some((m) => m.name === "mcp" && m.on === false));

    const settings = JSON.parse(textOf(await client.callTool({ name: "get_settings", arguments: { prefix: "economy." } })));
    assert.ok(settings.some((s) => s.path === "economy.daily_amount"));

    const changed = JSON.parse(textOf(await client.callTool({ name: "change_setting", arguments: { path: "economy.daily_amount", value: 250 } })));
    assert.equal(changed.value, 250);
    assert.equal(t.bot.config.get("economy.daily_amount"), 250);
    assert.equal(t.bot.stores.overrides.all()["economy.daily_amount"], 250);

    const bad = await client.callTool({ name: "read_messages", arguments: { channel: "nope" } });
    assert.equal(bad.isError, true);
    assert.match(textOf(bad), /no channel called/);
  } finally {
    await client.close();
    http.close();
  }
});

test("mcp: a bogus community is an error, not a crash", async () => {
  const t = setup();
  const { http, port } = await endpoint(t.bot);
  const client = await connect(port, "test-token");
  try {
    const result = await client.callTool({ name: "get_structure", arguments: { community: "nowhere" } });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /no community called "nowhere"/);
  } finally {
    await client.close();
    http.close();
  }
});

test("mcp: read-only leaves only the tools that read", async () => {
  const t = setup();
  const { http, port } = await endpoint(t.bot, { readOnly: true });
  const client = await connect(port, "test-token");
  try {
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    assert.ok(names.includes("list_members"));
    for (const name of ["send_message", "create_channel", "moderate", "change_setting"]) assert.ok(!names.includes(name), `${name} should be hidden`);
    const refused = await client.callTool({ name: "send_message", arguments: { channel: "general", text: "nope" } }).catch((e) => e);
    assert.ok(refused instanceof Error || refused.isError);
  } finally {
    await client.close();
    http.close();
  }
});

test("mcp: the dashboard page says whether it is running", async () => {
  const t = setup();
  assert.deepEqual(mcpModule.dashboardPage, { label: "MCP", icon: "⌘", scope: "bot", owner_only: true });
  mcpModule.setup(t.bot, {});
  const panel = await mcpModule.dashboardPanel(null, "npub1owner");
  assert.equal(panel.title, "MCP");
  assert.equal(panel.sections[0].items[0].value, "Not running");
  assert.ok(panel.sections.some((s) => s.type === "actions" && s.items[0].id === "rotate"));
  assert.match(panel.sections[1].text, /Authorization: Bearer/);
  mcpModule.teardown(t.bot, {});
});

test("mcp: the command explains how to connect", async () => {
  const t = setup();
  const replies = [];
  t.bot.mcp = { error: "" };
  await mcpModule.commands[0].run({ bot: t.bot, send: async (p) => replies.push(p) });
  assert.equal(replies[0].embed.title, "MCP");
  assert.match(replies[0].embed.description, /\*\*State:\*\* 🔴 not running/);
  assert.match(replies[0].embed.description, /Authorization: Bearer/);
  assert.match(replies[0].embed.description, /127\.0\.0\.1:8770\/mcp/);
});
