import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { setup, OWNER } from "./fake.js";
import { serveDashboard } from "../src/web/dashboard/server.js";

async function started() {
  const t = setup("dashboard:\n  host: 127.0.0.1\n  port: 0\n");
  await t.bot.applySettings();
  const server = serveDashboard(t.bot, { host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = t.bot.stores.dashboard.newSession(OWNER, 3600, "test");
  const get = (path, opts = {}) => fetch(base + path, { ...opts, headers: { cookie: `vectiq_session=${token}`, ...(opts.headers ?? {}) } });
  const stop = () => new Promise((r) => server.close(r));
  return { t, base, token, get, stop };
}

test("dashboard: signed-out requests are refused", async () => {
  const d = await started();
  try {
    const r = await fetch(`${d.base}/api/me`);
    assert.equal(r.status, 401);
    assert.match((await r.json()).detail, /Please sign in/);
    const r2 = await fetch(`${d.base}/api/c/guild1/announce`, { method: "POST", body: "{}" });
    assert.equal(r2.status, 403);
    assert.match((await r2.json()).detail, /X-Requested-With/);
  } finally {
    await d.stop();
  }
});

test("dashboard: a session sees /api/me and its communities", async () => {
  const d = await started();
  try {
    const r = await d.get("/api/me");
    assert.equal(r.status, 200);
    const me = await r.json();
    assert.equal(me.owner, true);
    assert.equal(me.prefix, "!");
    assert.equal(me.communities.length, 1);
    assert.equal(me.communities[0].id, "guild1");
    assert.equal(me.communities[0].access.overview, "manage");
  } finally {
    await d.stop();
  }
});

test("dashboard: the overview route reads the stores", async () => {
  const d = await started();
  try {
    const r = await d.get("/api/c/guild1/overview");
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.equal(data.community.id, "guild1");
    assert.equal(data.community.owner.name, "owner");
    assert.deepEqual(data.stats.onboarding, { started: 0, completed: 0 });
  } finally {
    await d.stop();
  }
});

test("dashboard: an announcement needs the header and posts in the channel", async () => {
  const d = await started();
  try {
    const body = JSON.stringify({ channel: "general", title: "Hello", text: "Hi there" });
    const noHeader = await d.get("/api/c/guild1/announce", { method: "POST", body });
    assert.equal(noHeader.status, 403);
    const r = await d.get("/api/c/guild1/announce", { method: "POST", body, headers: { "content-type": "application/json", "x-requested-with": "vectiq" } });
    assert.equal(r.status, 200);
    assert.match((await r.json()).message, /Sent to #general/);
    const posted = d.t.sent.at(-1);
    assert.equal(posted.embeds[0].title, "Hello");
  } finally {
    await d.stop();
  }
});

test("dashboard: the page and the CAPTCHA handler are served", async () => {
  const d = await started();
  try {
    if (existsSync(new URL("../src/web/dashboard/static/index.html", import.meta.url))) {
      const r = await fetch(`${d.base}/`);
      assert.equal(r.status, 200);
      assert.match(await r.text(), /<!doctype html>/i);
    }
    const v = await fetch(`${d.base}/verify/abc`);
    assert.equal(v.status, 404);
    assert.match(await v.text(), /Verification/);
  } finally {
    await d.stop();
  }
});
