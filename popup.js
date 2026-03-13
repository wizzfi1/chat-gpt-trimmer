const DEFAULTS = {
  enabled: true,
  keepTurns: 15,
  mode: "placeholder",
  showMarker: true,
  codeHeavyOnly: false,
  saveSnapshots: true,
  autoMode: true
};

function getChatKeyFromUrl(url) {
  try {
    const u = new URL(url);
    return `chat:${u.origin}${u.pathname}`;
  } catch {
    return "chat:unknown";
  }
}

function getSnapshotKey(chatKey) {
  return `snapshots:${chatKey}`;
}

async function getCurrentTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

function setStatus(text) {
  document.getElementById("status").textContent = text;
}

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

async function loadSettings() {
  const tab = await getCurrentTab();
  const chatKey = getChatKeyFromUrl(tab.url);

  chrome.storage.sync.get([chatKey], (res) => {
    const settings = { ...DEFAULTS, ...(res[chatKey] || {}) };
    document.getElementById("enabled").checked = settings.enabled;
    document.getElementById("keepTurns").value = settings.keepTurns;
    document.getElementById("mode").value = settings.mode;
    document.getElementById("showMarker").checked = settings.showMarker;
    document.getElementById("codeHeavyOnly").checked = settings.codeHeavyOnly;
    document.getElementById("saveSnapshots").checked = settings.saveSnapshots;
    document.getElementById("autoMode").checked = settings.autoMode;
  });
}

async function saveSettings() {
  const tab = await getCurrentTab();
  const chatKey = getChatKeyFromUrl(tab.url);

  const settings = {
    enabled: document.getElementById("enabled").checked,
    keepTurns: Number(document.getElementById("keepTurns").value),
    mode: document.getElementById("mode").value,
    showMarker: document.getElementById("showMarker").checked,
    codeHeavyOnly: document.getElementById("codeHeavyOnly").checked,
    saveSnapshots: document.getElementById("saveSnapshots").checked,
    autoMode: document.getElementById("autoMode").checked
  };

  chrome.storage.sync.set({ [chatKey]: settings }, async () => {
    setStatus("Saved.");
    if (tab.id) {
      await chrome.tabs.sendMessage(tab.id, { type: "SETTINGS_UPDATED" }).catch(() => {});
    }
  });
}

async function trimNow() {
  const tab = await getCurrentTab();
  if (!tab.id) return;

  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: "TRIM_NOW" });
    setStatus(res?.message || "Trim requested.");
    await loadSnapshots();
  } catch {
    setStatus("Could not reach page. Refresh the chat tab first.");
  }
}

async function loadSnapshots() {
  const tab = await getCurrentTab();
  const chatKey = getChatKeyFromUrl(tab.url);
  const snapshotKey = getSnapshotKey(chatKey);

  chrome.storage.local.get([snapshotKey], (res) => {
    const items = Array.isArray(res[snapshotKey]) ? res[snapshotKey] : [];
    document.getElementById("snapshotCount").textContent = String(items.length);

    const container = document.getElementById("snapshots");
    container.innerHTML = "";

    if (!items.length) {
      container.innerHTML = `<div class="snapshot"><div class="snapshot-body">No saved snapshots for this chat yet.</div></div>`;
      return;
    }

    const sorted = [...items].sort((a, b) => b.savedAt - a.savedAt);

    for (const item of sorted) {
      const card = document.createElement("div");
      card.className = "snapshot";

      const head = document.createElement("div");
      head.className = "snapshot-head";

      const meta = document.createElement("div");
      meta.textContent = `${formatTime(item.savedAt)} · ${item.mode} · #${item.index}`;

      const copyBtn = document.createElement("button");
      copyBtn.className = "small-btn";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", async () => {
        await navigator.clipboard.writeText(item.text || "");
        setStatus("Snapshot copied.");
      });

      head.appendChild(meta);
      head.appendChild(copyBtn);

      const body = document.createElement("div");
      body.className = "snapshot-body";
      body.textContent = item.text || "[Empty snapshot]";

      card.appendChild(head);
      card.appendChild(body);
      container.appendChild(card);
    }
  });
}

async function clearSnapshots() {
  const tab = await getCurrentTab();
  const chatKey = getChatKeyFromUrl(tab.url);
  const snapshotKey = getSnapshotKey(chatKey);

  chrome.storage.local.remove([snapshotKey], async () => {
    setStatus("Snapshots cleared for this chat.");
    await loadSnapshots();
  });
}

document.getElementById("saveBtn").addEventListener("click", saveSettings);
document.getElementById("trimNowBtn").addEventListener("click", trimNow);
document.getElementById("refreshSnapshotsBtn").addEventListener("click", loadSnapshots);
document.getElementById("clearSnapshotsBtn").addEventListener("click", clearSnapshots);

(async function init() {
  await loadSettings();
  await loadSnapshots();
})();