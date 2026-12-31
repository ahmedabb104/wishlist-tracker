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

/** Products (Product / ProductGroup) in document order, each with its offers flattened. */
function findProducts(blocks) {
  const products = [];
  const visit = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 8) return;
    if (Array.isArray(node)) { node.forEach((n) => visit(n, depth + 1)); return; }
    if (hasType(node, "Product") || hasType(node, "ProductGroup")) {
      const offers = [];
      const collect = (o, d) => {
        if (!o || typeof o !== "object" || d > 6) return;
        if (Array.isArray(o)) { o.forEach((x) => collect(x, d + 1)); return; }
        if (o.price !== undefined || o.lowPrice !== undefined) offers.push(o);
        if (o.offers) collect(o.offers, d + 1);
        if (o.priceSpecification) collect(o.priceSpecification, d + 1);
      };
      collect(node.offers, 0);
      if (node.hasVariant) for (const v of [].concat(node.hasVariant)) collect(v && v.offers, 0);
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

/**
 * @returns {{price:number|null, currency:string|null, originalPrice:number|null, name:string|null,
 *            image:string|null, available:boolean, blocked:boolean}}
 */
export function extractProduct(doc) {
  const blocked = isBlocked(doc);
  const products = findProducts(jsonLdBlocks(doc));
  const priceTexts = priceElementTexts(doc);
  const visibleAmounts = new Set(priceTexts.flatMap(parseAmounts));

  // Candidate (product, offer) pairs in document order.
  const candidates = [];
  for (const p of products) for (const o of p.offers) {
    const price = offerPrice(o);
    if (price !== null) candidates.push({ product: p.node, offer: o, price });
  }

  let chosen = candidates.find((c) => visibleAmounts.has(c.price)) || candidates[0] || null;

  let price = chosen ? chosen.price : null;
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
  }

  const availability = String((chosen && chosen.offer.availability) || "").toLowerCase();
  const available = !/outofstock|discontinued|soldout/.test(availability);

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
  };
}
