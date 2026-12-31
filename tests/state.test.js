import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyState,
  normalizeState,
  tryTakeLease,
  holdsLease,
  releaseLease,
  planDiscord,
  applyPlan,
  applyCheckResult,
  dueForPriceCheck,
  removeFromOutbox,
  enqueueStatus,
} from "../extension/lib/state.js";
import { canonicalUrl, itemId } from "../extension/lib/urls.js";

const HER = "111";
const OWNER = "222";
const BOT = "999";
const HOOK = "555";
const CFG = { herUserId: HER, ownerUserId: OWNER, botUserId: BOT, webhookId: HOOK };
const T0 = "2027-01-01T00:00:00.000Z";
const T1 = "2027-01-01T04:30:00.000Z";
const T2 = "2027-01-01T09:00:00.000Z";

const ZARA = "https://www.zara.com/ca/en/soft-knit-top-p05536200.html?v1=554009045&v2=2580512";
const ZARA_ID = itemId(canonicalUrl(ZARA));

const msg = (id, author, content, extra = {}) => ({ id, content, author: { id: author }, ...extra });
const hook = (id, content) => ({ id, content, webhook_id: HOOK, author: { id: HOOK, bot: true } });

function stateWithZara() {
  const s = emptyState();
  applyPlan(s, planDiscord(s, [msg("1000", HER, ZARA)], CFG, { coveredFrom: "0" }), T0);
  s.outbox = [];
  return s;
}

test("normalizeState fills defaults for missing fields", () => {
  const s = normalizeState({ items: [{ id: "x", url: "https://a.com/p" }] });
  assert.equal(s.version, 1);
  assert.deepEqual(s.outbox, []);
  assert.deepEqual(s.items[0].history, []);
  assert.equal(s.items[0].failCount, 0);
});

test("lease: take, hold, refuse other device, expire, release", () => {
  const s = emptyState();
  assert.equal(tryTakeLease(s, "devA", "Work", T0, 5 * 60e3), true);
  assert.equal(holdsLease(s, "devA", T0), true);
  assert.equal(tryTakeLease(s, "devB", "Personal", "2027-01-01T00:02:00.000Z", 5 * 60e3), false);
  assert.equal(tryTakeLease(s, "devB", "Personal", "2027-01-01T00:06:00.000Z", 5 * 60e3), true);
  assert.equal(holdsLease(s, "devA", "2027-01-01T00:06:00.000Z"), false);
  releaseLease(s, "devA");
  assert.equal(s.lease.by, "devB");
  releaseLease(s, "devB");
  assert.equal(s.lease, null);
});

test("planDiscord: her link becomes an item; cursor advances; bot's own messages ignored", () => {
  const s = emptyState();
  const plan = planDiscord(s, [msg("1001", BOT, "✅ Tracking"), msg("1000", HER, `look <${ZARA}>`)], CFG, { coveredFrom: "0" });
  assert.equal(plan.adds.length, 1);
  assert.equal(plan.adds[0].id, ZARA_ID);
  assert.equal(plan.adds[0].via, "discord");
  assert.equal(plan.adds[0].messageId, "1000");
  assert.equal(plan.cursor, "1001");
});

test("planDiscord: messages at or before the cursor are not re-added", () => {
  const s = emptyState();
  s.discord.lastSeenMessageId = "1000";
  const plan = planDiscord(s, [msg("1000", HER, ZARA)], CFG, { coveredFrom: "0" });
  assert.equal(plan.adds.length, 0);
});

test("planDiscord: duplicate link → duplicate reply, not a second item", () => {
  const s = stateWithZara();
  const plan = planDiscord(s, [msg("1000", HER, ZARA), msg("1002", HER, ZARA + "&utm_source=x")], CFG, { coveredFrom: "0" });
  assert.equal(plan.adds.length, 0);
  assert.deepEqual(plan.duplicates, [{ messageId: "1002", id: ZARA_ID }]);
});

test("planDiscord: strangers are ignored", () => {
  const plan = planDiscord(emptyState(), [msg("1000", "777", ZARA)], CFG, { coveredFrom: "0" });
  assert.equal(plan.adds.length, 0);
});

test("planDiscord: page (webhook) links only for known stores", () => {
  const s = emptyState();
  const plan = planDiscord(s, [hook("1000", ZARA), hook("1001", "https://random-shop.example/p/1")], CFG, { coveredFrom: "0" });
  assert.equal(plan.adds.length, 1);
  assert.equal(plan.adds[0].via, "page");
  assert.deepEqual(plan.rejects, [{ messageId: "1001", url: "https://random-shop.example/p/1" }]);
});

test("planDiscord: page link allowed once that store was added from Discord by her", () => {
  const s = emptyState();
  applyPlan(s, planDiscord(s, [msg("1000", HER, "https://random-shop.example/p/1")], CFG, { coveredFrom: "0" }), T0);
  const plan = planDiscord(s, [msg("1000", HER, "https://random-shop.example/p/1"), hook("1001", "https://www.random-shop.example/p/2")], CFG, { coveredFrom: "0" });
  assert.equal(plan.adds.length, 1);
  assert.equal(plan.rejects.length, 0);
});

test("planDiscord: page remove command", () => {
  const s = stateWithZara();
  const plan = planDiscord(s, [msg("1000", HER, ZARA), hook("1005", `🗑️ Remove: SOFT KNIT TOP (id:${ZARA_ID})`)], CFG, { coveredFrom: "0" });
  assert.deepEqual(plan.removes, [{ id: ZARA_ID, reason: "page", messageId: "1005" }]);
});

test("planDiscord: ❌ reaction on her message or the bot reply removes the item", () => {
  const s = stateWithZara();
  s.items[0].botReplyId = "1001";
  const p1 = planDiscord(s, [msg("1000", HER, ZARA, { reactions: [{ count: 1, emoji: { name: "❌" } }] })], CFG, { coveredFrom: "0" });
  assert.deepEqual(p1.removes, [{ id: ZARA_ID, reason: "reaction", messageId: "1000" }]);
  const p2 = planDiscord(s, [msg("1001", BOT, "✅ Tracking", { reactions: [{ count: 1, emoji: { name: "❌" } }] }), msg("1000", HER, ZARA)], CFG, { coveredFrom: "0" });
  assert.deepEqual(p2.removes, [{ id: ZARA_ID, reason: "reaction", messageId: "1000" }]);
});

test("planDiscord: deleted source message removes the item only when the scan covered it", () => {
  const s = stateWithZara();
  // Scan covered back to channel start and message 1000 is gone → deleted.
  const p1 = planDiscord(s, [msg("1010", HER, "hi")], CFG, { coveredFrom: "0" });
  assert.deepEqual(p1.removes, [{ id: ZARA_ID, reason: "deleted", messageId: null }]);
  // Scan only reached back to 1005 → can't tell.
  const p2 = planDiscord(s, [msg("1010", HER, "hi")], CFG, { coveredFrom: "1005" });
  assert.equal(p2.removes.length, 0);
  // Empty scan with no coverage info → can't tell.
  const p3 = planDiscord(s, [], CFG, { coveredFrom: null });
  assert.equal(p3.removes.length, 0);
});

test("applyPlan: adds item with pending tracking reply, removes items with outbox replies", () => {
  const s = emptyState();
  applyPlan(s, planDiscord(s, [msg("1000", HER, ZARA)], CFG, { coveredFrom: "0" }), T0);
  assert.equal(s.items.length, 1);
  const it = s.items[0];
  assert.equal(it.store, "Zara");
  assert.equal(it.price, null);
  assert.equal(it.needsTrackingReply, true);
  assert.equal(s.discord.lastSeenMessageId, "1000");

  applyPlan(s, { adds: [], removes: [{ id: ZARA_ID, reason: "page", messageId: "1005" }], duplicates: [], rejects: [], cursor: "1005" }, T1);
  assert.equal(s.items.length, 0);
  assert.equal(s.outbox.at(-1).kind, "removed");
  assert.equal(s.outbox.at(-1).replyTo, "1005");
});

test("applyPlan: cursor never moves backwards", () => {
  const s = emptyState();
  s.discord.lastSeenMessageId = "2000";
  applyPlan(s, { adds: [], removes: [], duplicates: [], rejects: [], cursor: "1500" }, T0);
  assert.equal(s.discord.lastSeenMessageId, "2000");
});

test("first price check sets prices and queues the tracking reply", () => {
  const s = stateWithZara();
  const r = applyCheckResult(s, ZARA_ID, { ok: true, price: 27.54, currency: "CAD", originalPrice: 45.9, name: "SOFT KNIT TOP", image: "i.jpg", available: true }, T0);
  const it = s.items[0];
  assert.equal(it.price, 27.54);
  assert.equal(it.originalPrice, 45.9);
  assert.equal(it.lowestPrice, 27.54);
  assert.equal(it.alertedPrice, 27.54);
  assert.equal(it.name, "SOFT KNIT TOP");
  assert.deepEqual(it.history, [{ t: T0, p: 27.54 }]);
  assert.equal(r.alert, null);
  assert.equal(it.needsTrackingReply, false);
  assert.equal(s.outbox[0].kind, "tracking");
  assert.equal(s.outbox[0].replyTo, "1000");
});

test("failed first check still queues a tracking reply (couldn't read price)", () => {
  const s = stateWithZara();
  applyCheckResult(s, ZARA_ID, { ok: false, error: "blocked" }, T0);
  assert.equal(s.outbox[0].kind, "tracking");
  assert.equal(s.outbox[0].data.price, null);
});

test("any drop alerts; increase does not; next drop from higher price alerts again", () => {
  const s = stateWithZara();
  applyCheckResult(s, ZARA_ID, { ok: true, price: 45.9, currency: "CAD", available: true }, T0);
  s.outbox = [];
  const r1 = applyCheckResult(s, ZARA_ID, { ok: true, price: 44.9, available: true }, T1);
  assert.deepEqual(r1.alert, { from: 45.9, to: 44.9, pct: 2, lowestYet: true });
  assert.equal(s.outbox[0].kind, "drop");
  assert.equal(s.items[0].alertedPrice, 44.9);

  const r2 = applyCheckResult(s, ZARA_ID, { ok: true, price: 49.9, available: true }, T2);
  assert.equal(r2.alert, null);
  assert.equal(s.items[0].alertedPrice, 49.9);
  assert.equal(s.items[0].originalPrice, null); // at its highest → nothing to strike through

  const r3 = applyCheckResult(s, ZARA_ID, { ok: true, price: 45.9, available: true }, "2027-01-02T00:00:00.000Z");
  assert.equal(r3.alert.lowestYet, false);
  assert.equal(s.items[0].originalPrice, 49.9); // highest seen
  assert.equal(s.items[0].history.length, 4);
});

test("same price again: no alert, no history entry", () => {
  const s = stateWithZara();
  applyCheckResult(s, ZARA_ID, { ok: true, price: 45.9, available: true }, T0);
  const r = applyCheckResult(s, ZARA_ID, { ok: true, price: 45.9, available: true }, T1);
  assert.equal(r.alert, null);
  assert.equal(s.items[0].history.length, 1);
  assert.equal(s.items[0].lastCheckedAt, T1);
});

test("a >70% jump waits for confirmation on the next check", () => {
  const s = stateWithZara();
  applyCheckResult(s, ZARA_ID, { ok: true, price: 100, available: true }, T0);
  s.outbox = [];
  const r1 = applyCheckResult(s, ZARA_ID, { ok: true, price: 9.99, available: true }, T1);
  assert.equal(r1.alert, null);
  assert.equal(s.items[0].price, 100);
  assert.equal(s.items[0].pendingPrice, 9.99);
  const r2 = applyCheckResult(s, ZARA_ID, { ok: true, price: 9.99, available: true }, T2);
  assert.equal(r2.alert.to, 9.99);
  assert.equal(s.items[0].pendingPrice, null);
});

test("an unconfirmed jump is discarded", () => {
  const s = stateWithZara();
  applyCheckResult(s, ZARA_ID, { ok: true, price: 100, available: true }, T0);
  applyCheckResult(s, ZARA_ID, { ok: true, price: 9.99, available: true }, T1);
  applyCheckResult(s, ZARA_ID, { ok: true, price: 100, available: true }, T2);
  assert.equal(s.items[0].pendingPrice, null);
  assert.equal(s.items[0].price, 100);
});

test("store-reported original price wins over highest seen", () => {
  const s = stateWithZara();
  applyCheckResult(s, ZARA_ID, { ok: true, price: 27.54, originalPrice: 45.9, available: true }, T0);
  applyCheckResult(s, ZARA_ID, { ok: true, price: 25, originalPrice: 45.9, available: true }, T1);
  assert.equal(s.items[0].originalPrice, 45.9);
});

test("failures count up; third failure reports newlyFailing; success reports recovered", () => {
  const s = stateWithZara();
  applyCheckResult(s, ZARA_ID, { ok: true, price: 45.9, available: true }, T0);
  assert.equal(applyCheckResult(s, ZARA_ID, { ok: false, error: "blocked" }, T1).event, "failed");
  applyCheckResult(s, ZARA_ID, { ok: false, error: "blocked" }, T1);
  assert.equal(applyCheckResult(s, ZARA_ID, { ok: false, error: "blocked" }, T1).event, "newlyFailing");
  assert.equal(s.items[0].failCount, 3);
  assert.equal(s.items[0].price, 45.9);
  assert.equal(applyCheckResult(s, ZARA_ID, { ok: true, price: 45.9, available: true }, T2).event, "recovered");
  assert.equal(s.items[0].failCount, 0);
});

test("unavailable product (404 / out of stock) is a success with available=false", () => {
  const s = stateWithZara();
  applyCheckResult(s, ZARA_ID, { ok: true, price: null, available: false }, T0);
  assert.equal(s.items[0].available, false);
  assert.equal(s.items[0].failCount, 0);
});

test("check result for an item removed meanwhile is ignored", () => {
  const s = emptyState();
  const r = applyCheckResult(s, "deadbeef", { ok: true, price: 1, available: true }, T0);
  assert.equal(r.event, "missing");
});

test("dueForPriceCheck after 4 hours", () => {
  const s = emptyState();
  assert.equal(dueForPriceCheck(s, T0), true);
  s.lastPriceCheckAt = T0;
  assert.equal(dueForPriceCheck(s, "2027-01-01T03:59:00.000Z"), false);
  assert.equal(dueForPriceCheck(s, T1), true);
});

test("outbox helpers", () => {
  const s = emptyState();
  enqueueStatus(s, { failing: ["A"], recovered: [] }, T0);
  enqueueStatus(s, { failing: [], recovered: [] }, T0); // nothing to say → nothing queued
  assert.equal(s.outbox.length, 1);
  removeFromOutbox(s, [s.outbox[0].id]);
  assert.equal(s.outbox.length, 0);
});
