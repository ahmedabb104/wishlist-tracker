import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { extractProduct, parseAmounts } from "../extension/lib/extract.js";

const doc = (html) => parseHTML(html).document;
const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;

test("parseAmounts reads $ amounts in various formats", () => {
  assert.deepEqual(parseAmounts("Previous price $ 45.90-40%Current price $ 27.54"), [45.9, 27.54]);
  assert.deepEqual(parseAmounts("Original price CA$108.00 Sale price CA$75.00"), [108, 75]);
  assert.deepEqual(parseAmounts("$158$142.20"), [158, 142.2]);
  assert.deepEqual(parseAmounts("CA $ 49.90"), [49.9]);
  assert.deepEqual(parseAmounts("$1,299.00"), [1299]);
});

test("Zara-like: JSON-LD price + struck-through original in price element", () => {
  const r = extractProduct(doc(`<html><head><title>SOFT KNIT TOP - Pearl gray | ZARA Canada</title>
    <meta property="og:image" content="https://static.zara.net/a.jpg">
    ${ld({ "@context": "https://schema.org", "@type": "Product", name: "SOFT KNIT TOP", image: ["https://static.zara.net/b.jpg"],
      offers: { "@type": "Offer", price: "27.54", priceCurrency: "CAD", availability: "https://schema.org/InStock" } })}
    </head><body><div class="product-detail-info__price"><span class="price-old">Previous price $ 45.90</span><span>-40%</span><span class="price-current">Current price $ 27.54</span></div></body></html>`));
  assert.equal(r.price, 27.54);
  assert.equal(r.currency, "CAD");
  assert.equal(r.originalPrice, 45.9);
  assert.equal(r.name, "SOFT KNIT TOP");
  assert.equal(r.image, "https://static.zara.net/b.jpg");
  assert.equal(r.available, true);
  assert.equal(r.blocked, false);
});

test("H&M-like: two JSON-LD prices, picks the one shown in the price element", () => {
  const r = extractProduct(doc(`<html><head><title>Women's Red Ribbed Cotton Top | H&amp;M CA</title>
    ${ld({ "@type": "Product", name: "Ribbed Cotton Top", offers: [{ price: 19.99, priceCurrency: "CAD" }] })}
    ${ld({ "@type": "Product", name: "Hair Clip", offers: { price: 7.99, priceCurrency: "CAD" } })}
    </head><body><span class="price-value">$7.99</span><div class="product-price"><span class="price">$19.99</span></div></body></html>`));
  assert.equal(r.price, 19.99);
  assert.equal(r.name, "Ribbed Cotton Top");
  assert.equal(r.originalPrice, null);
});

test("H&M-like: when nothing visible matches, uses the first Product's first offer", () => {
  const r = extractProduct(doc(`<html><head>
    ${ld({ "@type": "Product", name: "Top", offers: [{ price: "19.99", priceCurrency: "CAD" }, { price: "7.99" }] })}
    </head><body></body></html>`));
  assert.equal(r.price, 19.99);
});

test("Aritzia-like: '$158$142.20' price element → original 158", () => {
  const r = extractProduct(doc(`<html><head>
    ${ld({ "@type": "ProductGroup", name: "New Helix Barrel Pant", hasVariant: [{ "@type": "Product", offers: { price: "142.2", priceCurrency: "CAD" } }] })}
    </head><body><div data-testid="product-price"><s>$158</s><span>$142.20</span></div></body></html>`));
  assert.equal(r.price, 142.2);
  assert.equal(r.originalPrice, 158);
  assert.equal(r.name, "New Helix Barrel Pant");
});

test("Gap-like: AggregateOffer lowPrice and Original/Sale labels", () => {
  const r = extractProduct(doc(`<html><head>
    ${ld({ "@type": "Product", name: "100% Cotton Oversized Sweater", offers: { "@type": "AggregateOffer", lowPrice: "75.00", highPrice: "75.00", priceCurrency: "CAD" } })}
    </head><body><div class="pdp-pricing"><span class="product-price__strike">Original price CA$108.00</span> <span class="product-price__highlight">Sale price CA$75.00</span></div>
    <div class="recs-price">CA$108.00CA$64.00</div></body></html>`));
  assert.equal(r.price, 75);
  assert.equal(r.originalPrice, 108);
});

test("ignores absurd 'original' prices (more than 5x current)", () => {
  const r = extractProduct(doc(`<html><head>${ld({ "@type": "Product", name: "x", offers: { price: "10.00" } })}</head>
    <body><div class="price">Free shipping over $100 $10.00</div></body></html>`));
  assert.equal(r.originalPrice, null);
});

test("falls back to og tags for name and image", () => {
  const r = extractProduct(doc(`<html><head><meta property="og:title" content="Nice Dress"><meta property="og:image" content="https://x/y.jpg">
    ${ld({ "@type": "Product", offers: { price: "50" } })}</head><body></body></html>`));
  assert.equal(r.name, "Nice Dress");
  assert.equal(r.image, "https://x/y.jpg");
});

test("a single whole-item OutOfStock flag is not trusted (Aritzia marks items it sells that way)", () => {
  const r = extractProduct(doc(`<html><head>${ld({ "@type": "Product", name: "x", offers: { price: "50", availability: "http://schema.org/OutOfStock" } })}</head><body></body></html>`));
  assert.equal(r.available, true);
  assert.equal(r.stock.trusted, false);
});

test("meta product:price:amount fallback when there is no JSON-LD", () => {
  const r = extractProduct(doc(`<html><head><meta property="product:price:amount" content="39.90"><meta property="product:price:currency" content="CAD"><meta property="og:title" content="Tee"></head><body></body></html>`));
  assert.equal(r.price, 39.9);
  assert.equal(r.currency, "CAD");
});

test("detects block pages", () => {
  assert.equal(extractProduct(doc(`<html><head><title>Access Denied</title></head><body>You don't have permission</body></html>`)).blocked, true);
  assert.equal(extractProduct(doc(`<html><head><title>Just a moment...</title></head><body></body></html>`)).blocked, true);
  const z = extractProduct(doc(`<html><head><meta http-equiv="refresh" content="5; URL='/x?bm-verify=AAQ'"><title>&nbsp;</title></head><body></body></html>`));
  assert.equal(z.blocked, true);
  assert.equal(z.price, null);
});

test("JSON-LD with @graph and broken blocks", () => {
  const r = extractProduct(doc(`<html><head><script type="application/ld+json">{not json</script>
    ${ld({ "@graph": [{ "@type": "BreadcrumbList" }, { "@type": ["Product"], name: "Pant", offers: { price: 49.9, priceCurrency: "CAD" } }] })}
    </head><body></body></html>`));
  assert.equal(r.price, 49.9);
  assert.equal(r.name, "Pant");
});

// ---------- variants: one offer per colour+size ----------

const variants = (list) => ld({ "@type": "ProductGroup", name: "Top", hasVariant: list.map(([sku, color, size, price, avail]) => ({
  "@type": "Product", sku, color, size, offers: { price, priceCurrency: "CAD", availability: `https://schema.org/${avail}` } })) });

test("first variant sold out but other sizes in stock → available", () => {
  const r = extractProduct(doc(`<html><head>${variants([
    ["554009045-804-2", "Pearl gray", "S", "27.54", "OutOfStock"],
    ["554009045-804-3", "Pearl gray", "M", "27.54", "InStock"],
  ])}</head><body></body></html>`), "https://www.zara.com/ca/en/soft-knit-top-p05536200.html?v1=554009045");
  assert.equal(r.available, true);
  assert.deepEqual(r.stock, { inStock: 1, total: 2, trusted: true, labels: ["OutOfStock", "InStock"] });
});

test("link names a colour: price and stock come from that colour", () => {
  const html = `<html><head>${variants([
    ["1260555004001", "Black", "S", "19.99", "OutOfStock"],
    ["1260555031001", "Red", "S", "12.99", "OutOfStock"],
    ["1260555031002", "Red", "M", "12.99", "InStock"],
  ])}</head><body></body></html>`;
  const r = extractProduct(doc(html), "https://www2.hm.com/en_ca/productpage.1260555031.html");
  assert.equal(r.price, 12.99);
  assert.equal(r.available, true);
  assert.deepEqual(r.stock, { inStock: 1, total: 2, trusted: true, labels: ["OutOfStock", "InStock"] });
});

test("linked colour sold out in every size → unavailable, even if other colours are in stock", () => {
  const r = extractProduct(doc(`<html><head>${variants([
    ["1260555004001", "Black", "S", "19.99", "InStock"],
    ["1260555031001", "Red", "S", "19.99", "OutOfStock"],
    ["1260555031002", "Red", "M", "19.99", "OutOfStock"],
  ])}</head><body></body></html>`), "https://www2.hm.com/en_ca/productpage.1260555031.html");
  assert.equal(r.available, false);
});

test("everything sold out → unavailable", () => {
  const r = extractProduct(doc(`<html><head>${variants([
    ["a-1", "Black", "S", "10", "OutOfStock"], ["a-2", "Black", "M", "10", "SoldOut"],
  ])}</head><body></body></html>`), "https://shop.example/p/a");
  assert.equal(r.available, false);
});

// ---------- original price from page data (raw HTML, no struck-through element yet) ----------

const inline = (obj) => `<script>window.__STATE__ = ${JSON.stringify(obj)};</script>`;

test("Shopify compare_at_price in cents next to the price", () => {
  const r = extractProduct(doc(`<html><head>${ld({ "@type": "Product", name: "Dress", offers: { price: "89.00", priceCurrency: "CAD" } })}
    ${inline({ product: { variants: [{ id: 1, price: 8900, compare_at_price: 12900 }] } })}</head><body></body></html>`));
  assert.equal(r.originalPrice, 129);
});

test("Zara-style oldPrice in cents", () => {
  const r = extractProduct(doc(`<html><head>${ld({ "@type": "Product", name: "Top", offers: { price: "27.54" } })}
    ${inline({ detail: { price: 2754, oldPrice: 4590, displayDiscountPercentage: 40 } })}</head><body></body></html>`));
  assert.equal(r.originalPrice, 45.9);
});

test("Salesforce list price book (Aritzia-style)", () => {
  const r = extractProduct(doc(`<html><head>${ld({ "@type": "Product", name: "Pant", offers: { price: "142.2" } })}
    ${inline({ variants: [{ productId: "1", price: 142.2, tieredPrices: [{ price: 158, pricebook: "cad-list-prices", quantity: 1 }, { price: 142.2, pricebook: "cad-sale-prices" }] }] })}</head><body></body></html>`));
  assert.equal(r.originalPrice, 158);
});

test("schema.org StrikethroughPrice", () => {
  const r = extractProduct(doc(`<html><head>${ld({ "@type": "Product", name: "Coat", offers: { price: "99", priceSpecification: [{ "@type": "UnitPriceSpecification", priceType: "https://schema.org/StrikethroughPrice", price: "149" }] } })}</head><body></body></html>`));
  assert.equal(r.originalPrice, 149);
});

test("an original-price field far from the current price (another product) is ignored", () => {
  const filler = "x".repeat(4000);
  const r = extractProduct(doc(`<html><head>${ld({ "@type": "Product", name: "Tee", offers: { price: "20" } })}
    ${inline({ main: { price: 20 }, filler, recs: [{ price: 35, listPrice: 50 }] })}</head><body></body></html>`));
  assert.equal(r.originalPrice, null);
});

test("no sale → no original price even if a lower 'previous' number is nearby", () => {
  const r = extractProduct(doc(`<html><head>${ld({ "@type": "Product", name: "Tee", offers: { price: "20" } })}
    ${inline({ price: 20, previousPrice: 15 })}</head><body></body></html>`));
  assert.equal(r.originalPrice, null);
});

test("structured data rounded to whole dollars → use the on-page price with cents (Gymshark)", () => {
  const r = extractProduct(doc(`<html><head>${ld({ "@type": "ProductGroup", name: "Vital Top", hasVariant: [
      { "@type": "Product", sku: "B4A8C", size: "s", offers: { price: 41, priceCurrency: "CAD", availability: "https://schema.org/OutOfStock" } },
      { "@type": "Product", sku: "B4A8C", size: "m", offers: { price: 41, priceCurrency: "CAD", availability: "https://schema.org/InStock" } }] })}
    ${inline({ product: { price: 41.6, compareAtPrice: 52, discountPercentage: 20 } })}</head>
    <body><div data-testid="pdp-totalValue-read"><span>$41.60</span><span>$52</span></div><div class="product-current-price">$41.60</div></body></html>`));
  assert.equal(r.price, 41.6);
  assert.equal(r.originalPrice, 52);
});

test("a whole-dollar price stays whole when the page shows it that way", () => {
  const r = extractProduct(doc(`<html><head>${ld({ "@type": "Product", name: "Tee", offers: { price: "28" } })}</head>
    <body><div class="price">$28</div><div class="rec-price">$27.50</div><div class="rec-price">$9.99</div></body></html>`));
  assert.equal(r.price, 28);
});

// ---------- Amazon (no schema.org product data) ----------

const AMAZON_HTML = `<html><head><title>Dock : Amazon.ca</title></head><body>
  <span id="productTitle"> Selore USB C Docking Station </span>
  <img id="landingImage" data-old-hires="https://m.media-amazon.com/images/I/x._AC_SL1500_.jpg" src="https://m.media-amazon.com/images/I/x._SX300_.jpg">
  <div id="corePrice_feature_div"><span class="a-price"><span class="a-offscreen">$35.99</span></span></div>
  <div id="corePriceDisplay_desktop_feature_div"><span class="priceToPay"><span class="a-offscreen"></span></span>
    <span class="basisPrice">List Price: <span class="a-price a-text-price" data-a-strike="true"><span class="a-offscreen">$39.99</span></span></span></div>
  <input type="hidden" name="items[0.base][customerVisiblePrice][amount]" value="35.99">
  <input type="hidden" name="items[0.base][customerVisiblePrice][currencyCode]" value="CAD">
  <div id="availability"><span>In Stock</span></div>
</body></html>`;

test("Amazon: hidden price field, List Price strike-through, title, hi-res image", () => {
  const r = extractProduct(doc(AMAZON_HTML), "https://www.amazon.ca/dp/B0CCCM25TZ");
  assert.equal(r.price, 35.99);
  assert.equal(r.currency, "CAD");
  assert.equal(r.originalPrice, 39.99);
  assert.equal(r.name, "Selore USB C Docking Station");
  assert.equal(r.image, "https://m.media-amazon.com/images/I/x._AC_SL1500_.jpg");
  assert.equal(r.available, true);
});

test("Amazon: currently unavailable", () => {
  const r = extractProduct(doc(AMAZON_HTML.replace("In Stock", "Currently unavailable.")), "https://www.amazon.ca/dp/B0CCCM25TZ");
  assert.equal(r.available, false);
});

test("the Amazon reader only runs on Amazon", () => {
  const r = extractProduct(doc(AMAZON_HTML), "https://shop.example/p/1");
  assert.equal(r.price, null);
});
