// Chrome-only helpers: settings, log, HTML parsing via the offscreen document, background tab loading.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- settings & per-laptop storage ----------

export const SETTING_KEYS = [
  "discordToken", "wishlistChannelId", "statusChannelId", "herUserId", "ownerUserId",
  "githubToken", "gistId", "deviceName", "pageBaseUrl", "webhookId", "botUserId",
];

export async function getSettings() {
  const { settings = {}, deviceId } = await chrome.storage.local.get(["settings", "deviceId"]);
  let id = deviceId;
  if (!id) {
    id = crypto.randomUUID().slice(0, 8);
    await chrome.storage.local.set({ deviceId: id });
  }
  return { ...settings, deviceId: id, deviceName: settings.deviceName || `Laptop ${id}` };
}

export async function saveSettings(patch) {
  const { settings = {} } = await chrome.storage.local.get("settings");
  const next = { ...settings };
  for (const k of SETTING_KEYS) if (k in patch) next[k] = typeof patch[k] === "string" ? patch[k].trim() : patch[k];
  await chrome.storage.local.set({ settings: next });
  return next;
}

export function isConfigured(s) {
  return Boolean(s.discordToken && s.wishlistChannelId && s.githubToken && s.gistId);
}

export const localStore = {
  async get(key) { const r = await chrome.storage.local.get(key); return r[key] ?? null; },
  async set(key, value) { await chrome.storage.local.set({ [key]: value }); },
};

export async function log(line) {
  const entry = `${new Date().toLocaleString("en-CA", { hour12: false })}  ${line}`;
  console.log(entry);
  const { log: lines = [] } = await chrome.storage.local.get("log");
  lines.push(entry);
  await chrome.storage.local.set({ log: lines.slice(-80) });
}

export async function setBadge(error) {
  await chrome.action.setBadgeText({ text: error ? "!" : "" });
  if (error) await chrome.action.setBadgeBackgroundColor({ color: "#b3261e" });
}

// ---------- HTML → product (offscreen DOMParser) ----------

let creatingOffscreen = null;
async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (existing.length) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({ url: "offscreen.html", reasons: ["DOM_PARSER"], justification: "Read product prices from store pages" })
      .finally(() => { creatingOffscreen = null; });
  }
  await creatingOffscreen;
}

export async function parseHtml(html, url) {
  await ensureOffscreen();
  const r = await chrome.runtime.sendMessage({ target: "offscreen", type: "extract", html, url });
  if (!r || r.error) throw new Error(r ? r.error : "offscreen parser did not answer");
  return r.result;
}

// ---------- background tab in a minimized window ----------

// The window id is kept in session storage so a window left behind by a killed service worker
// is still closed by the next tick.
async function getWindowId() {
  const { checkWindowId = null } = await chrome.storage.session.get("checkWindowId");
  return checkWindowId;
}

async function ensureWindow() {
  const existing = await getWindowId();
  if (existing !== null) {
    try { await chrome.windows.get(existing); return existing; } catch { /* closed by hand */ }
  }
  const w = await chrome.windows.create({ url: "about:blank", focused: false, state: "minimized" });
  await chrome.storage.session.set({ checkWindowId: w.id });
  return w.id;
}

export async function closeCheckWindow() {
  const id = await getWindowId();
  if (id === null) return;
  await chrome.storage.session.remove("checkWindowId");
  await chrome.windows.remove(id).catch(() => {});
}

function waitForComplete(tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { done(); reject(new Error("page load timed out")); }, timeoutMs);
    const onUpdated = (id, info) => { if (id === tabId && info.status === "complete") { done(); resolve(); } };
    const done = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(onUpdated); };
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then((t) => { if (t.status === "complete") { done(); resolve(); } }).catch(() => {});
  });
}

// Injected into the product page: is a price there yet, or still a bot check?
function probePage() {
  const t = (document.title || "").toLowerCase();
  const blocked = t === "access denied" || t.startsWith("just a moment") || location.href.includes("bm-verify");
  const hasPrice = [...document.querySelectorAll('script[type="application/ld+json"]')].some((s) => /"(price|lowPrice)"/.test(s.textContent));
  return { blocked, hasPrice };
}

export async function loadInTab(url) {
  const windowId = await ensureWindow();
  const tab = await chrome.tabs.create({ windowId, url, active: true });
  try {
    await waitForComplete(tab.id, 45000);
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      await sleep(2000);
      try {
        const [inj] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: probePage });
        if (inj && inj.result && inj.result.hasPrice && !inj.result.blocked) { await sleep(1500); break; }
      } catch { /* page navigating (bot check passed and reloading) */ }
    }
    const [inj] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.documentElement.outerHTML });
    return inj.result;
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}
