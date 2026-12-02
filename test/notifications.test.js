import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./fake.js";
import { KINDS, parseFeed, youtubeChannelId, check, tick } from "../src/modules/notifications.js";

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title>
<item><title>Hello</title><link>https://blog.test/hello</link><guid>h1</guid></item></channel></rss>`;
const RSS_NEW = `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title>
<item><title>New post</title><link>https://blog.test/new</link><guid>n1</guid></item>
<item><title>Hello</title><link>https://blog.test/hello</link><guid>h1</guid></item></channel></rss>`;
const YT = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
 <title>Some Channel</title><author><name>Some Channel</name></author>
 <entry><id>yt:video:B</id><yt:videoId>B</yt:videoId><title>Second</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=B"/><author><name>Some Channel</name></author></entry>
 <entry><id>yt:video:A</id><yt:videoId>A</yt:videoId><title>First</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=A"/></entry>
</feed>`;

const resp = (body, { ok = true, status = 200 } = {}) => ({
  ok, status,
  text: async () => body,
  json: async () => JSON.parse(body),
  arrayBuffer: async () => new TextEncoder().encode(body).buffer,
});

async function started(yaml = "") {
  const t = setup(`modules:\n  notifications: true\n${yaml}`);
  t.bot.module("notifications").ported = true; // registry is owned by the parent change
  await t.bot.applySettings();
  t.people.mod.permissions.has = (p) => p === "ManageGuild";
  return t;
}

test("parseFeed reads RSS and YouTube/Atom feeds", () => {
  assert.deepEqual(KINDS, ["youtube", "twitch", "rss"]);
  const rss = parseFeed(RSS);
  assert.equal(rss.length, 1);
  assert.deepEqual(rss[0], { id: "h1", title: "Hello", url: "https://blog.test/hello", author: "Blog" });
  const yt = parseFeed(YT);
  assert.deepEqual(yt.map((i) => i.id), ["B", "A"]);
  assert.equal(yt[0].title, "Second");
  assert.equal(yt[0].url, "https://www.youtube.com/watch?v=B");
  assert.equal(yt[0].author, "Some Channel");
  assert.equal(yt[1].author, "Some Channel"); // entry falls back to the feed's author
});

test("youtubeChannelId reads an id out of a channel link without fetching", async () => {
  const id = "UC" + "x".repeat(22);
  assert.equal(await youtubeChannelId({}, `https://www.youtube.com/channel/${id}`), id);
  assert.equal(await youtubeChannelId({}, id), id);
});

test("an alert remembers the first look and only posts what is new, once", async () => {
  const t = await started();
  let xml = RSS;
  const seen = [];
  t.bot.fetch = async (url) => {
    assert.equal(url, "https://blog.test/feed");
    seen.push(url);
    return resp(xml);
  };
  assert.deepEqual(await t.say("mod", "!notify add rss https://blog.test/feed"), [
    "✅ Alert #1 added. New rss posts will go to #general.",
  ]);
  assert.equal(t.sent.filter((p) => typeof p === "string" && p.includes("Hello")).length, 0); // first look: remembered
  xml = RSS_NEW;
  assert.deepEqual(await t.say("mod", "!notify check"), [
    "📰 **Blog**: New post\nhttps://blog.test/new",
    "✅ Checked. 1 new post(s).",
  ]);
  assert.deepEqual(await t.say("mod", "!notify check"), ["✅ Checked. 0 new post(s)."]);
  assert.equal(seen.length, 3);
});

test("notify list, remove and the Manage Server check", async () => {
  const t = await started();
  t.bot.fetch = async () => resp(RSS);
  assert.deepEqual(await t.say("alice", "!notify"), [
    "❌ You are missing Manage Server permission(s) to run this command.",
  ]);
  assert.deepEqual(await t.say("mod", "!notify remove 7"), ["❌ No alert #7 here."]);
  await t.say("mod", "!notify add rss https://blog.test/feed");
  const list = (await t.say("mod", "!notify")).join("\n");
  assert.match(list, /Alerts[\s\S]*1\s+rss\s+https:\/\/blog\.test\/feed\s+#general[\s\S]*`!notify remove <#>` · `!notify check`/);
  assert.deepEqual(await t.say("mod", "!notify remove 1"), ["✅ Alert #1 removed."]);
  assert.deepEqual(await t.say("mod", "!notify"), [
    "No alerts yet. `!notify add youtube <channel link or @handle> [#channel]`, " +
      "`!notify add twitch <name> [#channel]`, `!notify add rss <feed link> [#channel]`.",
  ]);
});

test("bad kinds and channels are refused in Python's words", async () => {
  const t = await started();
  assert.deepEqual(await t.say("mod", "!notify add mastodon someone"), ["❌ Pick one of: youtube, twitch, rss."]);
  assert.deepEqual(await t.say("mod", "!notify add rss https://blog.test/feed #nope"), [
    "❌ I can't find a channel called #nope.",
  ]);
});

test("twitch posts a go-live once with the configured message and role", async () => {
  process.env.TWITCH_CLIENT_ID = "cid";
  process.env.TWITCH_CLIENT_SECRET = "secret";
  try {
    const t = await started(
      "notifications:\n  feeds:\n    - type: twitch\n      source: SomeStreamer\n      channel: general\n      role: Viewers\n      message: \"🔴 {author}: {title} {url}\"\n",
    );
    t.guild.roles.cache.set("r-viewers", { id: "r-viewers", name: "Viewers" });
    t.bot.fetch = async (url, opts) => {
      if (url === "https://id.twitch.tv/oauth2/token") {
        assert.match(String(opts.body), /client_id=cid/);
        return resp('{"access_token":"tok","expires_in":3600}');
      }
      if (url.startsWith("https://api.twitch.tv/helix/streams?")) {
        assert.match(url, /user_login=somestreamer/);
        assert.equal(opts.headers.Authorization, "Bearer tok");
        return resp(JSON.stringify({ data: [{ id: "s1", user_login: "somestreamer", title: "Ranked", user_name: "SomeStreamer" }] }));
      }
      throw new Error(`unexpected ${url}`);
    };
    assert.deepEqual(await t.say("mod", "!notify check"), [
      "@Viewers 🔴 SomeStreamer: Ranked https://twitch.tv/somestreamer",
      "✅ Checked. 1 new post(s).",
    ]);
    assert.deepEqual(await t.say("mod", "!notify check"), ["✅ Checked. 0 new post(s)."]);
  } finally {
    delete process.env.TWITCH_CLIENT_ID;
    delete process.env.TWITCH_CLIENT_SECRET;
  }
});

test("twitch without keys says so quietly and posts nothing", async () => {
  const t = await started("notifications:\n  feeds:\n    - type: twitch\n      source: someone\n      channel: general\n");
  assert.deepEqual(await t.say("mod", "!notify check"), ["✅ Checked. 0 new post(s)."]);
});

test("the poll waits check_minutes and skips until it is due", async () => {
  const t = await started();
  let calls = 0;
  t.bot.fetch = async () => (calls++, resp(RSS));
  t.bot.stores.notify.add("guild1", "rss", "https://blog.test/feed", "chan1");
  const state = { twitch: { token: "", expires: 0 }, ytIds: new Map(), last: Date.now() };
  assert.equal(await tick(t.bot, state), 0);
  assert.equal(calls, 0);
  state.last = 0;
  await tick(t.bot, state);
  assert.equal(calls, 1);
});
