// Wishlist page: reads the shared Gist, posts Add/Remove requests to the Discord webhook.
// All Gist-sourced text goes through textContent / DOM APIs; never innerHTML.
import {
  parseConfig,
  isDiscordWebhook,
  extractHttpsUrl,
  urlKey,
  safeUrl,
  discountBadge,
  sortItems,
  isLowestYet,
  itemStates,
  formatPrice,
  relativeTime,
  sparklinePath,
  storeCounts,
  prunePending,
  pruneRemoving,
  idsMatchingKey,
  findTracked,
  buildAddBody,
  buildRemoveBody,
  normaliseState,
} from "./lib.js?v=__VERSION__";

const REFRESH_MS = 5 * 60 * 1000; // unauthenticated GitHub API: 60 requests/hour per IP
const STALE_ON_RETURN_MS = 60 * 1000;
const CHIPS_MIN_STORES = 2; // store filter appears once the list has items from 2+ stores

// ---------- storage (every access guarded) ----------
const store = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* private mode / storage full: the page still works for this visit */
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};

const K = {
  gist: "wl.g",
  webhook: "wl.w",
  prefs: "wl.prefs",
  cache: "wl.cache",
  pending: "wl.pending",
  removing: "wl.removing",
};

// ---------- config ----------
function loadConfig() {
  const fromHash = parseConfig(location.hash);
  if (fromHash.demo) return { demo: true, g: "demo", w: null };
  let g = fromHash.g;
  let w = fromHash.w;
  if (g) store.set(K.gist, g);
  else g = store.get(K.gist);
  if (w) store.set(K.webhook, w);
  else w = store.get(K.webhook);
  return { demo: false, g: typeof g === "string" ? g : null, w: typeof w === "string" ? w : null };
}

let config = loadConfig();

// ---------- state ----------
const prefs = Object.assign({ sort: "discount", store: "all" }, store.get(K.prefs, {}) || {});
let data = null; // normalised wishlist state
let lastFetchAt = 0;
let fetching = false;
let pending = []; // [{url, key, at, seenIds}]
let removing = {}; // {itemId: requestedAt}
const confirming = new Set(); // item ids showing the inline confirm

// Pending/removing are scoped to the Gist id; demo mode keeps them in memory only.
function loadScoped(key, fallback) {
  if (config.demo) return fallback;
  const v = store.get(key);
  return v && v.g === config.g ? v.value : fallback;
}
function saveScoped(key, value) {
  if (config.demo) return;
  store.set(key, { g: config.g, value });
}

// ---------- DOM helpers ----------
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

const SVG_NS = "http://www.w3.org/2000/svg";

// Small outline trash-bin icon, coloured by the button's text colour.
function trashIcon() {
  return icon(["M4 7h16", "M10 11v6", "M14 11v6", "M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12", "M9 7V4h6v3"]);
}
function sparkline(history) {
  const d = sparklinePath(history, { width: 100, height: 24 });
  if (!d) return null;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 100 24");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "spark");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", d);
  path.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(path);
  return svg;
}

// Generic outline icon from path data, coloured by the surrounding text colour.
function icon(paths) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}
const MOON = ["M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"];
const SUN = ["M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z", "M12 2v2", "M12 20v2", "M4.9 4.9l1.4 1.4", "M17.7 17.7l1.4 1.4", "M2 12h2", "M20 12h2", "M4.9 19.1l1.4-1.4", "M17.7 6.3l1.4-1.4"];

// ---------- light / dark toggle ----------
// Follows the phone's setting until she taps the toggle; then her choice is remembered.
const THEME_KEY = "wl:theme";
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
const currentTheme = () => document.documentElement.dataset.theme || (darkQuery.matches ? "dark" : "light");

function renderThemeButton() {
  const btn = document.getElementById("theme-btn");
  if (!btn) return;
  const dark = currentTheme() === "dark";
  btn.replaceChildren(icon(dark ? SUN : MOON), el("span", { text: dark ? "Light" : "Dark" }));
  btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.setAttribute("content", bg);
}

function setupThemeToggle() {
  const btn = document.getElementById("theme-btn");
  if (!btn) return;
  btn.addEventListener("click", () => {
    const next = currentTheme() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch { /* private mode */ }
    renderThemeButton();
  });
  darkQuery.addEventListener("change", renderThemeButton);
  renderThemeButton();
}
setupThemeToggle();

const $ = (id) => document.getElementById(id);
const ui = {
  app: $("app"),
  noConfig: $("no-config"),
  meta: $("meta"),
  banner: $("banner"),
  form: $("add-form"),
  input: $("add-input"),
  addBtn: $("add-btn"),
  addStatus: $("add-status"),
  controls: $("controls"),
  chips: $("chips"),
  grid: $("grid"),
  empty: $("empty"),
};

// ---------- banner / feedback ----------
function showBanner(text) {
  ui.banner.textContent = text;
  ui.banner.hidden = !text;
}

let statusTimer = 0;
function showAddStatus(text, kind = "info") {
  clearTimeout(statusTimer);
  ui.addStatus.textContent = text;
  ui.addStatus.dataset.kind = kind;
  if (text) statusTimer = setTimeout(() => (ui.addStatus.textContent = ""), 6000);
}

// ---------- loading ----------
async function fetchState() {
  if (config.demo) {
    const res = await fetch("./sample-wishlist.json");
    if (!res.ok) throw new Error(`Demo data HTTP ${res.status}`);
    return res.json();
  }
  let res;
  try {
    res = await fetch(`https://api.github.com/gists/${encodeURIComponent(config.g)}`);
  } catch {
    throw Object.assign(new Error("offline"), { kind: "network" });
  }
  if (res.status === 403 || res.status === 429) {
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const remaining = res.headers.get("x-ratelimit-remaining");
    throw Object.assign(new Error("rate limited"), {
      kind: remaining === "0" || res.status === 429 ? "rate" : "forbidden",
      reset: Number.isFinite(reset) && reset > 0 ? reset * 1000 : null,
    });
  }
  if (res.status === 404) throw Object.assign(new Error("not found"), { kind: "notfound" });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { kind: "http" });
  const gist = await res.json();
  const file = gist && gist.files && gist.files["wishlist.json"];
  if (!file) throw Object.assign(new Error("no wishlist.json"), { kind: "nofile" });
  let text = file.content;
  if (file.truncated || typeof text !== "string") {
    const rawUrl = safeUrl(file.raw_url);
    if (!rawUrl) throw Object.assign(new Error("bad raw_url"), { kind: "http" });
    let raw;
    try {
      raw = await fetch(rawUrl);
    } catch {
      throw Object.assign(new Error("offline"), { kind: "network" });
    }
    if (!raw.ok) throw Object.assign(new Error(`raw HTTP ${raw.status}`), { kind: "http" });
    text = await raw.text();
  }
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("bad JSON"), { kind: "json" });
  }
}

function errorMessage(err) {
  const saved = data ? " Showing the last saved list." : "";
  switch (err && err.kind) {
    case "network":
      return `You seem to be offline.${saved}`;
    case "rate": {
      const mins = err.reset ? Math.max(1, Math.ceil((err.reset - Date.now()) / 60000)) : null;
      return `GitHub is busy right now${mins ? ` (try again in ~${mins} min)` : ""}.${saved}`;
    }
    case "notfound":
    case "nofile":
      return "Couldn't find your list. Check that you opened your personal link.";
    default:
      return `Couldn't refresh the list.${saved}`;
  }
}

async function refresh() {
  if (fetching) return;
  fetching = true;
  lastFetchAt = Date.now();
  if (!data) render(); // show "Loading your list…" on a cold open
  try {
    const state = normaliseState(await fetchState());
    data = state;
    if (!config.demo) store.set(K.cache, { g: config.g, state });
    showBanner("");
    reconcile();
  } catch (err) {
    console.warn("Wishlist refresh failed:", err);
    showBanner(errorMessage(err));
  } finally {
    fetching = false;
    render();
  }
}

/** Clear placeholders/removals that the Gist now reflects. */
function reconcile() {
  if (!data || config.demo) return;
  const now = Date.now();
  pending = prunePending(pending, data.items, now);
  removing = pruneRemoving(removing, data.items, now);
  saveScoped(K.pending, pending);
  saveScoped(K.removing, removing);
}

// ---------- webhook ----------
async function postWebhook(body) {
  if (config.demo) {
    console.log("[demo] would POST to webhook:", JSON.stringify(body));
    return;
  }
  if (!config.w || !isDiscordWebhook(config.w)) throw Object.assign(new Error("no webhook"), { kind: "nowebhook" });
  let res;
  try {
    res = await fetch(config.w, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new Error("offline"), { kind: "network" });
  }
  // Discord answers 204 No Content on success; don't try to read a body.
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { kind: res.status === 429 ? "rate" : "http" });
}

function webhookError(err) {
  switch (err && err.kind) {
    case "network":
      return "Couldn't send. Check your connection and try again.";
    case "rate":
      return "Too many requests. Wait a moment and try again.";
    case "nowebhook":
      return "This link can't add or remove items. Open your personal link again.";
    default:
      return "Couldn't send. Try again in a minute.";
  }
}

async function onAdd(event) {
  event.preventDefault();
  const url = extractHttpsUrl(ui.input.value);
  if (!url) {
    showAddStatus("Paste a product link that starts with https://", "error");
    return;
  }
  const items = data ? data.items : [];
  const tracked = findTracked(items, url);
  if (tracked) {
    showAddStatus(`Already on your list: ${tracked.name || tracked.store || "this item"}`, "info");
    return;
  }
  const key = urlKey(url);
  if (pending.some((p) => p.key === key && p.url === url)) {
    showAddStatus("Already adding that one.", "info");
    return;
  }
  ui.addBtn.disabled = true;
  try {
    await postWebhook(buildAddBody(url));
    pending = [{ url, key, at: Date.now(), seenIds: idsMatchingKey(items, key) }, ...pending];
    saveScoped(K.pending, pending);
    ui.input.value = "";
    showAddStatus("Sent! It'll appear within ~15 min.", "ok");
    render();
  } catch (err) {
    console.warn("Add failed:", err);
    showAddStatus(webhookError(err), "error");
  } finally {
    ui.addBtn.disabled = false;
  }
}

async function onConfirmRemove(item, button) {
  button.disabled = true;
  try {
    await postWebhook(buildRemoveBody(item));
    removing = { ...removing, [item.id]: Date.now() };
    saveScoped(K.removing, removing);
    confirming.delete(item.id);
  } catch (err) {
    console.warn("Remove failed:", err);
    showAddStatus(webhookError(err), "error");
    button.disabled = false;
    return;
  }
  render();
}

// ---------- rendering ----------
function imageBlock(item) {
  const wrap = el("div", { class: "card-media" });
  const fallback = () => {
    wrap.textContent = "";
    wrap.classList.add("no-image");
    wrap.append(el("span", { class: "no-image-label", text: (item.store || "?").slice(0, 1).toUpperCase() }));
  };
  const src = safeUrl(item.image, { allowDataImage: true });
  if (!src) {
    fallback();
  } else {
    const img = el("img", {
      src,
      alt: "",
      loading: "lazy",
      decoding: "async",
      referrerpolicy: "no-referrer",
    });
    img.addEventListener("error", fallback, { once: true });
    wrap.append(img);
  }
  const badge = discountBadge(item);
  if (badge) wrap.append(el("span", { class: "badge", text: badge }));
  return wrap;
}

function itemCard(item) {
  const isRemoving = Boolean(removing[item.id]);
  const card = el("article", { class: "card" + (isRemoving ? " is-removing" : ""), "data-id": item.id });
  if (item.available === false) card.classList.add("is-unavailable");
  card.append(imageBlock(item));

  const body = el("div", { class: "card-body" });
  body.append(el("p", { class: "store", text: item.store || "" }));
  body.append(el("h2", { class: "name", text: item.name || "Untitled item" }));

  const priceRow = el("p", { class: "prices" });
  if (typeof item.price === "number") {
    const onSale = Boolean(discountBadge(item));
    priceRow.append(el("span", { class: "price" + (onSale ? " sale" : ""), text: formatPrice(item.price, item.currency) }));
    if (onSale) {
      const was = el("s", { class: "was", text: formatPrice(item.originalPrice, item.currency) });
      was.setAttribute("aria-label", `was ${formatPrice(item.originalPrice, item.currency)}`);
      priceRow.append(was);
    }
  }
  if (priceRow.childNodes.length) body.append(priceRow);

  const tags = el("div", { class: "tags" });
  if (isLowestYet(item)) tags.append(el("span", { class: "tag tag-low", text: "Lowest yet" }));
  for (const s of itemStates(item)) tags.append(el("span", { class: "tag tag-state", text: s }));
  if (tags.childNodes.length) body.append(tags);

  const spark = sparkline(item.history);
  if (spark) body.append(spark);

  const actions = el("div", { class: "actions" });
  if (isRemoving) {
    actions.append(el("p", { class: "removing-note", text: "Removing…" }));
  } else if (confirming.has(item.id)) {
    actions.classList.add("confirm");
    actions.append(el("p", { class: "confirm-label", text: "Remove?" }));
    const yes = el("button", { type: "button", class: "btn btn-danger", text: "Yes" });
    yes.addEventListener("click", () => onConfirmRemove(item, yes));
    const cancel = el("button", {
      type: "button",
      class: "btn",
      text: "Cancel",
      onclick: () => {
        confirming.delete(item.id);
        render();
      },
    });
    actions.append(el("div", { class: "btn-row" }, yes, cancel));
  } else {
    const href = safeUrl(item.url);
    if (href) {
      actions.append(
        el("a", { class: "btn btn-primary", href, target: "_blank", rel: "noopener noreferrer", text: "Buy" })
      );
    }
    actions.append(
      el(
        "button",
        {
          type: "button",
          class: "btn btn-remove",
          "aria-label": `Remove ${item.name || "item"}`,
          onclick: () => {
            confirming.add(item.id);
            render();
          },
        },
        trashIcon(),
        el("span", { text: "Remove" })
      )
    );
  }
  body.append(actions);
  card.append(body);
  return card;
}

function pendingCard(p) {
  let host = "";
  try {
    host = new URL(p.url).hostname.replace(/^www\./, "");
  } catch {
    /* ignore */
  }
  const card = el("article", { class: "card is-pending" });
  card.append(el("div", { class: "card-media pending-media" }, el("span", { class: "spinner", "aria-hidden": "true" })));
  const body = el("div", { class: "card-body" });
  body.append(el("p", { class: "store", text: host }));
  body.append(el("h2", { class: "name", text: "Adding… (appears within ~15 min)" }));
  card.append(body);
  return card;
}

function renderMeta() {
  const count = data ? data.items.length : 0;
  const parts = [];
  if (data) parts.push(`${count} ${count === 1 ? "item" : "items"}`);
  parts.push(`Last checked ${data ? relativeTime(data.lastPriceCheckAt) : "…"}`);
  if (config.demo) parts.push("Demo");
  ui.meta.textContent = parts.join(" · ");
}

function renderControls(items) {
  for (const btn of ui.controls.querySelectorAll("[data-sort]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.sort === prefs.sort));
  }
  ui.chips.textContent = "";
  const stores = storeCounts(items);
  const showChips = stores.length >= CHIPS_MIN_STORES;
  ui.chips.hidden = !showChips;
  if (!showChips) return;
  if (prefs.store !== "all" && !stores.some((s) => s.store === prefs.store)) prefs.store = "all";
  const chip = (value, label) =>
    el("button", {
      type: "button",
      class: "chip",
      "aria-pressed": String(prefs.store === value),
      text: label,
      onclick: () => {
        prefs.store = value;
        store.set(K.prefs, prefs);
        render();
      },
    });
  ui.chips.append(chip("all", `All ${items.length}`));
  for (const s of stores) ui.chips.append(chip(s.store, `${s.store} ${s.count}`));
}

function render() {
  renderMeta();
  if (!data) {
    ui.grid.textContent = "";
    ui.controls.hidden = true;
    ui.empty.hidden = false;
    ui.empty.textContent = fetching ? "Loading your list…" : "";
    for (const p of pending) ui.grid.append(pendingCard(p));
    return;
  }
  const items = data.items;
  ui.controls.hidden = items.length === 0;
  renderControls(items);

  const filtered =
    storeCounts(items).length >= CHIPS_MIN_STORES && prefs.store !== "all" ? items.filter((it) => (it.store || "Other") === prefs.store) : items;
  const sorted = sortItems(filtered, prefs.sort);

  ui.grid.textContent = "";
  for (const p of pending) ui.grid.append(pendingCard(p));
  for (const it of sorted) ui.grid.append(itemCard(it));

  const nothing = items.length === 0 && pending.length === 0;
  ui.empty.hidden = !nothing;
  ui.empty.textContent = nothing ? "Nothing here yet. Paste a product link above to start tracking it." : "";
}

// ---------- boot ----------
function boot() {
  if (!config.demo && !config.g) {
    ui.app.hidden = true;
    ui.noConfig.hidden = false;
    return;
  }
  ui.noConfig.hidden = true;
  ui.app.hidden = false;

  if (!config.demo && !(config.w && isDiscordWebhook(config.w))) {
    ui.input.disabled = true;
    ui.addBtn.disabled = true;
    ui.input.placeholder = "Adding needs your personal link";
  }

  pending = loadScoped(K.pending, []) || [];
  removing = loadScoped(K.removing, {}) || {};
  if (!config.demo) {
    const cached = store.get(K.cache);
    if (cached && cached.g === config.g && cached.state) {
      data = normaliseState(cached.state);
      reconcile();
    }
  }

  ui.form.addEventListener("submit", onAdd);
  for (const btn of ui.controls.querySelectorAll("[data-sort]")) {
    btn.addEventListener("click", () => {
      prefs.sort = btn.dataset.sort === "newest" ? "newest" : "discount";
      store.set(K.prefs, prefs);
      render();
    });
  }

  render();
  refresh();

  if (!config.demo) {
    // Every 5 min while visible (checked every 30 s so a timer throttled in the background
    // doesn't double up with the visibilitychange refresh).
    setInterval(() => {
      if (document.visibilityState === "visible" && Date.now() - lastFetchAt >= REFRESH_MS) refresh();
    }, 30 * 1000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && Date.now() - lastFetchAt > STALE_ON_RETURN_MS) refresh();
    });
  }
  // Keep "Last checked … ago" current without hitting the network.
  setInterval(renderMeta, 60 * 1000);
}

window.addEventListener("hashchange", () => location.reload());

boot();
