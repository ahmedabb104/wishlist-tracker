import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunner } from "../extension/runner.js";
import { normalizeState, emptyState } from "../extension/lib/state.js";

const HER = "111";
const BOT = "999";
const ZARA = "https://www.zara.com/ca/en/soft-knit-top-p05536200.html?v1=554009045&v2=2580512";

function fakeGist(initial = emptyState()) {
  let json = JSON.stringify(initial);
  return {
    writes: 0,
    async read() { return normalizeState(JSON.parse(json)); },
    async write(s) { this.writes++; json = JSON.stringify(s); },
    async update(fn) { const s = await this.read(); const before = JSON.stringify(s); const r = fn(s); if (JSON.stringify(s) !== before) await this.write(s); return r; },
    peek() { return JSON.parse(json); },
    poke(fn) { const s = JSON.parse(json); fn(s); json = JSON.stringify(s); },
  };
}

function fakeDiscord() {
  let nextId = 5000;
  return {
    channel: [],
    sent: [],
    async scanChannel() { return { messages: [...this.channel].reverse(), coveredFrom: "0" }; },
    async send(channelId, body) {
      const m = { id: String(nextId++), channelId, content: body.content, author: { id: BOT, bot: true }, body };
      this.sent.push(m);
      if (channelId === "wish") this.channel.push(m);
      return m;
    },
    post(id, author, content, extra = {}) { this.channel.push({ id, content, author: { id: author }, ...extra }); },
  };
}

function memStore() {
  const m = new Map();
  return { async get(k) { return m.has(k) ? m.get(k) : null; }, async set(k, v) { m.set(k, v); } };
}

function setup({ prices, gist = fakeGist(), deviceId = "devA", clock }) {
  const discord = fakeDiscord();
  let t = Date.parse("2027-01-01T00:00:00Z");
  const now = clock || (() => new Date(t).toISOString());
  const runner = createRunner({
    cfg: { deviceId, deviceName: deviceId, wishlistChannelId: "wish", statusChannelId: "status", herUserId: HER, ownerUserId: "222", botUserId: BOT, webhookId: "555" },
    discord,
    gist,
    checkItem: async (url) => prices(url),
    store: memStore(),
    log: () => {},
    now,
    sleep: async () => {},
    pauseMs: 0,
  });
  return { runner, discord, gist, advance: (h) => { t += h * 3600e3; } };
}

test("end to end: she shares a link → item tracked + reply; later drop → alert; ❌ → removed", async () => {
  let price = 45.9;
  const { runner, discord, gist, advance } = setup({
    prices: async () => ({ ok: true, price, currency: "CAD", originalPrice: null, name: "SOFT KNIT TOP", image: "i.jpg", available: true, via: "fetch" }),
  });

  discord.post("1000", HER, ZARA);
  const r1 = await runner.tick();
  assert.equal(r1.polled.added, 1);
  let st = gist.peek();
  assert.equal(st.items.length, 1);
  assert.equal(st.items[0].price, 45.9);
  assert.equal(st.lease, null);
  assert.equal(st.outbox.length, 0);
  const trackingMsg = discord.sent.find((m) => m.content.startsWith("✅ Tracking: Zara · SOFT KNIT TOP · $45.90"));
  assert.ok(trackingMsg, "tracking reply sent");
  assert.equal(trackingMsg.body.message_reference.message_id, "1000");
  assert.equal(st.items[0].botReplyId, trackingMsg.id);
  assert.ok(st.lastPriceCheckAt, "first tick also runs a price check");

  // 15 minutes later: nothing new, no price check yet, no new messages.
  const sentBefore = discord.sent.length;
  advance(0.25);
  const r2 = await runner.tick();
  assert.equal(r2.checked, null);
  assert.equal(discord.sent.length, sentBefore);

  // 4+ hours later the price drops.
  price = 27.54;
  advance(4.5);
  const r3 = await runner.tick();
  assert.equal(r3.checked.checked, 1);
  const drop = discord.sent.find((m) => m.content.startsWith("📉 Price drop! <@111> Zara · SOFT KNIT TOP: $45.90 → $27.54 (-40%) · lowest yet"));
  assert.ok(drop, "drop alert sent");
  st = gist.peek();
  assert.equal(st.items[0].originalPrice, 45.9);

  // Same price next check: no second alert.
  advance(4.5);
  await runner.tick();
  assert.equal(discord.sent.filter((m) => m.content.startsWith("📉")).length, 1);

  // She reacts ❌ on the bot's tracking reply.
  discord.channel.find((m) => m.id === trackingMsg.id).reactions = [{ count: 1, emoji: { name: "❌" } }];
  advance(0.25);
  await runner.tick();
  assert.equal(gist.peek().items.length, 0);
  assert.ok(discord.sent.some((m) => m.content === "🗑️ Removed: Zara · SOFT KNIT TOP"));
});

test("page add + page remove through the webhook", async () => {
  const { runner, discord, gist } = setup({
    prices: async () => ({ ok: true, price: 19.99, currency: "CAD", name: "Top", available: true }),
  });
  discord.channel.push({ id: "1000", content: "https://www2.hm.com/en_ca/productpage.1260555031.html", webhook_id: "555", author: { id: "555", bot: true } });
  await runner.tick();
  const st = gist.peek();
  assert.equal(st.items.length, 1);
  assert.equal(st.items[0].addedVia, "page");
  const id = st.items[0].id;

  discord.channel.push({ id: "1100", content: `🗑️ Remove: Top (id:${id})`, webhook_id: "555", author: { id: "555", bot: true } });
  await runner.tick({ skipCheck: true });
  assert.equal(gist.peek().items.length, 0);
});

test("failing items are summarised once in #checker-status", async () => {
  const { runner, discord, advance } = setup({ prices: async () => ({ ok: false, error: "blocked by the store" }) });
  discord.post("1000", HER, ZARA);
  await runner.tick(); // first check (1 failure) — tracking reply says couldn't read
  assert.ok(discord.sent.some((m) => m.content.startsWith("⚠️ Couldn't read a price")));
  advance(4.5); await runner.tick(); // 2
  advance(4.5); await runner.tick(); // 3 → newly failing
  advance(4.5); await runner.tick(); // 4 → no new status
  const status = discord.sent.filter((m) => m.channelId === "status");
  assert.equal(status.length, 1);
  assert.match(status[0].content, /Can't check right now: Zara/);
});

test("the other laptop holding the lease → skip", async () => {
  const gist = fakeGist();
  gist.poke((s) => { s.lease = { by: "devB", deviceName: "Personal", until: "2099-01-01T00:00:00.000Z" }; });
  const { runner, discord } = setup({ gist, prices: async () => ({ ok: true, price: 1 }) });
  discord.post("1000", HER, ZARA);
  const r = await runner.tick();
  assert.ok(r.skipped);
  assert.equal(gist.peek().items.length, 0);
  assert.equal(gist.writes, 0, "a laptop without the lease must not write");
});

test("a laptop configured with a different #wishlist channel refuses to poll", async () => {
  const gist = fakeGist();
  gist.poke((s) => { s.discord = { lastSeenMessageId: "1", channelId: "other-channel" }; s.items = [{ id: "a1b2c3d4", url: "https://www.zara.com/x", sourceMessageId: "1000" }]; });
  const { runner } = setup({ gist, prices: async () => ({ ok: true, price: 1 }) });
  await assert.rejects(() => runner.tick(), /doesn't match/);
  assert.equal(gist.peek().items.length, 1, "items survive");
  assert.equal(gist.peek().lease, null, "lease released");
});

test("first poll records the channel the shared list belongs to", async () => {
  const { runner, gist } = setup({ prices: async () => ({ ok: true, price: 1 }) });
  await runner.tick({ skipCheck: true });
  assert.equal(gist.peek().discord.channelId, "wish");
});

test("an interrupted price check resumes where it left off", async () => {
  const urls = [1, 2, 3, 4, 5].map((n) => `https://www.zara.com/ca/en/item-${n}.html`);
  let checks = [];
  let crashAfter = 4;
  const { runner, discord, gist, advance } = setup({
    prices: async (url) => {
      if (crashAfter-- === 0) throw new Error("service worker killed");
      checks.push(url);
      return { ok: true, price: 10, available: true };
    },
  });
  urls.forEach((u, i) => discord.post(String(1000 + i), HER, u));
  // First tick: 5 adds are checked (consumes 4 of the crash budget? no—adds use checkItem too)
  crashAfter = Infinity;
  await runner.tick({ skipCheck: true });
  checks = [];
  crashAfter = 4; // crash on the 5th check of the price run
  advance(4.5);
  await assert.rejects(() => runner.tick({ forceCheck: true }), /killed/);
  assert.equal(checks.length, 4);
  // Lease was released in finally; the run is persisted with the unfinished batch.
  crashAfter = Infinity;
  checks = [];
  await runner.tick();
  assert.deepEqual(checks, [urls[3], urls[4]]); // batch of 3 restarted from item 4
  assert.ok(gist.peek().lastPriceCheckAt);
});

test("a Discord outage keeps messages in the outbox for the next tick", async () => {
  const { runner, discord, gist } = setup({ prices: async () => ({ ok: true, price: 10, name: "X", available: true }) });
  discord.post("1000", HER, ZARA);
  const realSend = discord.send.bind(discord);
  discord.send = async () => { const e = new Error("502"); e.status = 502; throw e; };
  await runner.tick();
  assert.equal(gist.peek().outbox.length, 1);
  discord.send = realSend;
  await runner.tick({ skipCheck: true });
  assert.equal(gist.peek().outbox.length, 0);
  assert.ok(discord.sent.some((m) => m.content.startsWith("✅ Tracking")));
});
