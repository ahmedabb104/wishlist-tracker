import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonicalUrl,
  itemId,
  storeName,
  registrableDomain,
  extractUrls,
  isBuiltinStore,
} from "../extension/lib/urls.js";

test("canonicalUrl drops tracking params and fragment, keeps variant params, sorts", () => {
  assert.equal(
    canonicalUrl("https://WWW.Zara.com/ca/en/soft-knit-top-p05536200.html?v2=2580512&utm_source=ig&v1=554009045#reviews"),
    "https://www.zara.com/ca/en/soft-knit-top-p05536200.html?v1=554009045&v2=2580512"
  );
  assert.equal(
    canonicalUrl("https://www.gapcanada.ca/browse/product.do?pid=820732213&vid=1&fbclid=abc&gclid=x#pdp-page-content"),
    "https://www.gapcanada.ca/browse/product.do?pid=820732213&vid=1"
  );
  assert.equal(
    canonicalUrl("https://www.aritzia.com/en/product/new-helix-barrel-pant/138357.html?color=11420&srsltid=AfmBOo"),
    "https://www.aritzia.com/en/product/new-helix-barrel-pant/138357.html?color=11420"
  );
  assert.equal(canonicalUrl("https://www2.hm.com/en_ca/productpage.1260555031.html"), "https://www2.hm.com/en_ca/productpage.1260555031.html");
});

test("canonicalUrl rejects non-http and garbage", () => {
  assert.equal(canonicalUrl("javascript:alert(1)"), null);
  assert.equal(canonicalUrl("not a url"), null);
  assert.equal(canonicalUrl("ftp://example.com/x"), null);
});

test("itemId is stable 8-hex and differs per variant", () => {
  const a = itemId("https://www.zara.com/ca/en/x.html?v1=1");
  assert.match(a, /^[0-9a-f]{8}$/);
  assert.equal(a, itemId("https://www.zara.com/ca/en/x.html?v1=1"));
  assert.notEqual(a, itemId("https://www.zara.com/ca/en/x.html?v1=2"));
});

test("storeName knows the main stores and falls back to the domain", () => {
  assert.equal(storeName("https://www2.hm.com/en_ca/productpage.1.html"), "H&M");
  assert.equal(storeName("https://www.zara.com/ca/en/a.html"), "Zara");
  assert.equal(storeName("https://www.aritzia.com/en/product/a/1.html"), "Aritzia");
  assert.equal(storeName("https://www.uniqlo.com/ca/en/products/E1"), "Uniqlo");
  assert.equal(storeName("https://www.gapcanada.ca/browse/product.do?pid=1"), "Gap");
  assert.equal(storeName("https://shop.somebrand.co.uk/p/1"), "Somebrand");
});

test("registrableDomain", () => {
  assert.equal(registrableDomain("https://www2.hm.com/x"), "hm.com");
  assert.equal(registrableDomain("https://www.gapcanada.ca/x"), "gapcanada.ca");
  assert.equal(registrableDomain("https://shop.somebrand.co.uk/x"), "somebrand.co.uk");
});

test("isBuiltinStore", () => {
  assert.equal(isBuiltinStore("https://www.zara.com/ca/en/a.html"), true);
  assert.equal(isBuiltinStore("https://evil.example.com/a"), false);
});

test("extractUrls finds links in Discord text, strips <> and trailing punctuation", () => {
  assert.deepEqual(
    extractUrls("love this <https://www.zara.com/ca/en/a.html?v1=1> and https://www2.hm.com/en_ca/productpage.1.html."),
    ["https://www.zara.com/ca/en/a.html?v1=1", "https://www2.hm.com/en_ca/productpage.1.html"]
  );
  assert.deepEqual(extractUrls("no links here"), []);
});

test("Amazon links reduce to /dp/<ASIN>", () => {
  assert.equal(
    canonicalUrl("https://www.amazon.ca/Docking-Station-Monitors-Displayport-Charging/dp/B0CCCM25TZ/?_encoding=UTF8&pd_rd_w=GOSx3&content-id=amzn1.sym.9e2&pf_rd_p=9e2&th=1"),
    "https://www.amazon.ca/dp/B0CCCM25TZ"
  );
  assert.equal(canonicalUrl("https://www.amazon.com/gp/product/B08N5WRWNW?psc=1"), "https://www.amazon.com/dp/B08N5WRWNW");
  assert.equal(storeName("https://www.amazon.ca/dp/B0CCCM25TZ"), "Amazon");
});
