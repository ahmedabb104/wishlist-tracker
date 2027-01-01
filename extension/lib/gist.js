// Shared state in one secret GitHub Gist file (wishlist.json).

import { normalizeState, emptyState } from "./state.js";

const API = "https://api.github.com";
const TIMEOUT_MS = 20000;
const timeout = () => AbortSignal.timeout(TIMEOUT_MS);
export const FILE = "wishlist.json";

export class GistError extends Error {
  constructor(status, message) {
    super(`GitHub ${status}: ${message}`);
    this.status = status;
  }
}

function headers(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function check(res) {
  if (res.ok) return res.json();
  const body = await res.json().catch(() => ({}));
  throw new GistError(res.status, body.message || res.statusText);
}

export class Gist {
  constructor(token, gistId, fetchFn = (...args) => fetch(...args)) {
    this.token = token;
    this.gistId = gistId;
    this.fetchFn = fetchFn;
  }

  static async create(token, fetchFn = (...args) => fetch(...args)) {
    const res = await fetchFn(`${API}/gists`, {
      method: "POST",
      headers: { ...headers(token), "Content-Type": "application/json" },
      signal: timeout(),
      body: JSON.stringify({ description: "wishlist", public: false, files: { [FILE]: { content: JSON.stringify(emptyState()) } } }),
    });
    return (await check(res)).id;
  }

  async read() {
    const res = await this.fetchFn(`${API}/gists/${this.gistId}`, { headers: headers(this.token), cache: "no-store", signal: timeout() });
    const gist = await check(res);
    const file = gist.files && gist.files[FILE];
    if (!file) throw new GistError(404, `${FILE} missing from the Gist`);
    let content = file.content;
    if (file.truncated) {
      const raw = await this.fetchFn(file.raw_url, { headers: { Authorization: `Bearer ${this.token}` }, cache: "no-store", signal: timeout() });
      if (!raw.ok) throw new GistError(raw.status, "could not read full file");
      content = await raw.text();
    }
    return normalizeState(JSON.parse(content || "{}"));
  }

  async write(state) {
    const res = await this.fetchFn(`${API}/gists/${this.gistId}`, {
      method: "PATCH",
      headers: { ...headers(this.token), "Content-Type": "application/json" },
      signal: timeout(),
      body: JSON.stringify({ files: { [FILE]: { content: JSON.stringify(state) } } }),
    });
    await check(res);
  }

  /**
   * Re-read, apply mutator(state) to the fresh copy, write back only if something changed (so a
   * laptop that didn't get the lease never overwrites the other one). Returns the mutator's result.
   */
  async update(mutator) {
    const state = await this.read();
    const before = JSON.stringify(state);
    const result = mutator(state);
    if (JSON.stringify(state) !== before) {
      state.updatedAt = new Date().toISOString();
      await this.write(state);
    }
    return result;
  }
}
