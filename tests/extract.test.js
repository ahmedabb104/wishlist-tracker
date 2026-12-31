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

test("out of stock", () => {
  const r = extractProduct(doc(`<html><head>${ld({ "@type": "Product", name: "x", offers: { price: "50", availability: "http://schema.org/OutOfStock" } })}</head><body></body></html>`));
  assert.equal(r.available, false);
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
