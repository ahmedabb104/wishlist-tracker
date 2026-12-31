import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as L from "../site/lib.js";

const sample = JSON.parse(fs.readFileSync(new URL("../site/sample-wishlist.json", import.meta.url), "utf8"));
const byId = Object.fromEntries(sample.items.map((i) => [i.id, i]));

test("parseConfig", () => {
  const enc = encodeURIComponent("https://discord.com/api/webhooks/123/abc-DEF_9");
  assert.deepEqual(L.parseConfig(`#g=abc123&w=${enc}`), { demo: false, g: "abc123", w: "https://discord.com/api/webhooks/123/abc-DEF_9" });
  assert.deepEqual(L.parseConfig("#g=abc123&w=https://discord.com/api/webhooks/123/abc"), { demo: false, g: "abc123", w: "https://discord.com/api/webhooks/123/abc" });
  assert.equal(L.parseConfig("#demo").demo, true);
  assert.deepEqual(L.parseConfig(""), { demo: false, g: null, w: null });
  assert.equal(L.parseConfig("#g=../evil").g, null);
});

test("isDiscordWebhook", () => {
  assert.ok(L.isDiscordWebhook("https://discord.com/api/webhooks/1/x"));
  assert.ok(L.isDiscordWebhook("https://discordapp.com/api/webhooks/1/x"));
  assert.ok(L.isDiscordWebhook("https://discord.com/api/v10/webhooks/1/x"));
  assert.ok(!L.isDiscordWebhook("https://discord.com/api/channels/1/messages"));
  assert.ok(!L.isDiscordWebhook("http://discord.com/api/webhooks/1/x"));
  assert.ok(!L.isDiscordWebhook("https://evil.com/api/webhooks/1/x"));
  assert.ok(!L.isDiscordWebhook("https://discord.com.evil.com/api/webhooks/1/x"));
});

test("extractHttpsUrl", () => {
  assert.equal(L.extractHttpsUrl("Soft Knit Top | ZARA https://www.zara.com/ca/en/x-p1.html?v1=2"), "https://www.zara.com/ca/en/x-p1.html?v1=2");
  assert.equal(L.extractHttpsUrl("see (https://www2.hm.com/en_ca/p.1.html)."), "https://www2.hm.com/en_ca/p.1.html");
  assert.equal(L.extractHttpsUrl("http://insecure.com/x"), null);
  assert.equal(L.extractHttpsUrl("no link here"), null);
  assert.equal(L.extractHttpsUrl("javascript:alert(1)"), null);
});

test("urlKey and canonicalUrl", () => {
  assert.equal(L.urlKey("https://WWW.Zara.com/ca/en/x.html/?v1=1#frag"), "www.zara.com/ca/en/x.html");
  assert.equal(L.canonicalUrl("https://Shop.com/p?b=2&utm_source=x&a=1&fbclid=z#f"), "https://shop.com/p?a=1&b=2");
});

test("safeUrl", () => {
  assert.equal(L.safeUrl("javascript:alert(1)"), null);
  assert.equal(L.safeUrl("http://x.com/a.jpg"), null);
  assert.equal(L.safeUrl("https://x.com/a.jpg"), "https://x.com/a.jpg");
  assert.equal(L.safeUrl("data:image/svg+xml,<svg/>"), null);
  assert.equal(L.safeUrl("data:image/svg+xml,<svg/>", { allowDataImage: true }), "data:image/svg+xml,<svg/>");
  assert.equal(L.safeUrl("data:text/html,<b>", { allowDataImage: true }), null);
});

test("discount + badge", () => {
  assert.equal(L.discountBadge(byId.a1b2c3d4), "-40%");
  assert.equal(L.discountBadge(byId.b2c3d4e5), "-10%");
  assert.equal(L.discountBadge(byId.d4e5f6a7), null);
  assert.equal(L.discountBadge(byId.c9d0e1f2), null);
});

test("sortItems discount then newest", () => {
  const ids = L.sortItems(sample.items, "discount").map((i) => i.id);
  // discounted first, biggest first
  const discounted = ids.slice(0, 5);
  const ds = discounted.map((id) => L.discountOf(byId[id]));
  assert.deepEqual([...ds].sort((a, b) => b - a), ds);
  assert.ok(ds.every((d) => d > 0));
  // the rest newest first
  const rest = ids.slice(5).map((id) => Date.parse(byId[id].addedAt));
  assert.deepEqual([...rest].sort((a, b) => b - a), rest);
  const newest = L.sortItems(sample.items, "newest").map((i) => i.id);
  assert.equal(newest[0], "c9d0e1f2");
});

test("isLowestYet", () => {
  assert.equal(L.isLowestYet(byId.a1b2c3d4), true);
  assert.equal(L.isLowestYet(byId.e5f6a7b8), false); // 75 > lowest 69
  assert.equal(L.isLowestYet(byId.d4e5f6a7), false); // single history point
  assert.equal(L.isLowestYet(byId.b8c9d0e1), false); // price went up
  assert.equal(L.isLowestYet(byId.c9d0e1f2), false); // null price
});

test("itemStates", () => {
  assert.deepEqual(L.itemStates(byId.f6a7b8c9), ["Couldn't check recently"]);
  assert.deepEqual(L.itemStates(byId.a7b8c9d0), ["Unavailable"]);
  assert.deepEqual(L.itemStates(byId.c9d0e1f2), ["Checking price…"]);
  assert.deepEqual(L.itemStates(byId.a1b2c3d4), []);
});

test("formatPrice", () => {
  assert.equal(L.formatPrice(27.54, "CAD"), "$27.54");
  assert.equal(L.formatPrice(10, undefined), "$10.00");
  assert.equal(L.formatPrice(10, "USD"), "US$10.00");
  assert.equal(L.formatPrice(null, "CAD"), "");
});

test("relativeTime", () => {
  const now = Date.parse("2026-12-31T22:00:00Z");
  assert.equal(L.relativeTime(null, now), "never");
  assert.equal(L.relativeTime("2026-12-31T20:00:00Z", now), "2h ago");
  assert.equal(L.relativeTime("2026-12-31T21:55:00Z", now), "5 min ago");
  assert.equal(L.relativeTime("2026-12-31T21:59:40Z", now), "just now");
  assert.equal(L.relativeTime("2026-12-29T22:00:00Z", now), "2 days ago");
});

test("sparklinePath", () => {
  assert.equal(L.sparklinePath([{ t: "2026-12-01T00:00:00Z", p: 1 }]), null);
  const d = L.sparklinePath(byId.c3d4e5f6.history, { now: Date.parse("2026-12-31T00:00:00Z") });
  assert.match(d, /^M2 2 H[\d.]+ V[\d.]+ H[\d.]+ V22 H98$/);
});

test("prunePending / pruneRemoving", () => {
  const now = Date.parse("2026-12-31T22:00:00Z");
  const url = "https://www.zara.com/ca/en/soft-knit-top-p00000001.html?v1=999";
  const key = L.urlKey(url);
  const seen = L.idsMatchingKey(sample.items, key); // other colour already tracked
  assert.deepEqual(seen, ["a1b2c3d4"]);
  const p = [{ url, key, at: now - 1000, seenIds: seen }];
  assert.equal(L.prunePending(p, sample.items, now).length, 1); // still waiting
  const withNew = [...sample.items, { id: "eeeeeeee", url }];
  assert.equal(L.prunePending(p, withNew, now).length, 0); // appeared
  assert.equal(L.prunePending([{ ...p[0], at: now - 25 * 3600e3 }], sample.items, now).length, 0); // expired
  assert.deepEqual(L.pruneRemoving({ a1b2c3d4: now - 1000, zzzzzzzz: now - 1000 }, sample.items, now), { a1b2c3d4: now - 1000 });
});

test("findTracked ignores tracking params", () => {
  assert.equal(L.findTracked(sample.items, "https://www.zara.com/ca/en/soft-knit-top-p00000001.html?utm_source=ig&v1=100000001").id, "a1b2c3d4");
  assert.equal(L.findTracked(sample.items, "https://www.zara.com/ca/en/soft-knit-top-p00000001.html?v1=2"), null);
});

test("webhook bodies", () => {
  const add = L.buildAddBody("https://www.zara.com/ca/en/soft-knit-top-p00000001.html?v1=100000001");
  const rem = L.buildRemoveBody(byId.a1b2c3d4);
  console.log("ADD", JSON.stringify(add));
  console.log("REMOVE", JSON.stringify(rem));
  assert.deepEqual(add, { content: "https://www.zara.com/ca/en/soft-knit-top-p00000001.html?v1=100000001", username: "Wishlist page", allowed_mentions: { parse: [] } });
  assert.equal(rem.content, "🗑️ Remove: Soft Knit Top (id:a1b2c3d4)");
  assert.match(L.buildRemoveBody({ id: "x1", name: "a".repeat(400) }).content, /… \(id:x1\)$/);
});
