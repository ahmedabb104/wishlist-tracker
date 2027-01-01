import { test } from "node:test";
import assert from "node:assert/strict";
import { checkUrl } from "../extension/lib/checker.js";
import { Discord, scanStopId } from "../extension/lib/discord.js";
import { Gist } from "../extension/lib/gist.js";
import { emptyState } from "../extension/lib/state.js";

const response = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  json: async () => (typeof body === "string" ? JSON.parse(body) : body),
});

// ---------- checker ----------

test("checker: fetch with a price → no tab", async () => {
  let tabs = 0;
  const r = await checkUrl("https://a/p", {
    fetchFn: async () => response(200, "<html>"),
    parseHtml: async () => ({ price: 19.99, blocked: false, available: true }),
    loadInTab: async () => { tabs++; return ""; },
  });
  assert.equal(r.ok, true);
  assert.equal(r.via, "fetch");
  assert.equal(tabs, 0);
});

test("checker: blocked fetch (403) → tab", async () => {
  const r = await checkUrl("https://a/p", {
    fetchFn: async () => response(403, "Just a moment..."),
    parseHtml: async (html) => (html === "TAB" ? { price: 142.2, blocked: false, available: true } : { price: null, blocked: true }),
    loadInTab: async () => "TAB",
  });
  assert.equal(r.ok, true);
  assert.equal(r.via, "tab");
  assert.equal(r.price, 142.2);
});

test("checker: 200 without a price (JS-rendered page) → tab", async () => {
  const r = await checkUrl("https://a/p", {
    fetchFn: async () => response(200, "RAW"),
    parseHtml: async (html) => (html === "TAB" ? { price: 49.9, blocked: false, available: true } : { price: null, blocked: false }),
    loadInTab: async () => "TAB",
  });
  assert.equal(r.via, "tab");
});

test("checker: 404 → unavailable without opening a tab", async () => {
  const r = await checkUrl("https://a/p", {
    fetchFn: async () => response(404, ""),
    parseHtml: async () => { throw new Error("should not parse"); },
    loadInTab: async () => { throw new Error("should not open tab"); },
  });
  assert.deepEqual(r, { ok: true, price: null, available: false, via: "fetch" });
});

test("checker: tab also blocked → failure with both reasons", async () => {
  const r = await checkUrl("https://a/p", {
    fetchFn: async () => response(403, ""),
    parseHtml: async () => ({ price: null, blocked: true }),
    loadInTab: async () => "",
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /blocked.*HTTP 403/);
});

test("checker: network error then tab timeout → failure", async () => {
  const r = await checkUrl("https://a/p", {
    fetchFn: async () => { throw new Error("offline"); },
    parseHtml: async () => ({}),
    loadInTab: async () => { throw new Error("page load timed out"); },
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /timed out.*offline/);
});

// ---------- discord ----------

const msgs = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => ({ id: String(from - i), content: "" }));

test("scanChannel stops at the channel start", async () => {
  const d = new Discord("t", async () => response(200, msgs(1050, 1001)));
  const r = await d.scanChannel("c", null);
  assert.equal(r.messages.length, 50);
  assert.equal(r.coveredFrom, "0");
});

test("scanChannel pages back until it passes stopAtId", async () => {
  const calls = [];
  const d = new Discord("t", async (url) => {
    calls.push(url);
    const before = new URL(url).searchParams.get("before");
    return response(200, before ? msgs(Number(before) - 1, Number(before) - 100) : msgs(1300, 1201));
  });
  const r = await d.scanChannel("c", "1150");
  assert.equal(calls.length, 2);
  assert.equal(r.coveredFrom, "1101");
  assert.equal(r.messages.length, 200);
});

test("Discord retries after a 429", async () => {
  let n = 0;
  const d = new Discord("t", async () => (n++ === 0 ? response(429, { retry_after: 0.01 }) : response(200, { id: "bot" })));
  assert.deepEqual(await d.me(), { id: "bot" });
});

test("Discord surfaces errors with status", async () => {
  const d = new Discord("t", async () => response(403, { message: "Missing Access", code: 50001 }));
  await assert.rejects(() => d.channel("c"), (e) => e.status === 403 && e.code === 50001);
});

test("scanStopId is the oldest of cursor and item message ids", () => {
  const s = emptyState();
  assert.equal(scanStopId(s), null);
  s.discord.lastSeenMessageId = "5000";
  s.items.push({ id: "a", url: "https://x", sourceMessageId: "1200", botReplyId: "1201" });
  assert.equal(scanStopId(s), "1200");
});

// ---------- gist ----------

test("Gist.update re-reads, applies the mutator and writes back", async () => {
  const stored = { content: JSON.stringify({ items: [], discord: { lastSeenMessageId: "1" } }) };
  const g = new Gist("t", "g", async (url, opts = {}) => {
    if (opts.method === "PATCH") {
      stored.content = JSON.parse(opts.body).files["wishlist.json"].content;
      return response(200, {});
    }
    return response(200, { files: { "wishlist.json": { content: stored.content, truncated: false } } });
  });
  const r = await g.update((s) => { s.discord.lastSeenMessageId = "2"; return "done"; });
  assert.equal(r, "done");
  assert.equal(JSON.parse(stored.content).discord.lastSeenMessageId, "2");
  assert.ok(JSON.parse(stored.content).updatedAt);
});

test("Gist.update skips the write when nothing changed", async () => {
  let patches = 0;
  const g = new Gist("t", "g", async (url, opts = {}) => {
    if (opts.method === "PATCH") { patches++; return response(200, {}); }
    return response(200, { files: { "wishlist.json": { content: "{}", truncated: false } } });
  });
  assert.equal(await g.update(() => false), false);
  assert.equal(patches, 0);
});

test("Gist.read follows raw_url when the file is truncated", async () => {
  const g = new Gist("t", "g", async (url) =>
    url === "https://raw/x"
      ? response(200, JSON.stringify({ items: [{ id: "a", url: "https://x" }] }))
      : response(200, { files: { "wishlist.json": { content: "{", truncated: true, raw_url: "https://raw/x" } } })
  );
  const s = await g.read();
  assert.equal(s.items.length, 1);
});

// ---------- default fetch must be called unbound (Chrome throws "Illegal invocation" otherwise) ----------

test("Discord and Gist call the global fetch unbound by default", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = function strictFetch(url) {
    if (this !== undefined && this !== globalThis) throw new TypeError("Failed to execute 'fetch': Illegal invocation");
    return Promise.resolve(
      String(url).includes("/gists/")
        ? response(200, { files: { "wishlist.json": { content: "{}", truncated: false } } })
        : response(200, { id: "bot" })
    );
  };
  try {
    assert.deepEqual(await new Discord("t").me(), { id: "bot" });
    const s = await new Gist("t", "g").read();
    assert.deepEqual(s.items, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});
