// Pure helpers for the wishlist page. No DOM, window or storage access here, so
// these can be imported and tested directly with `node --test`.

export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
export const WEBHOOK_USERNAME = "Wishlist page";

const TRACKING_PARAMS = new Set(["fbclid", "gclid", "srsltid", "_ga", "ref", "igshid"]);
const TRACKING_PREFIXES = ["utm_", "mc_"];

/**
 * Parse the page configuration from a location.hash string.
 * `#g=<gistId>&w=<webhookUrl>` (w may be URL-encoded or not) or `#demo`.
 */
export function parseConfig(hash) {
  const raw = String(hash || "").replace(/^#/, "");
  if (raw === "demo" || raw.split("&").includes("demo")) return { demo: true, g: null, w: null };
  if (!raw) return { demo: false, g: null, w: null };
  let g = null;
  let w = null;
  const params = new URLSearchParams(raw);
  g = params.get("g");
  // An unencoded webhook URL has no "&" in it, so URLSearchParams returns it intact.
  w = params.get("w");
  g = g && /^[A-Za-z0-9]+$/.test(g.trim()) ? g.trim() : null;
  w = w ? w.trim() : null;
  return { demo: false, g, w };
}

/** True when the URL looks like a Discord webhook (the only place the page may post). */
export function isDiscordWebhook(url) {
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" &&
      /^(?:(?:ptb|canary)\.)?discord(?:app)?\.com$/.test(u.hostname) &&
      /^\/api\/(?:v\d+\/)?webhooks\/\d+\/[^/]+/.test(u.pathname)
    );
  } catch {
    return false;
  }
}

/**
 * Find the first https:// URL in pasted text (share sheets often prepend a product title).
 * Returns the URL string or null.
 */
export function extractHttpsUrl(text) {
  const match = String(text || "").match(/https:\/\/[^\s<>"'`]+/i);
  if (!match) return null;
  let candidate = match[0].replace(/[),.;:!?\]}>]+$/, "");
  try {
    const u = new URL(candidate);
    if (u.protocol !== "https:" || !u.hostname.includes(".")) return null;
    return u.href;
  } catch {
    return null;
  }
}

/** Lowercased hostname + path (no trailing slash): the key used to match a pending add. */
export function urlKey(url) {
  try {
    const u = new URL(url);
    return u.hostname.toLowerCase() + u.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** Same canonical form the extension uses for item identity (host, path, non-tracking params). */
export function canonicalUrl(url) {
  try {
    const u = new URL(url);
    u.hash = "";
    u.hostname = u.hostname.toLowerCase();
    const kept = [...u.searchParams.entries()].filter(([k]) => {
      const key = k.toLowerCase();
      return !TRACKING_PARAMS.has(key) && !TRACKING_PREFIXES.some((p) => key.startsWith(p));
    });
    kept.sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
    u.search = "";
    for (const [k, v] of kept) u.searchParams.append(k, v);
    return u.href;
  } catch {
    return null;
  }
}

/** URL safe to use in href/src: https only (and optionally data:image/). */
export function safeUrl(url, { allowDataImage = false } = {}) {
  if (typeof url !== "string" || !url) return null;
  if (allowDataImage && /^data:image\/(?:png|jpeg|gif|webp|svg\+xml)[;,]/i.test(url)) return url;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/** Discount as a fraction (0.4 = 40% off), or 0 when there is none. */
export function discountOf(item) {
  if (!item || !isNum(item.price) || !isNum(item.originalPrice)) return 0;
  if (item.originalPrice <= 0 || item.originalPrice <= item.price) return 0;
  return (item.originalPrice - item.price) / item.originalPrice;
}

/** "-40%" style badge text, or null. Never shows "-0%". */
export function discountBadge(item) {
  const d = discountOf(item);
  if (d <= 0) return null;
  return `-${Math.max(1, Math.round(d * 100))}%`;
}

function addedTime(item) {
  const t = Date.parse(item && item.addedAt);
  return Number.isNaN(t) ? 0 : t;
}

/** Sort items: "discount" (biggest first, then the rest newest first) or "newest". */
export function sortItems(items, mode) {
  const list = [...(items || [])];
  const byNewest = (a, b) => addedTime(b) - addedTime(a);
  if (mode === "newest") return list.sort(byNewest);
  return list.sort((a, b) => {
    const da = discountOf(a);
    const db = discountOf(b);
    if (da > 0 || db > 0) {
      if (da !== db) return db - da;
    }
    return byNewest(a, b);
  });
}

/** "Lowest yet": at/below the lowest price, with real history, and below the historical max. */
export function isLowestYet(item) {
  if (!item || !isNum(item.price) || !isNum(item.lowestPrice)) return false;
  const history = Array.isArray(item.history) ? item.history.filter((h) => h && isNum(h.p)) : [];
  if (history.length <= 1) return false;
  const max = Math.max(...history.map((h) => h.p));
  return item.price <= item.lowestPrice && item.price < max;
}

/** Status labels for a card, in display order. */
export function itemStates(item) {
  const states = [];
  if (!item) return states;
  if (item.price === null || item.price === undefined) states.push("Checking price…");
  if (item.available === false) states.push("Unavailable");
  if (isNum(item.failCount) && item.failCount >= 3) states.push("Couldn't check recently");
  return states;
}

const priceFormatters = new Map();
/** Format a price with Intl.NumberFormat("en-CA"), falling back to CAD for odd currencies. */
export function formatPrice(value, currency) {
  if (!isNum(value)) return "";
  const code = typeof currency === "string" && /^[A-Za-z]{3}$/.test(currency) ? currency.toUpperCase() : "CAD";
  let fmt = priceFormatters.get(code);
  if (!fmt) {
    try {
      fmt = new Intl.NumberFormat("en-CA", { style: "currency", currency: code });
    } catch {
      fmt = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" });
    }
    priceFormatters.set(code, fmt);
  }
  return fmt.format(value);
}

/** "just now", "5 min ago", "2h ago", "3 days ago", or "never" for null/invalid. */
export function relativeTime(iso, now = Date.now()) {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "never";
  const diff = Math.max(0, now - t);
  const min = Math.floor(diff / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return d === 1 ? "1 day ago" : `${d} days ago`;
  const mo = Math.floor(d / 30);
  return mo === 1 ? "1 month ago" : `${mo} months ago`;
}

/**
 * SVG path data for a step sparkline of `history` ([{t, p}]) in a w×h box, extended to `now`.
 * Returns null when there are fewer than 2 valid points.
 */
export function sparklinePath(history, { width = 100, height = 24, pad = 2, now = Date.now() } = {}) {
  const pts = (Array.isArray(history) ? history : [])
    .map((h) => ({ t: Date.parse(h && h.t), p: h && h.p }))
    .filter((h) => !Number.isNaN(h.t) && isNum(h.p))
    .sort((a, b) => a.t - b.t);
  if (pts.length < 2) return null;
  const t0 = pts[0].t;
  const t1 = Math.max(now, pts[pts.length - 1].t);
  const span = t1 - t0 || 1;
  const ps = pts.map((x) => x.p);
  const lo = Math.min(...ps);
  const hi = Math.max(...ps);
  const range = hi - lo || 1;
  const x = (t) => pad + ((t - t0) / span) * (width - 2 * pad);
  const y = (p) => (hi === lo ? height / 2 : pad + (1 - (p - lo) / range) * (height - 2 * pad));
  const r = (n) => Math.round(n * 100) / 100;
  let d = `M${r(x(pts[0].t))} ${r(y(pts[0].p))}`;
  for (let i = 1; i < pts.length; i++) {
    d += ` H${r(x(pts[i].t))} V${r(y(pts[i].p))}`;
  }
  d += ` H${r(x(t1))}`;
  return d;
}

/** Distinct store names, sorted, with counts. */
export function storeCounts(items) {
  const counts = new Map();
  for (const it of items || []) {
    const s = (it && it.store) || "Other";
    counts.set(s, (counts.get(s) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([store, count]) => ({ store, count }));
}

/**
 * Drop pending adds that have shown up in the Gist or are older than 24 h.
 * A pending add is { url, key, at, seenIds }: it resolves when an item with the same
 * hostname+path appears whose id was not already present when the add was sent
 * (so adding a second colour of an already-tracked product still waits for its own item).
 */
export function prunePending(pending, items, now = Date.now()) {
  return (pending || []).filter((p) => {
    if (!p || !p.key || !(now - p.at < PENDING_TTL_MS)) return false;
    const seen = new Set(p.seenIds || []);
    return !(items || []).some((it) => it && it.id && !seen.has(it.id) && urlKey(it.url) === p.key);
  });
}

/** Drop remove requests whose item is gone from the Gist or that are older than 24 h. */
export function pruneRemoving(removing, items, now = Date.now()) {
  const ids = new Set((items || []).map((it) => it && it.id));
  const out = {};
  for (const [id, at] of Object.entries(removing || {})) {
    if (ids.has(id) && now - at < PENDING_TTL_MS) out[id] = at;
  }
  return out;
}

/** Ids of items that share the hostname+path of `url`. */
export function idsMatchingKey(items, key) {
  return (items || []).filter((it) => it && it.id && urlKey(it.url) === key).map((it) => it.id);
}

/** The item already tracking exactly this (canonical) URL, if any. */
export function findTracked(items, url) {
  const c = canonicalUrl(url);
  if (!c) return null;
  return (items || []).find((it) => it && canonicalUrl(it.url) === c) || null;
}

/** Webhook body for adding a link. */
export function buildAddBody(url) {
  return { content: url, username: WEBHOOK_USERNAME, allowed_mentions: { parse: [] } };
}

/** Webhook body for removing an item. The extension parses `(id:<itemId>)`. */
export function buildRemoveBody(item) {
  let name = String((item && (item.name || item.store)) || "item").replace(/\s+/g, " ").trim();
  if (name.length > 150) name = name.slice(0, 149) + "…";
  return {
    content: `🗑️ Remove: ${name} (id:${item.id})`,
    username: WEBHOOK_USERNAME,
    allowed_mentions: { parse: [] },
  };
}

/** Normalise a parsed wishlist.json into something safe to render. */
export function normaliseState(state) {
  const s = state && typeof state === "object" ? state : {};
  const items = Array.isArray(s.items) ? s.items.filter((it) => it && typeof it === "object" && it.id) : [];
  return {
    lastPriceCheckAt: typeof s.lastPriceCheckAt === "string" ? s.lastPriceCheckAt : null,
    updatedAt: typeof s.updatedAt === "string" ? s.updatedAt : null,
    items,
  };
}
