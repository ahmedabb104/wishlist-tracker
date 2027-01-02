// Pure: read product price info from a parsed HTML Document.
// Runs in the extension's offscreen document (real DOMParser) and in Node tests (linkedom).

/** All dollar amounts in a text, e.g. "Original price CA$108.00 Sale price CA$75.00" → [108, 75]. */
export function parseAmounts(text) {
  const out = [];
  const re = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g;
  let m;
  while ((m = re.exec(String(text || "")))) {
    out.push(Number(`${m[1].replace(/,/g, "")}.${m[2] || "0"}`));
  }
  return out;
}

function toNumber(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(String(v).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function hasType(node, type) {
  const t = node && node["@type"];
  return Array.isArray(t) ? t.includes(type) : t === type;
}

function jsonLdBlocks(doc) {
  const blocks = [];
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try { blocks.push(JSON.parse(s.textContent)); } catch { /* skip broken JSON-LD */ }
  }
  return blocks;
}

/**
 * Products (Product / ProductGroup) in document order, each with its offers flattened.
 * Each offer keeps the variant (Product node) it belongs to, for colour/size matching.
 */
function findProducts(blocks) {
  const products = [];
  const visit = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 8) return;
    if (Array.isArray(node)) { node.forEach((n) => visit(n, depth + 1)); return; }
    if (hasType(node, "Product") || hasType(node, "ProductGroup")) {
      const offers = [];
      const collect = (o, variant, d) => {
        if (!o || typeof o !== "object" || d > 6) return;
        if (Array.isArray(o)) { o.forEach((x) => collect(x, variant, d + 1)); return; }
        if (o.price !== undefined || o.lowPrice !== undefined) offers.push({ offer: o, variant });
        if (o.offers) collect(o.offers, variant, d + 1);
        if (o.priceSpecification) collect(o.priceSpecification, variant, d + 1);
      };
      collect(node.offers, node, 0);
      if (node.hasVariant) for (const v of [].concat(node.hasVariant)) if (v) collect(v.offers, v, 0);
      products.push({ node, offers });
      if (node.hasVariant) return; // variants already harvested
    }
    for (const v of Object.values(node)) if (v && typeof v === "object") visit(v, depth + 1);
  };
  blocks.forEach((b) => visit(b, 0));
  return products;
}

function offerPrice(o) {
  return toNumber(o.price !== undefined ? o.price : o.lowPrice);
}

function firstImage(img) {
  if (!img) return null;
  if (typeof img === "string") return img;
  if (Array.isArray(img)) return firstImage(img[0]);
  return img.url || img.contentUrl || null;
}

function meta(doc, key) {
  const el = doc.querySelector(`meta[property="${key}"], meta[name="${key}"], meta[itemprop="${key}"]`);
  const v = el && el.getAttribute("content");
  return v ? v.trim() : null;
}

/** Text of elements whose class / test id mentions "price" and that contain a $ amount. */
function priceElementTexts(doc) {
  const texts = [];
  for (const el of doc.querySelectorAll("[class], [data-testid], [data-qa]")) {
    const marker = `${el.getAttribute("class") || ""} ${el.getAttribute("data-testid") || ""} ${el.getAttribute("data-qa") || ""}`.toLowerCase();
    if (!marker.includes("pric")) continue; // price, pricing
    const t = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (t.length > 0 && t.length < 120 && t.includes("$")) texts.push(t);
  }
  return texts;
}

function isBlocked(doc) {
  const title = (doc.title || "").trim().toLowerCase();
  const html = doc.documentElement ? doc.documentElement.outerHTML : "";
  return (
    title === "access denied" ||
    title.startsWith("just a moment") ||
    title.startsWith("attention required") ||
    html.includes("bm-verify=") ||
    html.includes("_cf_chl_opt") ||
    html.includes("/interstitial/ic.html")
  );
}

const OUT_OF_STOCK = /outofstock|discontinued|soldout/i;

/** A plausible "was" price for current price p: higher, at most 5x; also accepts cents (4590 → 45.90). */
function asOriginal(v, p) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n > p && n <= p * 5) return Math.round(n * 100) / 100;
  if (Number.isInteger(n) && n / 100 > p && n / 100 <= p * 5) return n / 100;
  return null;
}

/** Original price from schema.org priceSpecification (StrikethroughPrice / ListPrice). */
function jsonLdOriginal(offer, p) {
  for (const spec of [].concat((offer && offer.priceSpecification) || [])) {
    if (spec && /strikethrough|listprice|msrp/i.test(String(spec.priceType || ""))) {
      const v = asOriginal(spec.price, p);
      if (v) return v;
    }
  }
  return null;
}

// Keys stores use in their page data for the pre-sale price (Shopify compare_at_price, Zara oldPrice, …).
const ORIGINAL_KEYS = "listPrice|regularPrice|originalPrice|wasPrice|compareAtPrice|compare_at_price|oldPrice|strikethroughPrice|strikeThroughPrice|fullPrice|msrp|previousPrice";

/**
 * Original price from inline page data, only when it sits close to the current price (so a
 * recommended product's data isn't picked up). Covers raw HTML where the struck-through price is
 * only drawn later by JavaScript.
 */
function inlineDataOriginal(doc, p) {
  const cents = String(Math.round(p * 100));
  const dec = p.toFixed(2).replace(/0$/, "").replace(/\.$/, "");
  const current = new RegExp(`"[A-Za-z_]*[Pp]rice"\\s*:\\s*"?(?:${dec.replace(".", "\\.")}0?|${cents})(?![\\d.])`, "g");
  const keyed = new RegExp(`"(?:${ORIGINAL_KEYS})"\\s*:\\s*"?([\\d.]+)`, "g");
  // Salesforce Commerce stores (e.g. Aritzia): {"price":158,"pricebook":"cad-list-prices"}
  const listBook = /"price"\s*:\s*([\d.]+)\s*,\s*"pricebook"\s*:\s*"[^"]*list-prices?"/g;
  const WINDOW = 1500;
  for (const s of doc.querySelectorAll("script:not([src])")) {
    const text = s.textContent || "";
    if (text.length < 20) continue;
    current.lastIndex = 0;
    let m;
    while ((m = current.exec(text))) {
      const slice = text.slice(Math.max(0, m.index - WINDOW), m.index + WINDOW);
      for (const re of [keyed, listBook]) {
        re.lastIndex = 0;
        let k;
        while ((k = re.exec(slice))) {
          const v = asOriginal(k[1], p);
          if (v) return v;
        }
      }
    }
  }
  return null;
}

/** Alphanumeric pieces of the link (product / colour / size codes), e.g. "1260555031", "08". */
function linkTokens(pageUrl) {
  let u;
  try { u = new URL(pageUrl); } catch { return []; }
  const text = `${decodeURIComponent(u.pathname)} ${[...u.searchParams.values()].join(" ")}`.toLowerCase();
  return [...new Set(text.split(/[^a-z0-9]+/).filter((t) => t.length >= 2))];
}

/** How many link tokens appear in a variant's identifiers. */
function matchScore(c, tokens) {
  const v = c.variant || {};
  const hay = [v.sku, v.productID, v.mpn, v.gtin, v.gtin13, v.url, c.offer.url, c.offer.sku, v.color]
    .filter((x) => typeof x === "string").join(" ").toLowerCase();
  return tokens.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
}

// ---------- store-specific fallbacks (only for big stores without schema.org product data) ----------

const isAmazon = (pageUrl) => {
  try { return /(^|\.)amazon\.(com|ca|co\.uk|com\.au|de|fr|it|es|co\.jp|com\.mx)$/.test(new URL(pageUrl).hostname); } catch { return false; }
};

/** Amazon product pages: hidden price fields + the "List Price" strike-through. */
function amazonProduct(doc) {
  const val = (sel) => { const el = doc.querySelector(sel); return el ? (el.getAttribute("value") ?? el.textContent ?? "").trim() : ""; };
  const amount = (sel) => { const a = parseAmounts(val(sel)); return a.length ? a[0] : null; };
  const price =
    toNumber(val('input[name*="customerVisiblePrice"][name*="amount"]')) ??
    toNumber(val("#twister-plus-price-data-price")) ??
    amount("#corePrice_feature_div .a-offscreen") ??
    amount("#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen");
  if (price === null) return null;
  const listPrice =
    amount("#corePriceDisplay_desktop_feature_div .basisPrice .a-offscreen") ??
    amount('#corePriceDisplay_desktop_feature_div .a-price[data-a-strike="true"] .a-offscreen') ??
    amount("#corePrice_feature_div .basisPrice .a-offscreen") ??
    amount('#apex_desktop .a-price[data-a-strike="true"] .a-offscreen');
  const title = doc.querySelector("#productTitle");
  const img = doc.querySelector("#landingImage, #imgBlkFront");
  const availability = val("#availability").toLowerCase();
  return {
    price,
    currency: val('input[name*="customerVisiblePrice"][name*="currencyCode"]') || val("#attach-currency-of-preference") || null,
    originalPrice: listPrice && listPrice > price && listPrice <= price * 5 ? listPrice : null,
    name: title ? title.textContent.replace(/\s+/g, " ").trim() || null : null,
    image: img ? img.getAttribute("data-old-hires") || img.getAttribute("src") || null : null,
    available: !/currently unavailable|out of stock/.test(availability),
  };
}

/**
 * @param doc     parsed HTML document
 * @param pageUrl the product link; used to pick the variant (colour) the link points at
 * @returns {{price:number|null, currency:string|null, originalPrice:number|null, name:string|null,
 *            image:string|null, available:boolean, blocked:boolean, stock:{inStock:number,total:number}}}
 */
export function extractProduct(doc, pageUrl) {
  const blocked = isBlocked(doc);
  if (!blocked && isAmazon(pageUrl) && !doc.querySelector('script[type="application/ld+json"]')) {
    const a = amazonProduct(doc);
    if (a) return { ...a, currency: a.currency ? a.currency.toUpperCase() : null, blocked: false, stock: { inStock: a.available ? 1 : 0, total: 1, trusted: true, labels: [] } };
  }
  const products = findProducts(jsonLdBlocks(doc));
  const priceTexts = priceElementTexts(doc);
  const visibleAmounts = new Set(priceTexts.flatMap(parseAmounts));

  // Candidate offers in document order, scored by how well they match the link.
  const tokens = linkTokens(pageUrl);
  const candidates = [];
  for (const p of products) for (const { offer, variant } of p.offers) {
    const price = offerPrice(offer);
    if (price !== null) candidates.push({ product: p.node, offer, variant, price });
  }
  for (const c of candidates) c.score = matchScore(c, tokens);
  const maxScore = Math.max(0, ...candidates.map((c) => c.score));
  const minScore = Math.min(maxScore, ...candidates.map((c) => c.score));
  const linked = maxScore > minScore ? candidates.find((c) => c.score === maxScore) : null;

  // The variant the link points at; otherwise the offer whose price is on screen; otherwise the first.
  const chosen = linked || candidates.find((c) => visibleAmounts.has(c.price)) || candidates[0] || null;

  let price = chosen ? chosen.price : null;

  // Some stores (Gymshark) round the structured-data price to whole dollars ($41 for $41.60).
  // If the page shows the same price with cents, and never the whole-dollar price itself, use that.
  if (price !== null && Number.isInteger(price) && !visibleAmounts.has(price)) {
    const counts = new Map();
    for (const v of priceTexts.flatMap(parseAmounts)) {
      if (!Number.isInteger(v) && Math.abs(v - price) < 1) counts.set(v, (counts.get(v) || 0) + 1);
    }
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) price = best[0];
  }
  let currency = chosen ? chosen.offer.priceCurrency || null : null;
  const productNode = chosen ? chosen.product : products[0] ? products[0].node : null;

  if (price === null) {
    price = toNumber(meta(doc, "product:price:amount") || meta(doc, "og:price:amount") || meta(doc, "price"));
    currency = meta(doc, "product:price:currency") || meta(doc, "og:price:currency") || currency;
  }

  // Original price: highest amount in a price element that also shows the current price.
  let originalPrice = null;
  if (price !== null) {
    for (const t of priceTexts) {
      const amounts = parseAmounts(t);
      if (!amounts.includes(price)) continue;
      const max = Math.max(...amounts);
      if (max > price && max <= price * 5) { originalPrice = max; break; }
    }
    if (originalPrice === null) originalPrice = jsonLdOriginal(chosen && chosen.offer, price) ?? inlineDataOriginal(doc, price);
  }

  // Available if any size is in stock: of the linked colour when the link names one, else of the
  // chosen product. (Stores list one offer per colour+size, and the first is often sold out.)
  // A single offer is one stock flag for the whole item; Aritzia's says OutOfStock for items it
  // sells, so single flags are ignored and only per-size data can mark an item unavailable.
  let group = candidates.filter((c) => c.product === (chosen && chosen.product));
  if (linked) {
    const colour = linked.variant && linked.variant.color;
    group = colour ? group.filter((c) => c.variant && c.variant.color === colour) : [linked];
  }
  const inStock = group.filter((c) => !OUT_OF_STOCK.test(String(c.offer.availability || ""))).length;
  const perSize = group.length >= 2;
  const available = !perSize || inStock > 0;

  const name = (productNode && typeof productNode.name === "string" && productNode.name.trim()) || meta(doc, "og:title") || null;
  const image = firstImage(productNode && productNode.image) || meta(doc, "og:image") || null;

  return {
    price: blocked ? null : price,
    currency: currency ? String(currency).toUpperCase() : null,
    originalPrice: blocked ? null : originalPrice,
    name,
    image,
    available,
    blocked,
    stock: { inStock, total: group.length, trusted: perSize, labels: [...new Set(group.map((c) => String(c.offer.availability || "(none)").replace(/^https?:\/\/schema\.org\//, "")))] },
  };
}
