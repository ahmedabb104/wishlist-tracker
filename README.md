# Wishlist

A free, personal price tracker for clothing wishlists.

- Share a product link into a private Discord channel (or paste it on the wishlist page).
- A Chrome extension on one of two laptops checks every item's price about every 4 hours.
- Any price drop is posted to Discord, which notifies the phone.
- The wishlist page shows every item with its current price, original price and price history.

It runs on free tiers only: Discord, GitHub Pages, a secret GitHub Gist, and Chrome.

- Design: [docs/2026-12-31-wishlist-tracker-design.md](docs/2026-12-31-wishlist-tracker-design.md)
- Setup: [docs/setup.md](docs/setup.md)

## Layout

| Path | What |
|---|---|
| `extension/` | Chrome extension (load unpacked). `runner.js` is the main loop; `lib/` holds the price reader, state logic, and Discord/Gist clients |
| `site/` | Wishlist page, deployed to GitHub Pages by `.github/workflows/pages.yml` |
| `tests/` | Unit and end-to-end tests (Node's built-in test runner) |

## Development

```sh
npm install   # one dev dependency (linkedom) for the tests
npm test
```

Preview the page with sample data:

```sh
python3 -m http.server -d site 8765   # then open http://localhost:8765/#demo
```

After changing the extension, click ↻ on it in `chrome://extensions` on each laptop.
