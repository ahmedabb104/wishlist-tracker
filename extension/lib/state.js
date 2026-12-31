// Pure state transitions for the shared wishlist.json (no I/O, no chrome.* APIs).
// Every function mutates the state object it is given; callers re-read the Gist, apply, and write.

import { canonicalUrl, itemId, storeName, registrableDomain, isBuiltinStore, extractUrls } from "./urls.js";

export const PRICE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const FAILING_AFTER = 3;
const SUSPICIOUS_CHANGE = 0.7;
const REMOVE_EMOJI = new Set(["❌", "✖️", "✖"]);

export function emptyState() {
  return normalizeState({});
}

function normalizeItem(it) {
  return {
    id: it.id,
    url: it.url,
    store: it.store || null,
    name: it.name || null,
    image: it.image || null,
    currency: it.currency || null,
    price: it.price ?? null,
    originalPrice: it.originalPrice ?? null,
    lowestPrice: it.lowestPrice ?? null,
    alertedPrice: it.alertedPrice ?? null,
    pendingPrice: it.pendingPrice ?? null,
    available: it.available !== false,
    addedAt: it.addedAt || null,
    addedVia: it.addedVia || "discord",
    sourceMessageId: it.sourceMessageId || null,
    botReplyId: it.botReplyId || null,
    needsTrackingReply: Boolean(it.needsTrackingReply),
    lastCheckedAt: it.lastCheckedAt || null,
    lastSuccessAt: it.lastSuccessAt || null,
    failCount: it.failCount || 0,
    lastError: it.lastError || null,
    history: Array.isArray(it.history) ? it.history : [],
  };
}

export function normalizeState(s) {
  return {
    version: 1,
    updatedAt: s.updatedAt || null,
    lastPriceCheckAt: s.lastPriceCheckAt || null,
    lease: s.lease || null,
    discord: { lastSeenMessageId: (s.discord && s.discord.lastSeenMessageId) || null, channelId: (s.discord && s.discord.channelId) || null },
    checkers: s.checkers || {},
    outbox: Array.isArray(s.outbox) ? s.outbox : [],
    items: Array.isArray(s.items) ? s.items.filter((i) => i && i.id && i.url).map(normalizeItem) : [],
  };
}

const ms = (iso) => new Date(iso).getTime();
const snowflakeGt = (a, b) => BigInt(a) > BigInt(b);
const snowflakeGte = (a, b) => BigInt(a) >= BigInt(b);
const findItem = (state, id) => state.items.find((i) => i.id === id);

// ---------- lease (taking turns between laptops) ----------

export function tryTakeLease(state, deviceId, deviceName, now, durationMs) {
  const l = state.lease;
  if (l && l.by !== deviceId && ms(l.until) > ms(now)) return false;
  state.lease = { by: deviceId, deviceName, until: new Date(ms(now) + durationMs).toISOString() };
  return true;
}

export function holdsLease(state, deviceId, now) {
  return Boolean(state.lease && state.lease.by === deviceId && ms(state.lease.until) > ms(now));
}

export function releaseLease(state, deviceId) {
  if (state.lease && state.lease.by === deviceId) state.lease = null;
}

export function touchChecker(state, deviceId, deviceName, now) {
  state.checkers[deviceId] = { name: deviceName, lastSeenAt: now };
}

export function dueForPriceCheck(state, now) {
  return !state.lastPriceCheckAt || ms(now) - ms(state.lastPriceCheckAt) >= PRICE_CHECK_INTERVAL_MS;
}

// ---------- Discord → plan ----------

/**
 * Decide what a scan of #wishlist means.
 * @param messages Discord message objects from the scan (any order).
 * @param cfg {herUserId, ownerUserId, botUserId, webhookId}
 * @param scan {coveredFrom}: "0" if the scan reached the start of the channel, else the oldest
 *        scanned message id; null if unknown (then deletions are not inferred).
 */
export function planDiscord(state, messages, cfg, { coveredFrom }) {
  const plan = { adds: [], removes: [], duplicates: [], rejects: [], cursor: state.discord.lastSeenMessageId };
  const sorted = [...messages].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  const trustedUsers = [cfg.herUserId, cfg.ownerUserId].filter(Boolean);
  const known = new Set(state.items.map((i) => i.id));
  const trustedDomains = new Set(state.items.filter((i) => i.addedVia === "discord").map((i) => registrableDomain(i.url)));
  const removing = new Set();
  const remove = (id, reason, messageId) => {
    if (removing.has(id) || !known.has(id)) return;
    removing.add(id);
    plan.removes.push({ id, reason, messageId });
  };

  const isOurWebhook = (m) => m.webhook_id && (!cfg.webhookId || m.webhook_id === cfg.webhookId);
  const isTrustedUser = (m) => !m.webhook_id && m.author && m.author.id !== cfg.botUserId &&
    !m.author.bot && (trustedUsers.length === 0 || trustedUsers.includes(m.author.id));

  for (const m of sorted) {
    const isNew = !state.discord.lastSeenMessageId || snowflakeGt(m.id, state.discord.lastSeenMessageId);
    if (isNew && (!plan.cursor || snowflakeGt(m.id, plan.cursor))) plan.cursor = m.id;
    if (!isNew) continue;

    if (isOurWebhook(m)) {
      const rm = /remove.*\(id:([0-9a-f]{8})\)/i.exec(m.content || "");
      if (rm) { remove(rm[1], "page", m.id); continue; }
    }
    const fromPage = isOurWebhook(m);
    if (!fromPage && !isTrustedUser(m)) continue;

    for (const raw of extractUrls(m.content)) {
      const url = canonicalUrl(raw);
      if (!url) continue;
      const id = itemId(url);
      if (known.has(id)) { plan.duplicates.push({ messageId: m.id, id }); continue; }
      if (fromPage && !isBuiltinStore(url) && !trustedDomains.has(registrableDomain(url))) {
        plan.rejects.push({ messageId: m.id, url });
        continue;
      }
      known.add(id);
      if (!fromPage) trustedDomains.add(registrableDomain(url));
      plan.adds.push({ id, url, store: storeName(url), messageId: m.id, via: fromPage ? "page" : "discord" });
    }
  }

  // ❌ reactions on an item's source message or on the bot's reply.
  const byMessage = new Map();
  for (const it of state.items) {
    for (const mid of [it.sourceMessageId, it.botReplyId]) {
      if (!mid) continue;
      if (!byMessage.has(mid)) byMessage.set(mid, []);
      byMessage.get(mid).push(it);
    }
  }
  const seen = new Set(sorted.map((m) => m.id));
  for (const m of sorted) {
    const hasX = (m.reactions || []).some((r) => r.count > 0 && r.emoji && REMOVE_EMOJI.has(r.emoji.name));
    if (!hasX) continue;
    for (const it of byMessage.get(m.id) || []) remove(it.id, "reaction", it.sourceMessageId);
  }

  // Deleted source messages (only inside the range the scan fully covered).
  if (coveredFrom !== null && coveredFrom !== undefined && sorted.length > 0) {
    for (const it of state.items) {
      if (!it.sourceMessageId || seen.has(it.sourceMessageId)) continue;
      if (snowflakeGte(it.sourceMessageId, coveredFrom)) remove(it.id, "deleted", null);
    }
  }
  return plan;
}

// ---------- outbox (bot messages waiting to be sent) ----------

let seq = 0;
function enqueue(state, kind, now, fields) {
  seq = (seq + 1) % 1e6;
  state.outbox.push({ id: `${kind}:${fields.itemId || fields.replyTo || "x"}:${ms(now)}:${seq}`, kind, createdAt: now, ...fields });
}

export function removeFromOutbox(state, ids) {
  const drop = new Set(ids);
  state.outbox = state.outbox.filter((o) => !drop.has(o.id));
}

export function enqueueStatus(state, { failing, recovered }, now) {
  if (!failing.length && !recovered.length) return;
  enqueue(state, "status", now, { data: { failing, recovered } });
}

export function setBotReply(state, itemId, messageId) {
  const it = findItem(state, itemId);
  if (it && !it.botReplyId) it.botReplyId = messageId;
}

// ---------- apply plan ----------

export function applyPlan(state, plan, now) {
  const addedIds = [];
  for (const a of plan.adds) {
    if (findItem(state, a.id)) continue;
    state.items.push(normalizeItem({
      id: a.id, url: a.url, store: a.store, addedAt: now, addedVia: a.via,
      sourceMessageId: a.messageId, needsTrackingReply: true,
    }));
    addedIds.push(a.id);
  }
  for (const r of plan.removes) {
    const it = findItem(state, r.id);
    if (!it) continue;
    state.items = state.items.filter((i) => i.id !== r.id);
    enqueue(state, "removed", now, {
      itemId: r.id,
      replyTo: r.reason === "deleted" ? null : r.messageId,
      data: { name: it.name, store: it.store, reason: r.reason },
    });
  }
  for (const d of plan.duplicates) {
    const it = findItem(state, d.id);
    enqueue(state, "duplicate", now, { itemId: d.id, replyTo: d.messageId, data: { name: it ? it.name : null, store: it ? it.store : null, price: it ? it.price : null, currency: it ? it.currency : null } });
  }
  for (const r of plan.rejects) {
    enqueue(state, "rejected", now, { replyTo: r.messageId, data: { url: r.url } });
  }
  if (plan.cursor && (!state.discord.lastSeenMessageId || snowflakeGt(plan.cursor, state.discord.lastSeenMessageId))) {
    state.discord.lastSeenMessageId = plan.cursor;
  }
  return { addedIds };
}

// ---------- price check results ----------

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * @param result {ok:true, price, currency, originalPrice, name, image, available} or {ok:false, error}
 * @returns {{event: string, alert: null|{from,to,pct,lowestYet}}}
 */
export function applyCheckResult(state, id, result, now) {
  const it = findItem(state, id);
  if (!it) return { event: "missing", alert: null };
  it.lastCheckedAt = now;
  let event;
  let alert = null;

  if (!result.ok) {
    it.failCount += 1;
    it.lastError = String(result.error || "unknown error").slice(0, 200);
    event = it.failCount === FAILING_AFTER ? "newlyFailing" : "failed";
  } else {
    event = it.failCount >= FAILING_AFTER ? "recovered" : "ok";
    it.failCount = 0;
    it.lastError = null;
    it.lastSuccessAt = now;
    it.available = result.available !== false;
    if (result.name && !it.name) it.name = result.name;
    if (result.image && !it.image) it.image = result.image;
    if (result.currency) it.currency = result.currency;

    const p = result.price != null ? round2(result.price) : null;
    if (p !== null) {
      const prev = it.price;
      if (prev === null) {
        it.price = p;
        it.lowestPrice = p;
        it.alertedPrice = p;
        it.history.push({ t: now, p });
      } else if (p !== prev) {
        const change = Math.abs(p - prev) / prev;
        const confirmed = change <= SUSPICIOUS_CHANGE || it.pendingPrice === p;
        if (!confirmed) {
          it.pendingPrice = p;
        } else {
          it.pendingPrice = null;
          it.price = p;
          it.history.push({ t: now, p });
          const ref = it.alertedPrice ?? prev;
          if (p < ref) {
            alert = { from: prev, to: p, pct: Math.round(((prev - p) / prev) * 100), lowestYet: it.lowestPrice === null || p < it.lowestPrice };
          }
          it.alertedPrice = p;
          it.lowestPrice = it.lowestPrice === null ? p : Math.min(it.lowestPrice, p);
        }
      } else {
        it.pendingPrice = null;
      }
      const storeOriginal = result.originalPrice != null && result.originalPrice > it.price ? round2(result.originalPrice) : null;
      const highestSeen = Math.max(...it.history.map((h) => h.p));
      it.originalPrice = storeOriginal ?? (highestSeen > it.price ? highestSeen : it.originalPrice && it.originalPrice > it.price ? it.originalPrice : null);
    }
  }

  if (alert) {
    enqueue(state, "drop", now, { itemId: id, data: { ...alert, name: it.name, store: it.store, url: it.url, image: it.image, currency: it.currency } });
  }
  if (it.needsTrackingReply) {
    it.needsTrackingReply = false;
    enqueue(state, "tracking", now, {
      itemId: id,
      replyTo: it.sourceMessageId,
      data: { name: it.name, store: it.store, price: it.price, originalPrice: it.originalPrice, currency: it.currency, available: it.available },
    });
  }
  return { event, alert };
}
