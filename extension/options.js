const $ = (id) => document.getElementById(id);
const form = $("settings");

function send(type, extra = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ target: "background", type, ...extra }, (res) => {
      if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
      else resolve(res || { ok: false, error: "no answer" });
    });
  });
}

function ago(iso) {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

function row(dl, label, value, cls) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value;
  if (cls) dd.className = cls;
  dl.append(dt, dd);
}

async function refreshStatus() {
  const res = await send("status");
  const box = $("status");
  box.textContent = "";
  if (!res.ok) { box.textContent = res.error; return; }
  const { lastRun, run, shared, log, running, settings } = res.result;
  const dl = document.createElement("dl");
  dl.className = "status";
  row(dl, "This laptop", settings.deviceName);
  row(dl, "Last run here", lastRun ? `${ago(lastRun.at)} · ${lastRun.ok ? "OK" : lastRun.error}` : "never", lastRun && !lastRun.ok ? "bad" : "");
  if (running) row(dl, "Now", "running…");
  if (run) row(dl, "Price check", `in progress, ${run.remaining.length} left`);
  if (shared && !shared.error) {
    row(dl, "Items tracked", String(shared.items));
    row(dl, "Last price check", ago(shared.lastPriceCheckAt));
    if (shared.failing) row(dl, "Can't check", `${shared.failing} item(s)`, "bad");
    if (shared.outbox) row(dl, "Messages waiting", String(shared.outbox));
    const others = Object.entries(shared.checkers || {}).filter(([id]) => id !== settings.deviceId);
    for (const [, c] of others) row(dl, "Other laptop", `${c.name} · seen ${ago(c.lastSeenAt)}`);
  } else if (shared && shared.error) {
    row(dl, "Shared list", shared.error, "bad");
  }
  box.append(dl);
  $("log").textContent = (log || []).slice().reverse().join("\n") || "Nothing yet.";
}

async function loadSettings() {
  const res = await send("getSettings");
  if (!res.ok) return;
  for (const el of form.elements) if (el.name && res.result[el.name] !== undefined) el.value = res.result[el.name];
}

function show(text) {
  const out = $("output");
  out.hidden = false;
  out.textContent = text;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const settings = Object.fromEntries(new FormData(form).entries());
  const res = await send("saveSettings", { settings });
  show(res.ok ? "Saved." : `Error: ${res.error}`);
  await loadSettings();
  refreshStatus();
});

document.addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const action = btn.dataset.action;
  btn.disabled = true;
  const original = btn.textContent;
  btn.textContent = "Working…";
  try {
    if (action === "createGist" || action === "createPageLink") {
      // Save what's typed first so the background sees it.
      await send("saveSettings", { settings: Object.fromEntries(new FormData(form).entries()) });
    }
    const res = await send(action);
    if (!res.ok) { show(`Error: ${res.error}`); return; }
    if (action === "createGist") { form.elements.gistId.value = res.result; show(`Created a secret Gist: ${res.result}`); }
    else if (action === "createPageLink") { $("pageLink").hidden = false; $("pageLinkText").value = res.result; show("Page link ready below."); }
    else if (typeof res.result === "string") show(res.result);
    else show(JSON.stringify(res.result, null, 2));
  } finally {
    btn.disabled = false;
    btn.textContent = original;
    refreshStatus();
  }
});

$("testLinkForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector("button");
  const out = $("testLinkOut");
  btn.disabled = true;
  out.hidden = false;
  out.textContent = "Checking… (up to a minute if it needs a background tab)";
  const res = await send("testLink", { url: e.target.elements.url.value });
  btn.disabled = false;
  out.textContent = res.ok ? JSON.stringify(res.result, null, 2) : `Error: ${res.error}`;
});

$("copyLink").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("pageLinkText").value);
  $("copyLink").textContent = "Copied ✓";
  setTimeout(() => ($("copyLink").textContent = "Copy link"), 2000);
});

loadSettings();
refreshStatus();
setInterval(refreshStatus, 10000);
