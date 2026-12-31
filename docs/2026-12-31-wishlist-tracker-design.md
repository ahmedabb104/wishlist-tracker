# Wishlist Price Tracker — Design

A free, personal price tracker for clothing wishlists. She saves product links (from her iPhone or a
web page), a Chrome extension on one of two laptops checks the prices a few times a day, and Discord
notifies her whenever a price drops. A wishlist page shows everything with current vs. original prices.

Everything runs on free tiers: Discord, GitHub (public repo, GitHub Pages, a secret Gist), Chrome.

## Why a browser extension

H&M and Zara (Akamai) and Aritzia (Cloudflare) block scripted requests from servers and from headless
Chrome. A real Chrome on a home connection reads all of them: a December 2026 test from an extension
page read prices from H&M, Zara, Uniqlo and Gap with a plain `fetch()`, and from all five stores
(including Aritzia) by loading the product page in a background tab. Every store exposes the price
in schema.org JSON-LD once the page has loaded, so one generic extractor covers them without
store-specific code. The extension only loads pages a person could load; it does not try to defeat
bot protection.

## Architecture

```
 iPhone / any browser                         Discord (private server)
 ─────────────────────                        ────────────────────────
 Share link → #wishlist ─────────────────────► her message with the link
 Wishlist page "Add" / "Remove" ─(webhook)───► message posted by the page
                                                 ▲  bot replies "✅ Tracking: …"
                                                 │  bot posts "📉 Price drop! …" → iPhone notification
                                                 │  bot posts problems to #checker-status (owner only)
 Chrome extension (either laptop, whichever is awake)
   every 15 min: read #wishlist (new links, ❌ reactions, deletions, page remove requests)
   every ~4 h:   check every item's price (fetch → background tab fallback), alert on drops
   always:       read-merge-write shared state in the secret Gist
                                                 │
                                                 ▼
                          Secret Gist: wishlist.json (items, prices, history, cursors, lease)
                                                 │ read-only, unauthenticated
                                                 ▼
                       Wishlist page on GitHub Pages: <owner>.github.io/wishlist/#g=…&w=…
```

Four units, each with one job:

| Unit | Job | Depends on |
|---|---|---|
| Discord server + bot | Her inbox (add/remove) and where alerts land | — |
| Chrome extension | The only worker: polls Discord, checks prices, sends alerts, writes state | Discord API, GitHub Gist API, store sites |
| Secret Gist | Shared memory for both laptops and the page | — |
| Wishlist page | Displays the Gist; Add/Remove buttons post to Discord via webhook | Gist (read), Discord webhook (write) |

The page never holds a credential that can change the Gist. Its only write path is the Discord
webhook, which can only post into `#wishlist`.

## Repository layout

The repo is public (free GitHub Pages requires it). It contains code only — no tokens, IDs, Gist ID,
webhook URL, or personal names. Those live in the extension's settings and in her page link.

```
wishlist-tracker/
  extension/               Chrome MV3 extension (loaded unpacked on each laptop)
    manifest.json
    background.js          service worker: alarms, orchestration, resumable runs
    offscreen.html/.js     offscreen document: DOMParser for HTML → extracted price
    options.html/.js/.css  settings, connection test, "run now", recent log, setup helpers
    lib/extract.js         pure: Document → {price, currency, originalPrice, name, image, available}
    lib/urls.js            pure: canonical URL, item id, store name, domain checks
    lib/state.js           pure: state transitions (add, remove, apply price result, alerts)
    lib/discord.js         Discord REST client (bot token)
    lib/gist.js            Gist read / merge-write client
    lib/checker.js         per-item price check: fetch → tab fallback
  site/                    GitHub Pages wishlist page (deployed by a Pages workflow)
    index.html, app.js, style.css, manifest.webmanifest, icon.png
  tests/                   node --test unit tests for the pure modules, with saved page fixtures
  .github/workflows/pages.yml
  docs/
```

## Discord

- A private server owned by the user with two channels: `#wishlist` (her) and `#checker-status`
  (owner only, technical messages).
- A bot created in the Discord developer portal with the **Message Content** intent enabled (needed
  to read link text over REST). Permissions in `#wishlist`: view, read history, send messages, embed
  links, add reactions, manage webhooks (to create the page webhook once).
- A webhook in `#wishlist` named "Wishlist page", used only by the page.

**Messages the extension understands in `#wishlist`:**

| Message | Who may send it | Effect |
|---|---|---|
| Any message containing `https://` links | Her or the owner (configured Discord user IDs) | Each link becomes an item (any store) |
| Same, posted by the page webhook | Webhook | Each link becomes an item **only if its domain is allowed** (see Security) |
| `🗑️ Remove … (id:<itemId>)` posted by the page webhook | Webhook | Item removed |
| ❌ reaction on the item's source message or on the bot's reply | Anyone in the server | Item removed |
| Item's source message deleted | — | Item removed |

**Messages the bot posts:**

- On add: reply to the source message — `✅ Tracking: Zara · Soft Knit Top · $27.54 (40% off $45.90)`,
  or `⚠️ Couldn't read a price from this link yet — I'll keep trying.`
- On drop: `📉 Price drop! <@her> Aritzia · New Helix Barrel Pant: $158.00 → $142.20 (-10%) · lowest yet`
  with an embed (product photo, link). Mentions her so muted-channel notifications still arrive.
- On remove: reply `🗑️ Removed: <name>`.
- In `#checker-status`: one summary when items newly start failing (3 consecutive failures) or
  recover, and when the extension hits auth errors (bad token, missing permissions).

**Reading the channel.** Each poll pages backwards through `#wishlist` history from the newest message
to the oldest message still referenced by a tracked item (cap 10 pages of 100). This sees new links,
❌ reactions and deletions in one pass. A message is treated as deleted only if the pass completed
the full range without errors. New messages are those newer than the Discord cursor stored in the Gist.

## Shared state (the Gist)

One secret Gist, one file `wishlist.json`:

```json
{
  "version": 1,
  "updatedAt": "2026-12-31T22:00:00Z",
  "lastPriceCheckAt": "2026-12-31T20:00:00Z",
  "lease": { "by": "<deviceId>", "deviceName": "Personal MacBook", "until": "2026-12-31T22:05:00Z" },
  "discord": { "lastSeenMessageId": "1324…" },
  "checkers": { "<deviceId>": { "name": "Work MacBook", "lastSeenAt": "…" } },
  "outbox": [ { "id": "…", "kind": "drop", "itemId": "…", "payload": { } } ],
  "items": [
    {
      "id": "a1b2c3d4",
      "url": "https://www.zara.com/ca/en/soft-knit-top-p05536200.html?v1=554009045&v2=2580512",
      "store": "Zara",
      "name": "Soft Knit Top",
      "image": "https://…",
      "currency": "CAD",
      "price": 27.54,
      "originalPrice": 45.90,
      "lowestPrice": 27.54,
      "alertedPrice": 27.54,
      "pendingPrice": null,
      "available": true,
      "addedAt": "…", "addedVia": "discord",
      "sourceMessageId": "…", "botReplyId": "…",
      "lastCheckedAt": "…", "lastSuccessAt": "…", "failCount": 0, "lastError": null,
      "history": [ { "t": "…", "p": 45.90 }, { "t": "…", "p": 27.54 } ]
    }
  ]
}
```

- `history` records only price changes, so the file stays small for years.
- `originalPrice` is the store's struck-through price when the page shows one, otherwise the highest
  price seen.
- `alertedPrice` is the last price she was alerted about (or the price when added). It is written to
  the Gist **before** the alert is posted, so a failed or repeated save can never produce a duplicate
  alert. Alerts waiting to be sent sit in `outbox` and are retried on the next tick.

**Taking turns.** Any run that will write (Discord poll or price check) first takes the lease: read the
Gist; skip if another device holds an unexpired lease; otherwise write a lease (5 minutes, renewed as
the run progresses), wait 3 s, re-read, and abort if the lease is no longer ours. A price check is due
when `lastPriceCheckAt` is more than 4 hours old.

**Writes are merges.** Every write re-reads the Gist and applies the change to the fresh copy (per-item
updates, append-only history, cursor only moves forward), then writes. The Gist API has no
compare-and-swap; the lease plus re-read-merge makes conflicts between the two laptops practically
impossible and harmless if they happen.

## Chrome extension

**Settings** (entered once per laptop, stored in `chrome.storage.local`, never synced or committed):
Discord bot token, `#wishlist` channel ID, `#checker-status` channel ID, her Discord user ID, owner
Discord user ID, GitHub token (classic, `gist` scope only, no expiration), Gist ID, device name. A random
device ID is generated on install.

**Setup helpers on the options page:**
- *Create Gist* — creates the secret Gist with an empty state and fills in its ID.
- *Create page link* — uses the bot to create the `#wishlist` webhook (or reuse it) and shows her page
  link `https://<owner>.github.io/wishlist/#g=<gistId>&w=<webhookUrl>` to copy.
- *Test connection* — checks Discord channel access, Message Content visibility and Gist read/write.
- *Run now* buttons for the Discord poll and the price check, plus the last 50 log lines.

**Scheduling.** One `chrome.alarms` alarm every 15 minutes runs the Discord poll, then starts a price
check if one is due. Price checks are resumable: the run's remaining item IDs are persisted in
`chrome.storage.local`, the next tick resumes an interrupted run, and items are saved to the Gist in
batches of three. A Chrome restart or service-worker shutdown mid-run loses at most one batch's work.

**Checking one item** (`lib/checker.js`):
1. `fetch(url, {credentials: "include"})`. If HTTP 200, hand the HTML to the offscreen document, which
   parses it with `DOMParser` and runs `lib/extract.js`.
2. If the fetch was blocked, failed, or **found no price**, load the URL in a tab inside a minimized,
   unfocused window the extension opens for the run, wait for load + up to 25 s for a bot check or
   rendering to settle, read `document.documentElement.outerHTML`, and extract it the same way.
   The window is closed when the run ends.
3. Items are checked one at a time with a short pause between items from the same store.

**Extraction** (`lib/extract.js`, one function used for both paths):
- Current price and currency from JSON-LD `Product`/`ProductGroup` offers. When JSON-LD lists several
  prices (H&M lists 19.99 and 7.99), pick the one that also appears in the page's visible price
  elements; otherwise the first offer of the first Product.
- Original price: the highest dollar amount inside the visible price element that contains the current
  price, if it is higher than the current price (e.g. Zara "Previous price $45.90 … Current price
  $27.54", Gap "Original price CA$108.00 Sale price CA$75.00", Aritzia "$158$142.20").
- Name and image from JSON-LD, falling back to `og:title` / `og:image`.
- `available: false` when the offer's availability is OutOfStock/Discontinued or the page is a 404.
- `blocked: true` for known block pages ("Access Denied", "Just a moment...", Akamai `bm-verify`).

**Drop logic** (`lib/state.js`):
- Any decrease below `alertedPrice` triggers an alert ("lowest yet" if below `lowestPrice`).
  Increases are recorded with no alert; `alertedPrice` then follows the price up, so the next drop
  from the higher price alerts again.
- A change of more than 70% in one check is held in `pendingPrice` and only accepted (and alerted) if
  the next check confirms it.
- After 3 consecutive failures an item is marked failing (shown on the page, summarised in
  `#checker-status`); a success clears it.

**Canonical URLs and item IDs** (`lib/urls.js`): lowercase host, drop the fragment, drop tracking
parameters (`utm_*`, `fbclid`, `gclid`, `srsltid`, `mc_*`, `_ga`, `ref`, `igshid`), sort the remaining
parameters. Variant parameters (Zara `v1`, Aritzia `color`, Uniqlo `colorDisplayCode`) are kept, so two
colours are two items. Item ID = 8-hex FNV-1a hash of the canonical URL; adding the same
link twice is a no-op that replies "Already tracking".

## Wishlist page

Static page on GitHub Pages, iPhone-first, installable via Add to Home Screen. The link carries its
configuration in the fragment (`#g=<gistId>&w=<webhookUrl>`), which browsers never send to servers; the
page also saves it to `localStorage` so the Home Screen icon keeps working.

- Reads `https://api.github.com/gists/<id>` without authentication (follows `raw_url` if the file is
  truncated); refreshes on open and every 60 s while visible.
- Header: paste box + **Add** button, and "Last checked 2h ago". Add posts the link to the webhook and
  shows a "Adding… (appears within ~15 min)" placeholder card until the item shows up in the Gist.
- Item cards: photo, name, store, current price, struck-through original price with a "-40%" badge,
  a small price-history sparkline, "lowest yet" tag, "Couldn't check recently" / "Unavailable" states,
  **Buy** link and **Remove** button (posts `🗑️ Remove <name> (id:<itemId>)` to the webhook, with a
  confirm step).
- Sort: biggest discount first (default) or newest. Store filter chips appear when there are more
  than 8 items.
- Light and dark mode; no external libraries.

## Security

- Tokens live only in each laptop's extension storage. The repo and the page contain no secrets.
- Her page link contains the Gist ID (read access to an unlisted file of product links and prices)
  and the webhook URL (post into `#wishlist`). Leaking it allows reading the list and posting messages
  there; it does not expose tokens or allow editing the Gist.
- Because a laptop's Chrome loads every tracked URL with its cookies, links from the webhook are only
  accepted if they are `https` and their domain is either on a built-in list of clothing/retail stores
  or already used by an item added from Discord by her or the owner. Other webhook links get a reply
  asking her to share that store's link once from Discord. Links she or the owner post in Discord are
  accepted from any `https` domain.
- The extension requests broad `https://*/*` host permission (needed for "any store"), runs only on
  the owner's laptops, and only fetches or opens URLs that are tracked items.

## Setup (one time)

Owner (≈20 minutes, step-by-step guide in `docs/setup.md`):
1. Create the Discord server, the two channels, and the bot (enable Message Content intent); invite
   the bot; copy the bot token, channel IDs and both user IDs. Invite her to the server.
2. Create a classic GitHub token with only the `gist` scope and no expiration.
3. Push the repo to GitHub (public), enable Pages with "GitHub Actions" as the source.
4. On each laptop: load `extension/` unpacked, paste the settings, click *Create Gist* (first laptop
   only; paste the Gist ID on the second), *Test connection*, *Create page link*.
5. Send her the page link.

Her (≈2 minutes): join the Discord server, allow notifications for it, open the page link on her
iPhone, Add to Home Screen.

## Known limits

- Prices are only checked while one of the two laptops is awake with Chrome running. Checks resume
  when one wakes up; the page shows when the last check happened.
- If the work laptop is on a VPN, stores may see a non-home connection or another country.
- A store that changes its page so that no JSON-LD price is present will show as "Couldn't check
  recently" until the extractor is updated.
- Discord's Message Content intent and webhook posting from the page's origin are assumed to work as
  documented; they are the first things verified end to end.
