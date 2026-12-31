// Pure: turn outbox entries into Discord message payloads.

export function money(n, currency) {
  return new Intl.NumberFormat("en-CA", { style: "currency", currency: currency || "CAD" }).format(n);
}

const label = (d) => `${d.store || "Store"} · ${d.name || "this item"}`;

function reply(replyTo) {
  return replyTo ? { message_reference: { message_id: replyTo, fail_if_not_exists: false } } : {};
}

const quiet = { parse: [], replied_user: false };

/** @returns {{channel: "wishlist"|"status", body: object}} */
export function formatOutbox(entry, cfg) {
  const d = entry.data || {};
  switch (entry.kind) {
    case "tracking": {
      if (d.price == null) {
        return { channel: "wishlist", body: { content: "⚠️ Couldn't read a price from this link yet. I'll keep trying.", allowed_mentions: quiet, ...reply(entry.replyTo) } };
      }
      let content = `✅ Tracking: ${label(d)} · ${money(d.price, d.currency)}`;
      if (d.originalPrice && d.originalPrice > d.price) {
        const pct = Math.round(((d.originalPrice - d.price) / d.originalPrice) * 100);
        content += ` (${pct}% off ${money(d.originalPrice, d.currency)})`;
      }
      if (d.available === false) content += " · currently unavailable";
      return { channel: "wishlist", body: { content, allowed_mentions: quiet, ...reply(entry.replyTo) } };
    }
    case "drop": {
      const mention = cfg.herUserId ? `<@${cfg.herUserId}> ` : "";
      const content = `📉 Price drop! ${mention}${label(d)}: ${money(d.from, d.currency)} → ${money(d.to, d.currency)} (-${d.pct}%)${d.lowestYet ? " · lowest yet" : ""}`;
      const embed = { title: (d.name || "View item").slice(0, 250), url: d.url, description: `${money(d.from, d.currency)} → **${money(d.to, d.currency)}**`, color: 0xc2410c };
      if (d.image) embed.image = { url: d.image };
      return { channel: "wishlist", body: { content, embeds: [embed], allowed_mentions: { parse: [], users: cfg.herUserId ? [cfg.herUserId] : [] } } };
    }
    case "removed":
      return { channel: "wishlist", body: { content: `🗑️ Removed: ${label(d)}`, allowed_mentions: quiet, ...reply(entry.replyTo) } };
    case "duplicate":
      return { channel: "wishlist", body: { content: `👍 Already tracking: ${label(d)}${d.price != null ? ` · now ${money(d.price, d.currency)}` : ""}`, allowed_mentions: quiet, ...reply(entry.replyTo) } };
    case "rejected":
      return { channel: "wishlist", body: { content: `⚠️ The page can only add stores I already know. Share this link here in Discord once and I'll add it: <${d.url}>`, allowed_mentions: quiet, ...reply(entry.replyTo) } };
    case "status": {
      const lines = [];
      if (d.failing && d.failing.length) lines.push(`⚠️ Can't check right now: ${d.failing.join(", ")}`);
      if (d.recovered && d.recovered.length) lines.push(`✅ Working again: ${d.recovered.join(", ")}`);
      if (d.text) lines.push(d.text);
      return { channel: "status", body: { content: lines.join("\n"), allowed_mentions: { parse: [] } } };
    }
    default:
      throw new Error(`unknown outbox kind ${entry.kind}`);
  }
}
