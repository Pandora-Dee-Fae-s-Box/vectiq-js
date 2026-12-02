// dashboard/verify_page.py: the CAPTCHA verification page (verification.mode: captcha). Served by the dashboard
// when it's on, or by a small server of its own. The flow is GateBot's: a personal one-time link, an optional age,
// a CAPTCHA and a device check.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { canonicalFingerprint } from "../stores/index.js";

export const DEVICE_COOKIE = "vq_device";
const VERIFY_JS = readFileSync(new URL("./static/verify.js", import.meta.url));
const EXTRA = { "www.google.com": "https://www.google.com https://www.gstatic.com", "www.recaptcha.net": "https://www.recaptcha.net https://www.gstatic.com", "hcaptcha.com": "https://*.hcaptcha.com", "js.hcaptcha.com": "https://*.hcaptcha.com" };
const STYLE = `:root{color-scheme:light dark;--ink:#1d2330;--soft:#5b6476;--bg:#f3f5f8;--card:#fff;--line:#d9dee7;--go:#3b5bdb;--good:#2b8a3e;--bad:#c92a2a}
@media (prefers-color-scheme:dark){:root{--ink:#e8ebf1;--soft:#9aa3b5;--bg:#12151c;--card:#1b2029;--line:#2c3340;--go:#748ffc;--good:#69db7c;--bad:#ff8787}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);
font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px}
main{width:min(420px,100%);background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}
h1{font-size:1.35rem;margin:0 0 4px}p{margin:0 0 18px;color:var(--soft)}label{display:block;font-weight:600;margin-bottom:6px}
input{width:100%;font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;margin-bottom:18px}
#captcha{min-height:70px;margin-bottom:18px}
button{width:100%;font:inherit;font-weight:600;padding:11px;border:0;border-radius:8px;background:var(--go);color:#fff;cursor:pointer}
button:disabled{opacity:.45;cursor:default}button:focus-visible,input:focus-visible{outline:3px solid var(--go);outline-offset:2px}
.status{margin:16px 0 0;min-height:1.5em}.good{color:var(--good);font-weight:600}.bad{color:var(--bad)}
small{display:block;margin-top:18px;color:var(--soft);font-size:.82rem}`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" })[c]);

export function cspFor(scriptUrl) {
  let host = "";
  try { host = new URL(scriptUrl).host; } catch { /* none */ }
  const allowed = `${host ? `https://${host}` : ""} ${EXTRA[host] ?? ""}`.trim();
  return `default-src 'self'; script-src 'self' ${allowed}; frame-src ${allowed}; connect-src 'self' ${allowed}; style-src 'self' 'unsafe-inline' ${allowed}; img-src 'self' data: ${allowed}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
}
const page = (title, body) => `<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><meta name=robots content=noindex><title>${esc(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
const cookieOf = (req, name) => (req.headers.cookie ?? "").split(/;\s*/).map((c) => c.split("=")).find(([k]) => k === name)?.[1] ?? "";
const okDevice = (d) => /^[0-9a-f]{32}$/.test(d ?? "");

/** Handle /verify/... and /verify-assets/verify.js. Returns false for any other path. */
export async function handleVerify(bot, req, res) {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/verify-assets/verify.js") {
    res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-cache" });
    res.end(VERIFY_JS);
    return true;
  }
  const m = /^\/verify\/([A-Za-z0-9_-]{1,64})$/.exec(url.pathname);
  if (!m) return false;
  const token = m[1];
  const v = bot.verification;
  const s = bot.config.get("verification.captcha", {}) ?? {};
  const headers = { "Content-Security-Policy": cspFor(String(s.script_url ?? "")), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  const html = (code, title, body, extra = {}) => (res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", ...headers, ...extra }), res.end(page(title, body)));
  const json = (code, obj) => (res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }), res.end(JSON.stringify(obj)));
  const on = v && bot.loaded.has("verification") && v.mode === "captcha";
  if (req.method === "GET") {
    if (!on) return html(404, "Verification", "<h1>Verification is off</h1><p>This community doesn't use web verification.</p>"), true;
    const link = bot.stores.gate.link(token, Number(v.v("link_minutes", 10)));
    if (!link || link.used) {
      html(link ? 400 : 404, "Link not valid", `<h1>This link has ${link ? "already been used" : "expired"}</h1><p>Type <b>${esc(bot.config.prefix)}verify</b> in the community to get a new one by DM.</p>`);
      return true;
    }
    const guild = bot.client.guilds.cache.get(link.guild_id);
    const name = esc(guild ? v.scope(guild).name : "the community");
    const minAge = Number(v.v("min_age", 0) || 0);
    const age = v.needsAge() ? `<label for=age>Your age</label><input id=age name=age type=number inputmode=numeric min=1 max=120 required aria-describedby=agehint><p id=agehint>${minAge ? `You must be at least ${minAge} to join.` : "Used only to offer the adults-only role."}</p>` : "";
    const privacy = v.v("device_check", true) ? ` To stop one person verifying many accounts, a scrambled marker of this device is kept for ${Number(v.v("device_check_days", 30))} days. It isn't linked to your account.` : "";
    const conf = esc(JSON.stringify({ siteKey: s.site_key ?? "", scriptUrl: s.script_url ?? "" }));
    let device = cookieOf(req, DEVICE_COOKIE);
    if (!okDevice(device)) device = randomBytes(16).toString("hex");
    const secure = v.publicUrl().startsWith("https://") ? "; Secure" : "";
    html(200, `Verify for ${name}`, `<div id=verify data-config="${conf}"><h1>Verify for ${name}</h1><p>Complete the check below to start talking. No sign-in, key or download is needed.</p><form id=form>${age}<div id=captcha></div><button id=go type=submit disabled>Verify</button></form><p id=status class=status role=status aria-live=polite></p><small>${esc(s.provider ?? "CAPTCHA")} checks you're human.${privacy}</small></div><script src=/verify-assets/verify.js></script>`,
      { "Set-Cookie": `${DEVICE_COOKIE}=${device}; Max-Age=${400 * 86400}; Path=/verify; HttpOnly; SameSite=Lax${secure}` });
    return true;
  }
  if (req.method === "POST") {
    if (!on) return json(404, { message: "Verification is off." }), true;
    if (!String(req.headers["content-type"] ?? "").includes("application/json")) return json(415, { message: "Send JSON." }), true;
    let data;
    try {
      let body = "";
      for await (const chunk of req) if ((body += chunk).length > 16384) throw new Error("too big");
      data = JSON.parse(body);
    } catch {
      return json(400, { message: "Send JSON." }), true;
    }
    const fp = canonicalFingerprint(data?.fingerprint ?? "");
    if (!fp) return json(400, { message: "Verification couldn't finish. Reload the page and try again." }), true;
    const age = data.age ?? null;
    if (age !== null && (!Number.isInteger(age) || age < 1 || age > 120)) return json(400, { message: "Enter your age as a number from 1 to 120." }), true;
    let device = cookieOf(req, DEVICE_COOKIE);
    if (!okDevice(device)) device = null;
    // like uvicorn with proxy_headers and forwarded_allow_ips=127.0.0.1
    const ip = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress) && req.headers["x-forwarded-for"]
      ? String(req.headers["x-forwarded-for"]).split(",")[0].trim() : req.socket.remoteAddress ?? null;
    const [code, message] = await v.finish(token, { captcha: String(data.captcha ?? "").slice(0, 4096), age, ip, cookie: device, fingerprint: fp });
    json(code, { message });
    return true;
  }
  res.writeHead(405);
  res.end();
  return true;
}

/** Without the dashboard, a small web server with only the verification page. */
export function serveVerify(bot) {
  const d = bot.config.section("dashboard");
  const server = createServer((req, res) => {
    handleVerify(bot, req, res).then((done) => { if (!done) (res.writeHead(404), res.end()); }).catch(() => { try { res.writeHead(500); res.end(); } catch { /* sent */ } });
  });
  server.listen(Number(d.port ?? 8090), String(d.host ?? "127.0.0.1"));
  return server;
}
