// Pure URL helpers: canonical form, item ids, store names, domain checks.

const TRACKING_PARAMS = [
  /^utm_/i, /^fbclid$/i, /^gclid$/i, /^gbraid$/i, /^wbraid$/i, /^msclkid$/i, /^srsltid$/i,
  /^mc_/i, /^_ga$/i, /^_gl$/i, /^ref$/i, /^igshid$/i, /^gad_source$/i, /^gad_campaignid$/i,
  /^epik$/i, /^pp$/i, /^cid_email$/i,
];

// Registrable domain → display name. Also the built-in list of stores the page may add from.
const STORES = {
  "hm.com": "H&M",
  "zara.com": "Zara",
  "aritzia.com": "Aritzia",
  "uniqlo.com": "Uniqlo",
  "gap.com": "Gap",
  "gapcanada.ca": "Gap",
  "oldnavy.ca": "Old Navy",
  "oldnavy.com": "Old Navy",
  "bananarepublic.ca": "Banana Republic",
  "bananarepublic.com": "Banana Republic",
  "mango.com": "Mango",
  "cos.com": "COS",
  "arket.com": "Arket",
  "stories.com": "& Other Stories",
  "massimodutti.com": "Massimo Dutti",
  "pullandbear.com": "Pull&Bear",
  "bershka.com": "Bershka",
  "stradivarius.com": "Stradivarius",
  "abercrombie.com": "Abercrombie & Fitch",
  "hollisterco.com": "Hollister",
  "ae.com": "American Eagle",
  "lululemon.com": "lululemon",
  "nordstrom.com": "Nordstrom",
  "nordstrom.ca": "Nordstrom",
  "simons.ca": "Simons",
  "thebay.com": "Hudson's Bay",
  "ssense.com": "SSENSE",
  "urbanoutfitters.com": "Urban Outfitters",
  "freepeople.com": "Free People",
  "anthropologie.com": "Anthropologie",
  "everlane.com": "Everlane",
  "thereformation.com": "Reformation",
  "garageclothing.com": "Garage",
  "dynamiteclothing.com": "Dynamite",
  "levi.com": "Levi's",
  "nike.com": "Nike",
  "adidas.ca": "adidas",
  "adidas.com": "adidas",
  "roots.com": "Roots",
  "frankandoak.com": "Frank And Oak",
  "madewell.com": "Madewell",
  "jcrew.com": "J.Crew",
  "skims.com": "SKIMS",
  "revolve.com": "Revolve",
  "asos.com": "ASOS",
  "sephora.com": "Sephora",
  "aloyoga.com": "Alo",
  "aritzia.ca": "Aritzia",
  "uniqlo.ca": "Uniqlo",
  "hm.ca": "H&M",
  "weekday.com": "Weekday",
  "monki.com": "Monki",
  "zara.ca": "Zara",
  "musinsa.com": "Musinsa",
  "princesspolly.com": "Princess Polly",
  "edikted.com": "Edikted",
  "brandymelville.com": "Brandy Melville",
  "oakandfort.com": "Oak + Fort",
  "kotn.com": "Kotn",
  "wilfred.com": "Aritzia",
  "amazon.ca": "Amazon",
  "amazon.com": "Amazon",
  "gymshark.com": "Gymshark",
};

const MULTI_PART_TLDS = new Set(["co.uk", "com.au", "co.nz", "co.jp", "com.mx", "com.br", "co.kr"]);

function parseHttpUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (!u.hostname.includes(".")) return null;
  return u;
}

/** Canonical form used for de-duplication; null when not an http(s) URL. */
export function canonicalUrl(raw) {
  const u = parseHttpUrl(raw);
  if (!u) return null;
  u.hash = "";
  u.hostname = u.hostname.toLowerCase();
  // Amazon links carry long tracking tails; the ASIN (10 chars after /dp/) identifies the product
  // and its variant, so reduce them to https://www.amazon.<tld>/dp/<ASIN>.
  const asin = /(^|\.)amazon\./.test(u.hostname) && /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:[/?]|$)/i.exec(u.pathname + "/");
  if (asin) return `https://${u.hostname}/dp/${asin[1].toUpperCase()}`;
  const kept = [...u.searchParams.entries()]
    .filter(([k]) => !TRACKING_PARAMS.some((re) => re.test(k)))
    .sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  u.search = "";
  for (const [k, v] of kept) u.searchParams.append(k, v);
  return u.toString();
}

/** Stable 8-hex id (FNV-1a 32-bit) of a canonical URL. */
export function itemId(canonical) {
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function registrableDomain(raw) {
  const u = parseHttpUrl(raw);
  if (!u) return null;
  const parts = u.hostname.toLowerCase().split(".");
  const lastTwo = parts.slice(-2).join(".");
  const n = MULTI_PART_TLDS.has(lastTwo) ? 3 : 2;
  return parts.slice(-n).join(".");
}

export function storeName(raw) {
  const domain = registrableDomain(raw);
  if (!domain) return "Store";
  if (STORES[domain]) return STORES[domain];
  const label = domain.split(".")[0];
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function isBuiltinStore(raw) {
  const domain = registrableDomain(raw);
  return Boolean(domain && STORES[domain]);
}

/** http(s) URLs found in a chat message (Discord may wrap them in <...>). */
export function extractUrls(text) {
  const found = String(text || "").match(/https?:\/\/[^\s<>"']+/gi) || [];
  return found
    .map((s) => s.replace(/[)\].,!?;:'"]+$/, ""))
    .filter((s) => parseHttpUrl(s));
}
