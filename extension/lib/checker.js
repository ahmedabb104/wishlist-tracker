// Check one product URL: plain fetch first, then a real background tab if that didn't yield a price.
// Browser specifics (HTML parsing, tab loading) are injected so this logic is testable in Node.

/**
 * @param url product URL
 * @param deps.fetchFn     fetch implementation
 * @param deps.parseHtml   async (html, url) => extractProduct result
 * @param deps.loadInTab   async (url) => rendered HTML string
 * @returns {Promise<{ok:true, price, currency, originalPrice, name, image, available, via} | {ok:false, error}>}
 */
export async function checkUrl(url, { fetchFn, parseHtml, loadInTab }) {
  let fetchNote;
  try {
    const res = await fetchFn(url, { credentials: "include", redirect: "follow", cache: "no-store", signal: AbortSignal.timeout(20000) });
    if (res.status === 404 || res.status === 410) {
      return { ok: true, price: null, available: false, via: "fetch" };
    }
    if (res.ok) {
      const r = await parseHtml(await res.text(), url);
      if (!r.blocked && r.price != null) return { ok: true, ...r, via: "fetch" };
      fetchNote = r.blocked ? "blocked" : "no price";
    } else {
      fetchNote = `HTTP ${res.status}`;
    }
  } catch (e) {
    fetchNote = `error ${e && e.message ? e.message : e}`;
  }

  try {
    const r = await parseHtml(await loadInTab(url), url);
    if (r.blocked) return { ok: false, error: `blocked by the store (fetch: ${fetchNote})` };
    if (r.price == null && r.available === false) return { ok: true, ...r, via: "tab" };
    if (r.price == null) return { ok: false, error: `no price found on the page (fetch: ${fetchNote})` };
    return { ok: true, ...r, via: "tab" };
  } catch (e) {
    return { ok: false, error: `tab: ${e && e.message ? e.message : e} (fetch: ${fetchNote})` };
  }
}
