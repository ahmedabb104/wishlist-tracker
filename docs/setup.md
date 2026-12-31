# Setup

One-time setup, about 20 minutes for you and 2 minutes for her. Everything here is free.

You'll collect these values along the way. Keep them somewhere private (for example a note on your
own laptop) until step 5:

| Value | From step |
|---|---|
| Discord bot token | 2 |
| `#wishlist` channel ID | 3 |
| `#checker-status` channel ID | 3 |
| Her Discord user ID | 3 |
| Your Discord user ID | 3 |
| GitHub token | 4 |
| Wishlist page address | 4 |

Never put any of these in the repo. The repo is public.

## 1. Discord server

1. In Discord, click **+** (Add a Server) → **Create My Own** → **For me and my friends**. Name it
   anything, e.g. "Wishlist".
2. Rename the default `#general` text channel to `wishlist` (or create a `#wishlist` channel).
3. Create a second text channel `checker-status` and tick **Private Channel**. Only you (and later
   the bot) will see it; this is where technical problems are reported.
4. **Invite her:** right-click the server → **Invite People** → send her the link. She needs to join
   before you can copy her user ID in step 3.

## 2. Discord bot

1. Open <https://discord.com/developers/applications> → **New Application** → name it e.g.
   "Wishlist Bot" → Create.
2. **Bot** tab:
   - **Reset Token** → copy the token. This is the *Discord bot token*.
   - Turn on **Message Content Intent** (under Privileged Gateway Intents) → **Save Changes**.
     Without this the bot can't read the links she posts.
   - Optional: turn off **Public Bot** so nobody else can add it to their server.
3. **OAuth2** tab → **OAuth2 URL Generator**:
   - Scopes: tick **bot**.
   - Bot permissions: **View Channels**, **Send Messages**, **Embed Links**, **Read Message History**,
     **Add Reactions**, **Manage Webhooks**.
   - Open the generated URL at the bottom, pick your server, **Authorize**.
4. Give the bot access to the private channel: right-click `#checker-status` → **Edit Channel** →
   **Permissions** → **Add members or roles** → pick the bot.

## 3. Discord IDs

1. Discord **User Settings** → **Advanced** → turn on **Developer Mode**.
2. Right-click `#wishlist` → **Copy Channel ID**. Same for `#checker-status`.
3. Right-click her name in the member list → **Copy User ID**. Same for your own name.

## 4. GitHub

**Token** (lets the extension save the shared list):

1. GitHub → your avatar → **Settings** → **Developer settings** → **Personal access tokens** →
   **Tokens (classic)** → **Generate new token (classic)**.
2. Note: "wishlist checker". Expiration: **No expiration** (so it never silently breaks). Scopes:
   tick **gist** only. Generate, copy. This is the *GitHub token*. It can only touch your Gists.

**Repo and page:**

1. Create a new **public** repository, e.g. `wishlist`, and push this folder to it.
2. Repo → **Settings** → **Pages** → Build and deployment → Source: **GitHub Actions**.
3. The workflow in `.github/workflows/pages.yml` deploys `site/` on every push to `main`
   (see the **Actions** tab). The *Wishlist page address* is `https://<your-username>.github.io/wishlist/`.
   Your existing personal site isn't affected. If your personal site uses a custom domain, project
   pages live under it instead, e.g. `https://yourdomain.com/wishlist/`.
4. Check it loads with sample data: open `<page address>#demo`.

## 5. Extension (on each laptop)

1. Get this folder onto the laptop (clone the repo). The folder has to stay where it is: Chrome
   loads the extension from it.
2. Chrome → `chrome://extensions` → turn on **Developer mode** → remove "Wishlist price test" if
   it's there → **Load unpacked** → pick the `extension` folder.
3. Click the puzzle-piece icon → pin **Wishlist Price Checker** → click it to open its settings.
4. Fill in everything from the table above, plus a name for the laptop ("Work MacBook").
5. **First laptop only:** click **Create Gist** (it creates the secret shared list and fills in the
   Gist ID). **Second laptop:** paste the Gist ID from the first laptop's settings instead.
6. **Save**, then **Test connection**. Every line should be ✅.
7. **First laptop only:** click **Make her page link** → **Copy link**.

## 6. Try it

1. Post one product link from each store in `#wishlist` yourself: H&M, Zara, Aritzia, Uniqlo, Gap
   (one message each, or all in one message).
2. In the extension settings, click **Read Discord now**. Within a couple of minutes the bot replies
   `✅ Tracking: <store> · <name> · $<price>` to each. Compare each price with the live product page:
   - H&M must show the product's own price, not a price from a recommended item.
   - Zara and Gap items that are on sale must show `(NN% off $<original>)`.
   - Aritzia and Uniqlo are read through a hidden background window; a minimized Chrome window may
     appear briefly in the Dock.
3. Open her page link: all five items should be there.
4. React ❌ on one of the bot's replies and click **Read Discord now** again: the bot replies
   `🗑️ Removed: …`.
5. On her page, paste another link and tap **Add**; after **Read Discord now** it appears in
   Discord and on the page.

## 7. Her part (2 minutes)

1. Install Discord on her iPhone and accept the server invite.
2. Long-press the server icon → **Notification Settings** → make sure notifications are on.
   Price-drop alerts mention her by name, so they come through even if she picks "Only @mentions".
3. Open the page link in Safari → **Share** → **Add to Home Screen**.

**To add an item:** on any product page, tap **Share** → **Discord** → `#wishlist` → Send. Or paste
the link into the box at the top of the wishlist page.

**To remove an item:** tap **Remove** on the page, or react ❌ on the item's message in Discord.

## Troubleshooting

- **Red "!" on the extension icon:** open its settings; the error is under *Status* and *Recent
  activity*. Persistent errors are also posted to `#checker-status`.
- **"Bot can't read message text":** turn on Message Content Intent (step 2.2).
- **An item says "Couldn't check recently":** the store blocked the check or changed its page.
  Try **Check all prices now** on a laptop that's on your home Wi-Fi (not a VPN).
- **Nothing happens for a while:** checks only run while one of the laptops is awake with Chrome
  open. The page shows when the last check happened.
