// Offscreen document: the service worker has no DOMParser, so HTML is parsed here.
import { extractProduct } from "./lib/extract.js";

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen" || msg.type !== "extract") return false;
  try {
    const doc = new DOMParser().parseFromString(msg.html || "", "text/html");
    sendResponse({ result: extractProduct(doc, msg.url) });
  } catch (e) {
    sendResponse({ error: String(e && e.message ? e.message : e) });
  }
  return false;
});
