// Minimal Discord REST client for the bot.

const API = "https://discord.com/api/v10";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class DiscordError extends Error {
  constructor(status, body, path) {
    super(`Discord ${status} on ${path}: ${body && body.message ? body.message : JSON.stringify(body).slice(0, 200)}`);
    this.status = status;
    this.code = body && body.code;
  }
}

export class Discord {
  constructor(token, fetchFn = (...args) => fetch(...args)) {
    this.token = token;
    this.fetchFn = fetchFn;
  }

  async req(method, path, body) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await this.fetchFn(`${API}${path}`, {
        method,
        headers: { Authorization: `Bot ${this.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        signal: AbortSignal.timeout(20000),
      });
      if (res.status === 429) {
        const info = await res.json().catch(() => ({}));
        await sleep(Math.min(10, Number(info.retry_after) || 1) * 1000 + 250);
        continue;
      }
      if (res.status === 204) return null;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new DiscordError(res.status, data, path);
      return data;
    }
    throw new DiscordError(429, { message: "rate limited" }, path);
  }

  me() { return this.req("GET", "/users/@me"); }
  channel(id) { return this.req("GET", `/channels/${id}`); }
  messages(channelId, { before, limit = 100 } = {}) {
    const q = new URLSearchParams({ limit: String(limit) });
    if (before) q.set("before", before);
    return this.req("GET", `/channels/${channelId}/messages?${q}`);
  }
  send(channelId, body) { return this.req("POST", `/channels/${channelId}/messages`, body); }
  webhooks(channelId) { return this.req("GET", `/channels/${channelId}/webhooks`); }
  createWebhook(channelId, name) { return this.req("POST", `/channels/${channelId}/webhooks`, { name }); }

  /**
   * Page backwards from the newest message until reaching stopAtId (inclusive), the channel start,
   * or maxPages. coveredFrom is "0" when the channel start was reached, else the oldest id scanned.
   */
  async scanChannel(channelId, stopAtId, maxPages = 10) {
    const messages = [];
    let before;
    for (let page = 0; page < maxPages; page++) {
      const batch = await this.messages(channelId, { before, limit: 100 });
      messages.push(...batch);
      if (batch.length < 100) return { messages, coveredFrom: "0" };
      const oldest = batch.reduce((min, m) => (BigInt(m.id) < BigInt(min) ? m.id : min), batch[0].id);
      if (stopAtId && BigInt(oldest) <= BigInt(stopAtId)) return { messages, coveredFrom: oldest };
      before = oldest;
    }
    const oldest = messages.reduce((min, m) => (BigInt(m.id) < BigInt(min) ? m.id : min), messages[0].id);
    return { messages, coveredFrom: oldest, truncated: true };
  }
}

/** Oldest message id the scan must reach: the cursor and every message an item refers to. */
export function scanStopId(state) {
  const ids = [state.discord.lastSeenMessageId];
  for (const it of state.items) ids.push(it.sourceMessageId, it.botReplyId);
  const valid = ids.filter(Boolean);
  if (valid.length === 0) return null;
  return valid.reduce((min, id) => (BigInt(id) < BigInt(min) ? id : min));
}
