// Service worker: schedules ticks and answers the options page.

import { createRunner } from "./runner.js";
import { Discord } from "./lib/discord.js";
import { Gist } from "./lib/gist.js";
import { checkUrl } from "./lib/checker.js";
import {
  getSettings, saveSettings, isConfigured, localStore, log, setBadge,
  parseHtml, loadInTab, closeCheckWindow,
} from "./lib/browser.js";

const TICK_MINUTES = 15;
const PAGE_WEBHOOK_NAME = "Wishlist page";

function ensureAlarm() {
  chrome.alarms.get("tick", (a) => {
    if (!a) chrome.alarms.create("tick", { periodInMinutes: TICK_MINUTES, delayInMinutes: 1 });
  });
}
chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "tick") runTick({}); });
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

// Discord rejects bot requests that carry a browser User-Agent (403 "internal network error",
// code 40333). fetch() can't set User-Agent, so a header rule rewrites it. tabIds: [TAB_ID_NONE]
// limits it to requests not made by a tab (this extension's worker), so Discord open in a
// normal tab is untouched. Session rules vanish on browser restart, so install on every start.
const DISCORD_UA_RULE_ID = 1;
const discordUaReady = chrome.declarativeNetRequest
  .updateSessionRules({
    removeRuleIds: [DISCORD_UA_RULE_ID],
    addRules: [{
      id: DISCORD_UA_RULE_ID,
      priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: [{ header: "User-Agent", operation: "set", value: "DiscordBot (https://github.com, 1.0)" }],
      },
      condition: {
        urlFilter: "||discord.com/api/",
        resourceTypes: ["xmlhttprequest", "other"],
        tabIds: [chrome.tabs.TAB_ID_NONE],
      },
    }],
  })
  .catch((e) => log(`Couldn't install the Discord header rule: ${e.message}`));

async function clients(settings) {
  await discordUaReady;
  const discord = new Discord(settings.discordToken);
  const gist = new Gist(settings.githubToken, settings.gistId);
  if (!settings.botUserId) {
    const me = await discord.me();
    settings = { ...settings, ...(await saveSettings({ botUserId: me.id })) };
  }
  return { discord, gist, settings };
}

let running = null;

function runTick(opts) {
  if (running) return running;
  running = (async () => {
    const started = new Date().toISOString();
    try {
      await closeCheckWindow(); // leftover from an interrupted run
      const s0 = await getSettings();
      if (!isConfigured(s0)) { await log("Not set up yet: open the extension's settings."); return { skipped: "not configured" }; }
      const { discord, gist, settings } = await clients(s0);
      const runner = createRunner({
        cfg: settings,
        discord,
        gist,
        checkItem: (url) => checkUrl(url, { fetchFn: fetch, parseHtml, loadInTab }),
        store: localStore,
        log: (l) => log(l),
      });
      const result = await runner.tick(opts);
      if (result.skipped) await log(`Skipped: ${result.skipped}`);
      await localStore.set("lastRun", { at: started, ok: true, result });
      await localStore.set("errorsInRow", 0);
      await setBadge(false);
      return result;
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      await log(`Error: ${message}`);
      await localStore.set("lastRun", { at: started, ok: false, error: message });
      await setBadge(true);
      await reportError(message);
      return { error: message };
    } finally {
      await closeCheckWindow();
      running = null;
    }
  })();
  return running;
}

// Post persistent errors (3 failed ticks in a row, so not a one-off offline wake-up) to
// #checker-status, at most every 6 hours.
async function reportError(message) {
  try {
    const inRow = ((await localStore.get("errorsInRow")) || 0) + 1;
    await localStore.set("errorsInRow", inRow);
    if (inRow < 3) return;
    await discordUaReady;
    const s = await getSettings();
    if (!s.discordToken || !s.statusChannelId) return;
    const last = await localStore.get("lastErrorPostAt");
    if (last && Date.now() - last < 6 * 3600e3) return;
    await new Discord(s.discordToken).send(s.statusChannelId, { content: `⚠️ Price checker on ${s.deviceName} hit an error: ${message.slice(0, 1500)}`, allowed_mentions: { parse: [] } });
    await localStore.set("lastErrorPostAt", Date.now());
  } catch { /* Discord itself may be the problem */ }
}

// ---------- options page actions ----------

async function testConnection() {
  await discordUaReady;
  const s = await getSettings();
  const lines = [];
  const ok = (t) => lines.push(`✅ ${t}`);
  const bad = (t) => lines.push(`❌ ${t}`);
  if (s.discordToken) {
    const d = new Discord(s.discordToken);
    try {
      const me = await d.me();
      ok(`Discord bot: ${me.username}`);
      await saveSettings({ botUserId: me.id });
      for (const [name, id] of [["#wishlist", s.wishlistChannelId], ["#checker-status", s.statusChannelId]]) {
        if (!id) { bad(`${name} channel ID missing`); continue; }
        try { const c = await d.channel(id); ok(`${name} channel: #${c.name}`); } catch (e) { bad(`${name}: ${e.message}`); }
      }
      if (s.wishlistChannelId) {
        try {
          const recent = await d.messages(s.wishlistChannelId, { limit: 20 });
          const human = recent.filter((m) => !m.author.bot && !m.webhook_id);
          if (human.length && human.every((m) => !m.content && !(m.embeds || []).length && !(m.attachments || []).length)) {
            bad("Bot can't read message text: turn on Message Content Intent in the Discord developer portal (Bot tab)");
          } else {
            ok(`Can read #wishlist messages${human.length ? "" : " (post a test message to fully confirm)"}`);
          }
        } catch (e) { bad(`Reading #wishlist: ${e.message}`); }
      }
    } catch (e) { bad(`Discord bot token: ${e.message}`); }
  } else bad("Discord bot token missing");

  if (s.githubToken && s.gistId) {
    try {
      const g = new Gist(s.githubToken, s.gistId);
      const st = await g.read();
      ok(`Gist readable (${st.items.length} items)`);
      await g.update(() => {});
      ok("Gist writable");
    } catch (e) { bad(`Gist: ${e.message}`); }
  } else bad("GitHub token or Gist ID missing");
  if (!s.herUserId) bad("Her Discord user ID missing (needed to notify her)");
  return lines.join("\n");
}

async function createGist() {
  const s = await getSettings();
  if (!s.githubToken) throw new Error("Paste the GitHub token first");
  if (s.gistId) throw new Error("A Gist ID is already set");
  const id = await Gist.create(s.githubToken);
  await saveSettings({ gistId: id });
  return id;
}

async function createPageLink() {
  await discordUaReady;
  const s = await getSettings();
  if (!s.discordToken || !s.wishlistChannelId) throw new Error("Discord settings missing");
  if (!s.gistId) throw new Error("Gist ID missing");
  if (!s.pageBaseUrl) throw new Error("Wishlist page address missing");
  const d = new Discord(s.discordToken);
  const hooks = await d.webhooks(s.wishlistChannelId);
  let hook = hooks.find((h) => h.name === PAGE_WEBHOOK_NAME && h.token);
  if (!hook) hook = await d.createWebhook(s.wishlistChannelId, PAGE_WEBHOOK_NAME);
  await saveSettings({ webhookId: hook.id });
  const webhookUrl = `https://discord.com/api/webhooks/${hook.id}/${hook.token}`;
  const base = s.pageBaseUrl.replace(/#.*$/, "");
  return `${base}#g=${encodeURIComponent(s.gistId)}&w=${encodeURIComponent(webhookUrl)}`;
}

async function status() {
  const s = await getSettings();
  const { log: lines = [] } = await chrome.storage.local.get("log");
  const lastRun = await localStore.get("lastRun");
  const run = await localStore.get("run");
  let shared = null;
  if (isConfigured(s)) {
    try {
      const st = await new Gist(s.githubToken, s.gistId).read();
      shared = { items: st.items.length, lastPriceCheckAt: st.lastPriceCheckAt, lease: st.lease, checkers: st.checkers, outbox: st.outbox.length, failing: st.items.filter((i) => i.failCount >= 3).length };
    } catch (e) { shared = { error: e.message }; }
  }
  return { settings: { ...s, discordToken: s.discordToken ? "set" : "", githubToken: s.githubToken ? "set" : "" }, log: lines, lastRun, run, shared, running: Boolean(running) };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "background") return false;
  const handlers = {
    status,
    getSettings: async () => { const s = await getSettings(); return { ...s, discordToken: s.discordToken ? "••••••" : "", githubToken: s.githubToken ? "••••••" : "" }; },
    saveSettings: async () => {
      const patch = { ...msg.settings };
      for (const k of ["discordToken", "githubToken"]) if (patch[k] === "••••••") delete patch[k];
      if (patch.discordToken !== undefined || patch.wishlistChannelId !== undefined) patch.botUserId = "";
      await saveSettings(patch);
      ensureAlarm();
      return "Saved";
    },
    testConnection,
    createGist,
    createPageLink,
    // Diagnostic: what the normal check decides, plus what each path (fetch / tab) sees on its own.
    testLink: async () => {
      const url = String(msg.url || "");
      const viaFetch = async () => {
        const res = await fetch(url, { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(20000) });
        return { httpStatus: res.status, ...(await parseHtml(await res.text(), url)) };
      };
      try {
        const result = await checkUrl(url, { fetchFn: fetch, parseHtml, loadInTab });
        const fetchOnly = await viaFetch().catch((e) => ({ error: e.message }));
        const tabOnly = await loadInTab(url).then((html) => parseHtml(html, url)).catch((e) => ({ error: e.message }));
        const brief = (r) => (r.error ? r : { httpStatus: r.httpStatus, price: r.price, available: r.available, stock: r.stock, blocked: r.blocked });
        return { result, fetchOnly: brief(fetchOnly), tabOnly: brief(tabOnly) };
      } finally {
        await closeCheckWindow();
      }
    },
    runPoll: () => runTick({ skipCheck: true }),
    runCheck: () => runTick({ forceCheck: true }),
  };
  const h = handlers[msg.type];
  if (!h) return false;
  Promise.resolve()
    .then(h)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((e) => sendResponse({ ok: false, error: e && e.message ? e.message : String(e) }));
  return true;
});
