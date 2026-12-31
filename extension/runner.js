// One "tick" of the checker: take the lease, read Discord, check prices when due, send bot messages.
// All I/O is injected (Discord client, Gist client, item checker, local storage) so this runs in tests.

import {
  tryTakeLease, holdsLease, releaseLease, touchChecker, dueForPriceCheck,
  planDiscord, applyPlan, applyCheckResult, removeFromOutbox, setBotReply, enqueueStatus,
} from "./lib/state.js";
import { scanStopId } from "./lib/discord.js";
import { formatOutbox } from "./lib/messages.js";

export const LEASE_MS = 5 * 60 * 1000;
const BATCH = 3;

export class LeaseLost extends Error {}

/**
 * @param deps.cfg       {deviceId, deviceName, wishlistChannelId, statusChannelId, herUserId, ownerUserId, botUserId, webhookId}
 * @param deps.discord   Discord client
 * @param deps.gist      Gist client
 * @param deps.checkItem async (url) => checkUrl result
 * @param deps.store     {get(key), set(key, value)} persistent per-laptop storage
 * @param deps.log       (line) => void
 * @param deps.now       () => ISO string
 * @param deps.sleep     (ms) => Promise
 * @param deps.pauseMs   pause between item checks
 */
export function createRunner(deps) {
  const { cfg, discord, gist, checkItem, store, log } = deps;
  const now = deps.now || (() => new Date().toISOString());
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const pauseMs = deps.pauseMs ?? 1500;

  const renew = (s) => {
    if (!tryTakeLease(s, cfg.deviceId, cfg.deviceName, now(), LEASE_MS)) throw new LeaseLost("another laptop took over");
  };
  const label = (it) => `${it.store || "Store"} · ${it.name || it.url}`;

  async function flushOutbox() {
    const s = await gist.read();
    if (!s.outbox.length) return 0;
    const done = [];
    const replies = [];
    for (const entry of s.outbox.slice(0, 25)) {
      const { channel, body } = formatOutbox(entry, cfg);
      const channelId = channel === "status" ? cfg.statusChannelId : cfg.wishlistChannelId;
      if (!channelId || !body.content) { done.push(entry.id); continue; }
      try {
        const m = await discord.send(channelId, body);
        done.push(entry.id);
        if (entry.kind === "tracking" && entry.itemId && m && m.id) replies.push([entry.itemId, m.id]);
      } catch (e) {
        if (e.status === 400 || e.status === 404) { log(`Dropped a bot message Discord refused: ${e.message}`); done.push(entry.id); continue; }
        log(`Couldn't send to Discord, will retry: ${e.message}`);
        break;
      }
    }
    if (done.length) {
      await gist.update((st) => { removeFromOutbox(st, done); for (const [id, mid] of replies) setBotReply(st, id, mid); });
    }
    return done.length;
  }

  async function checkAndApply(ids) {
    const s = await gist.read();
    const results = [];
    for (const id of ids) {
      const it = s.items.find((i) => i.id === id);
      if (!it) continue;
      results.push([id, await checkItem(it.url)]);
      if (pauseMs) await sleep(pauseMs);
    }
    if (!results.length) return [];
    return gist.update((st) => {
      renew(st);
      return results.map(([id, r]) => {
        const ev = applyCheckResult(st, id, r, now());
        const it = st.items.find((i) => i.id === id);
        return { id, ...ev, label: it ? label(it) : id };
      });
    });
  }

  // The shared list remembers which #wishlist channel it belongs to; a laptop with a different
  // channel ID in its settings would otherwise think every item's message was deleted.
  function checkChannel(s) {
    if (s.discord.channelId && s.discord.channelId !== cfg.wishlistChannelId) {
      throw new Error(`This laptop's #wishlist channel ID (${cfg.wishlistChannelId}) doesn't match the shared list's (${s.discord.channelId}). Fix it in the settings.`);
    }
  }

  async function pollDiscord() {
    const before = await gist.read();
    checkChannel(before);
    const { messages, coveredFrom } = await discord.scanChannel(cfg.wishlistChannelId, scanStopId(before));
    const ids = { herUserId: cfg.herUserId, ownerUserId: cfg.ownerUserId, botUserId: cfg.botUserId, webhookId: cfg.webhookId };
    const { plan, addedIds } = await gist.update((s) => {
      renew(s);
      checkChannel(s);
      s.discord.channelId = cfg.wishlistChannelId;
      const p = planDiscord(s, messages, ids, { coveredFrom });
      return { plan: p, ...applyPlan(s, p, now()) };
    });
    if (addedIds.length) log(`Added ${addedIds.length} item(s) from Discord`);
    if (plan.removes.length) log(`Removed ${plan.removes.length} item(s)`);
    if (addedIds.length) await checkAndApply(addedIds);
    await flushOutbox();
    return { added: addedIds.length, removed: plan.removes.length };
  }

  async function priceCheck() {
    let run = await store.get("run");
    if (!run) {
      const s = await gist.read();
      run = { startedAt: now(), remaining: s.items.map((i) => i.id), failing: [], recovered: [], checked: 0 };
      await store.set("run", run);
      log(`Price check started (${run.remaining.length} items)`);
    } else {
      log(`Resuming price check (${run.remaining.length} items left)`);
    }
    while (run.remaining.length) {
      const batch = run.remaining.slice(0, BATCH);
      const events = await checkAndApply(batch);
      for (const ev of events) {
        if (ev.event === "newlyFailing") run.failing.push(ev.label);
        if (ev.event === "recovered") run.recovered.push(ev.label);
        if (ev.alert) log(`Price drop: ${ev.label} ${ev.alert.from} → ${ev.alert.to}`);
      }
      run.checked += events.length;
      run.remaining = run.remaining.slice(batch.length);
      await store.set("run", run);
      await flushOutbox();
    }
    await gist.update((s) => {
      renew(s);
      s.lastPriceCheckAt = now();
      enqueueStatus(s, { failing: run.failing, recovered: run.recovered }, now());
    });
    await store.set("run", null);
    await flushOutbox();
    log(`Price check done (${run.checked} items)`);
    return { checked: run.checked, failing: run.failing.length };
  }

  async function tick({ forceCheck = false, skipCheck = false } = {}) {
    const took = await gist.update((s) => {
      const ok = tryTakeLease(s, cfg.deviceId, cfg.deviceName, now(), LEASE_MS);
      if (ok) touchChecker(s, cfg.deviceId, cfg.deviceName, now());
      return ok;
    });
    if (!took) return { skipped: "the other laptop is checking right now" };
    await sleep(3000);
    const s = await gist.read();
    if (!holdsLease(s, cfg.deviceId, now())) return { skipped: "the other laptop took over" };
    try {
      const polled = await pollDiscord();
      const pending = await store.get("run");
      let checked = null;
      if (!skipCheck && (pending || forceCheck || dueForPriceCheck(s, now()))) checked = await priceCheck();
      return { polled, checked };
    } finally {
      await gist.update((st) => releaseLease(st, cfg.deviceId)).catch((e) => log(`Couldn't release lease: ${e.message}`));
    }
  }

  return { tick, pollDiscord, priceCheck, flushOutbox };
}
