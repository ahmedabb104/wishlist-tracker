// Runs the price reader on real store pages saved with the test extension's "Save page snapshots".
// The snapshot file is git-ignored (it was saved with personal cookies); these tests skip without it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseHTML } from "linkedom";
import { extractProduct } from "../extension/lib/extract.js";

const FILE = new URL("./fixtures/wishlist-snapshots.json", import.meta.url);
const have = fs.existsSync(FILE);
const snaps = have ? JSON.parse(fs.readFileSync(FILE, "utf8")).snapshots : [];
const read = (html, url) => extractProduct(parseHTML(html).document, url);
const snap = (store) => snaps.find((s) => s.store === store);

// What the live pages showed on 2026-12-31 when the snapshots were saved.
const EXPECTED = {
  "H&M": { price: 19.99, originalPrice: null },
  Zara: { price: 27.54, originalPrice: 45.9 },
  Aritzia: { price: 142.2, originalPrice: 158 },
  Uniqlo: { price: 49.9, originalPrice: null },
  Gap: { price: 75, originalPrice: 108 },
};

for (const [store, want] of Object.entries(EXPECTED)) {
  test(`real ${store} page (rendered tab HTML)`, { skip: !have && "no snapshots" }, () => {
    const r = read(snap(store).tabHtml, snap(store).url);
    assert.equal(r.blocked, false);
    assert.equal(r.price, want.price);
    assert.equal(r.originalPrice, want.originalPrice);
    assert.equal(r.available, true);
    assert.ok(r.name, "has a name");
    assert.ok(r.image, "has an image");
  });
}

test("real raw (fetch) HTML: prices and original prices; Uniqlo needs the tab", { skip: !have && "no snapshots" }, () => {
  for (const store of ["H&M", "Zara", "Aritzia", "Gap"]) {
    const r = read(snap(store).fetchHtml, snap(store).url);
    assert.equal(r.price, EXPECTED[store].price, store);
    assert.equal(r.originalPrice, EXPECTED[store].originalPrice, `${store} original price`);
  }
  assert.equal(read(snap("Uniqlo").fetchHtml, snap("Uniqlo").url).price, null);
});

// Gymshark (Shopify): structured data says $41 (rounded); the page and its data say $41.60, was $52.
const GYMSHARK = new URL("./fixtures/gymshark.html", import.meta.url);
test("real Gymshark page: cents price and compare-at original", { skip: !fs.existsSync(GYMSHARK) && "no fixture" }, () => {
  const r = read(fs.readFileSync(GYMSHARK, "utf8"), "https://ca.gymshark.com/products/gymshark-vital-seamless-2-0-light-long-sleeve-top-ls-tops-green-aw25");
  assert.equal(r.price, 41.6);
  assert.equal(r.originalPrice, 52);
  assert.equal(r.available, true);
});

const AMAZON = new URL("./fixtures/amazon.html", import.meta.url);
test("real Amazon.ca page: $35.99, was $39.99", { skip: !fs.existsSync(AMAZON) && "no fixture" }, () => {
  const r = read(fs.readFileSync(AMAZON, "utf8"), "https://www.amazon.ca/dp/B0CCCM25TZ");
  assert.equal(r.price, 35.99);
  assert.equal(r.originalPrice, 39.99);
  assert.equal(r.currency, "CAD");
  assert.ok(r.name && r.image);
});
