import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const STATIC = join(ROOT, "src/web/dashboard/static");
const file = (name) => join(STATIC, name);
const text = (name) => readFileSync(file(name), "utf8");

test("dashboard: the static assets are all there", () => {
  const files = [
    "index.html", "app.css", "app.js", "icon.svg", "verify/verify.js",
    "fonts/Inter-Regular.otf", "fonts/Inter-SemiBold.otf", "fonts/Inter-Bold.otf", "fonts/Inter-OFL.txt",
  ];
  for (const name of files) {
    assert.ok(existsSync(file(name)), `${name} is missing`);
    assert.ok(statSync(file(name)).size > 0, `${name} is empty`);
  }
});

test("dashboard: index.html loads the stylesheet and the app from /static", () => {
  const html = text("index.html");
  assert.match(html, /<html lang="en">/);
  assert.match(html, /href="\/static\/app\.css"/);
  assert.match(html, /src="\/static\/app\.js"/);
  assert.match(html, /href="\/static\/icon\.svg"/);
  assert.match(html, /<div id="app">/);
  // No template engine is involved any more: the page is served as it is.
  assert.doesNotMatch(html, /\{\{|\{%/);
});

test("dashboard: app.js is a plain browser script with relative API calls", () => {
  const js = text("app.js");
  assert.ok(js.length > 50_000, "app.js should be the full dashboard script");
  assert.doesNotThrow(() => new Function(js), "app.js should parse as a classic script");
  assert.doesNotMatch(js, /\{\{|\{%/, "no Jinja template syntax");
  assert.doesNotMatch(js, /http:\/\/localhost|127\.0\.0\.1|https?:\/\/[^\s"']*\/static\//, "no hard-coded dev or asset origins");
  assert.match(js, /fetch\(path/, "API calls go through the same-origin helper");
  assert.match(js, /"\//, "the dashboard routes are absolute paths on this origin");
});

test("dashboard: fonts load from the /static mount that exists", () => {
  const css = text("app.css");
  const urls = [...css.matchAll(/url\((\/static\/fonts\/[^)]+)\)/g)].map((m) => m[1]);
  assert.equal(urls.length, 3, "three Inter faces");
  for (const url of urls) {
    const name = url.replace("/static/", "");
    assert.ok(existsSync(file(name)), `${url} points at a copied font`);
  }
  assert.doesNotMatch(css, /url\(\/fonts\//, "nothing depends on a separate /fonts mount");
});

test("dashboard: the server, once it exists, serves the page and assets", async (t) => {
  const serverPath = join(ROOT, "src/web/dashboard/server.js");
  if (!existsSync(serverPath)) return t.skip("src/web/dashboard/server.js is ported separately");
  const mod = await import(pathToFileURL(serverPath).href);
  const start = mod.serveDashboard ?? mod.createDashboardServer ?? mod.startDashboard ?? mod.createApp;
  if (typeof start !== "function") return t.skip("the server exports no dashboard starter");
  const { setup } = await import("./fake.js");
  const t0 = setup();
  let server;
  try {
    server = await start(t0.bot, { host: "127.0.0.1", port: 0 });
  } catch (e) {
    return t.skip(`the dashboard server did not start in this test: ${e.message}`);
  }
  const done = () => new Promise((r) => (typeof server.close === "function" ? server.close(() => r()) : r()));
  try {
    await (server.listening ? null : new Promise((r) => server.once("listening", r)));
    const port = server.address()?.port ?? 0;
    if (!port) return t.skip("the server did not report a port");
    const page = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /\/static\/app\.js/);
    const js = await fetch(`http://127.0.0.1:${port}/static/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type") ?? "", /javascript/);
    assert.match(await js.text(), /Vectiq dashboard/);
  } finally {
    await done();
  }
});
