import { test } from "node:test";
import assert from "node:assert/strict";
import { formatOutbox, money } from "../extension/lib/messages.js";

const CFG = { herUserId: "111" };

test("money formats CAD the Canadian way", () => {
  assert.equal(money(27.54, "CAD"), "$27.54");
  assert.equal(money(158, "CAD"), "$158.00");
  assert.equal(money(10, null), "$10.00");
});

test("tracking reply with sale info, as a reply, with no pings", () => {
  const m = formatOutbox({ kind: "tracking", replyTo: "1000", data: { store: "Zara", name: "SOFT KNIT TOP", price: 27.54, originalPrice: 45.9, currency: "CAD", available: true } }, CFG);
  assert.equal(m.channel, "wishlist");
  assert.equal(m.body.content, "✅ Tracking: Zara · SOFT KNIT TOP · $27.54 (40% off $45.90)");
  assert.deepEqual(m.body.message_reference, { message_id: "1000", fail_if_not_exists: false });
  assert.deepEqual(m.body.allowed_mentions, { parse: [], replied_user: false });
});

test("tracking reply when no price could be read", () => {
  const m = formatOutbox({ kind: "tracking", replyTo: "1000", data: { store: "Aritzia", name: null, price: null } }, CFG);
  assert.equal(m.body.content, "⚠️ Couldn't read a price from this link yet. I'll keep trying.");
});

test("drop alert mentions her and carries an embed", () => {
  const m = formatOutbox({ kind: "drop", itemId: "a", data: { store: "Aritzia", name: "New Helix Barrel Pant", from: 158, to: 142.2, pct: 10, lowestYet: true, url: "https://www.aritzia.com/x", image: "https://img/x.jpg", currency: "CAD" } }, CFG);
  assert.equal(m.body.content, "📉 Price drop! <@111> Aritzia · New Helix Barrel Pant: $158.00 → $142.20 (-10%) · lowest yet");
  assert.deepEqual(m.body.allowed_mentions, { parse: [], users: ["111"] });
  assert.equal(m.body.embeds[0].url, "https://www.aritzia.com/x");
  assert.equal(m.body.embeds[0].image.url, "https://img/x.jpg");
  assert.equal(m.body.message_reference, undefined);
});

test("removed, duplicate, rejected, status", () => {
  assert.equal(formatOutbox({ kind: "removed", replyTo: "5", data: { store: "Gap", name: "Sweater" } }, CFG).body.content, "🗑️ Removed: Gap · Sweater");
  assert.equal(formatOutbox({ kind: "removed", replyTo: null, data: { store: "Gap", name: null } }, CFG).body.message_reference, undefined);
  assert.equal(formatOutbox({ kind: "duplicate", replyTo: "6", data: { store: "Gap", name: "Sweater", price: 75, currency: "CAD" } }, CFG).body.content, "👍 Already tracking: Gap · Sweater · now $75.00");
  assert.match(formatOutbox({ kind: "rejected", replyTo: "7", data: { url: "https://x.example/p" } }, CFG).body.content, /<https:\/\/x\.example\/p>/);
  const st = formatOutbox({ kind: "status", data: { failing: ["Zara · Top"], recovered: ["Gap · Sweater"] } }, CFG);
  assert.equal(st.channel, "status");
  assert.equal(st.body.content, "⚠️ Can't check right now: Zara · Top\n✅ Working again: Gap · Sweater");
});
