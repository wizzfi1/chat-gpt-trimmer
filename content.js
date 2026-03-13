const DEFAULTS = {
  enabled: true,
  keepTurns: 15,
  mode: "placeholder",
  showMarker: true,
  codeHeavyOnly: false,
  saveSnapshots: true,
  autoMode: true,
  maxSnapshotsPerChat: 200,
  maxSnapshotChars: 12000,

  autoRules: {
    low: {
      memoryMB: 400,
      domNodes: 20000,
      keepTurns: 15,
      mode: "placeholder",
      codeHeavyOnly: true
    },
    medium: {
      memoryMB: 800,
      domNodes: 40000,
      keepTurns: 12,
      mode: "placeholder",
      codeHeavyOnly: false
    },
    high: {
      memoryMB: 1200,
      domNodes: 60000,
      keepTurns: 10,
      mode: "delete",
      codeHeavyOnly: false
    },
    critical: {
      keepTurns: 8,
      mode: "delete",
      codeHeavyOnly: false
    }
  }
};

let observer = null;
let intervalId = null;
let scheduled = false;
let trimStats = {
  placeholders: 0,
  deleted: 0,
  snapshots: 0
};

function idle(fn) {
  if ("requestIdleCallback" in window) {
    window.requestIdleCallback(fn, { timeout: 700 });
  } else {
    setTimeout(fn, 50);
  }
}

function getChatKey() {
  return `chat:${location.origin}${location.pathname}`;
}

function getSnapshotKey(chatKey = getChatKey()) {
  return `snapshots:${chatKey}`;
}

function getSettings() {
  return new Promise((resolve) => {
    chrome.storage.sync.get([getChatKey()], (res) => {
      const merged = { ...DEFAULTS, ...(res[getChatKey()] || {}) };

      merged.autoRules = {
        ...DEFAULTS.autoRules,
        ...(res[getChatKey()]?.autoRules || {})
      };

      resolve(merged);
    });
  });
}

function getMain() {
  return document.querySelector("main");
}

function escapeHtml(str) {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function isPlaceholderNode(node) {
  return node?.classList?.contains("cgpt-trimmer-placeholder");
}

function getTurnCandidates() {
  const main = getMain();
  if (!main) return [];

  const raw = Array.from(
    main.querySelectorAll("article, section, [data-message-id], [data-testid*='conversation']")
  );

  const filtered = raw.filter((el) => {
    if (!(el instanceof HTMLElement)) return false;
    if (isPlaceholderNode(el)) return false;

    const text = (el.innerText || el.textContent || "").trim();
    if (text.length < 30) return false;

    const rect = el.getBoundingClientRect();
    if (rect.height < 30) return false;

    return true;
  });

  const unique = [];
  const seen = new Set();

  for (const el of filtered) {
    if (seen.has(el)) continue;
    seen.add(el);
    unique.push(el);
  }

  return unique;
}

function isCodeHeavy(node) {
  const text = (node.innerText || node.textContent || "").trim();
  const codeBlocks = node.querySelectorAll("pre, code").length;
  return codeBlocks > 0 || text.length > 5000;
}

function ensureMarker(parent) {
  let marker = parent.querySelector(":scope > .cgpt-trimmer-marker");
  if (!marker) {
    marker = document.createElement("div");
    marker.className = "cgpt-trimmer-marker";
    marker.style.cssText = [
      "margin:12px auto",
      "padding:8px 12px",
      "max-width:760px",
      "font-size:12px",
      "opacity:.75",
      "border:1px solid rgba(127,127,127,.35)",
      "border-radius:12px",
      "text-align:center"
    ].join(";");
    parent.insertBefore(marker, parent.firstChild);
  }
  return marker;
}

function extractSnapshot(node, index, mode, maxChars) {
  const text = (node.innerText || node.textContent || "").trim().slice(0, maxChars);

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    index,
    mode,
    savedAt: Date.now(),
    text
  };
}

async function appendSnapshots(newItems, maxSnapshotsPerChat) {
  const key = getSnapshotKey();

  return new Promise((resolve) => {
    chrome.storage.local.get([key], (res) => {
      const current = Array.isArray(res[key]) ? res[key] : [];
      const merged = [...current, ...newItems].slice(-maxSnapshotsPerChat);

      chrome.storage.local.set({ [key]: merged }, () => {
        trimStats.snapshots += newItems.length;
        resolve();
      });
    });
  });
}

function makePlaceholderFromSnapshot(snapshot) {
  const wrapper = document.createElement("details");
  wrapper.className = "cgpt-trimmer-placeholder";
  wrapper.style.cssText = [
    "margin:12px auto",
    "max-width:760px",
    "padding:10px 12px",
    "border:1px solid rgba(127,127,127,.25)",
    "border-radius:12px",
    "background:rgba(127,127,127,.06)"
  ].join(";");

  const summary = document.createElement("summary");
  summary.style.cssText = "cursor:pointer;font-size:13px;opacity:.9;";
  summary.textContent = "Older message hidden to reduce memory. Click to view saved lightweight snapshot.";

  const meta = document.createElement("div");
  meta.style.cssText = "font-size:11px;opacity:.7;margin-top:8px;";
  meta.textContent = `Saved snapshot · ${new Date(snapshot.savedAt).toLocaleString()}`;

  const body = document.createElement("pre");
  body.style.cssText = [
    "white-space:pre-wrap",
    "word-break:break-word",
    "font-size:12px",
    "line-height:1.4",
    "margin-top:10px",
    "max-height:280px",
    "overflow:auto"
  ].join(";");
  body.innerHTML = escapeHtml(snapshot.text || "[No snapshot text available]");

  wrapper.appendChild(summary);
  wrapper.appendChild(meta);
  wrapper.appendChild(body);

  return wrapper;
}

function replaceWithPlaceholder(node, snapshot) {
  const placeholder = makePlaceholderFromSnapshot(snapshot);
  node.replaceWith(placeholder);
  trimStats.placeholders += 1;
}

function hardDelete(node) {
  node.remove();
  trimStats.deleted += 1;
}

function getPressureMetrics() {
  const domNodes = document.getElementsByTagName("*").length;

  let usedJSHeapSize = null;
  let memoryMB = null;

  if (performance && performance.memory && performance.memory.usedJSHeapSize) {
    usedJSHeapSize = performance.memory.usedJSHeapSize;
    memoryMB = Math.round(usedJSHeapSize / 1024 / 1024);
  }

  return {
    domNodes,
    usedJSHeapSize,
    memoryMB
  };
}

function chooseAutoStrategy(settings, metrics) {
  const rules = settings.autoRules;
  const memoryMB = metrics.memoryMB ?? 0;
  const domNodes = metrics.domNodes ?? 0;

  if (
    memoryMB >= rules.high.memoryMB ||
    domNodes >= rules.high.domNodes
  ) {
    return {
      source: "auto-high",
      keepTurns: rules.high.keepTurns,
      mode: rules.high.mode,
      codeHeavyOnly: rules.high.codeHeavyOnly
    };
  }

  if (
    memoryMB >= rules.medium.memoryMB ||
    domNodes >= rules.medium.domNodes
  ) {
    return {
      source: "auto-medium",
      keepTurns: rules.medium.keepTurns,
      mode: rules.medium.mode,
      codeHeavyOnly: rules.medium.codeHeavyOnly
    };
  }

  if (
    memoryMB >= rules.low.memoryMB ||
    domNodes >= rules.low.domNodes
  ) {
    return {
      source: "auto-low",
      keepTurns: rules.low.keepTurns,
      mode: rules.low.mode,
      codeHeavyOnly: rules.low.codeHeavyOnly
    };
  }

  return {
    source: "auto-baseline",
    keepTurns: rules.low.keepTurns,
    mode: rules.low.mode,
    codeHeavyOnly: rules.low.codeHeavyOnly
  };
}

function getEffectiveStrategy(settings, metrics) {
  if (!settings.autoMode) {
    return {
      source: "manual",
      keepTurns: settings.keepTurns,
      mode: settings.mode,
      codeHeavyOnly: settings.codeHeavyOnly
    };
  }

  const strategy = chooseAutoStrategy(settings, metrics);

  if (
    settings.autoRules.critical &&
    (
      (metrics.memoryMB !== null && metrics.memoryMB >= settings.autoRules.high.memoryMB * 1.4) ||
      metrics.domNodes >= settings.autoRules.high.domNodes * 1.4
    )
  ) {
    return {
      source: "auto-critical",
      keepTurns: settings.autoRules.critical.keepTurns,
      mode: settings.autoRules.critical.mode,
      codeHeavyOnly: settings.autoRules.critical.codeHeavyOnly
    };
  }

  return strategy;
}

async function trimDom() {
  const settings = await getSettings();
  if (!settings.enabled) {
    return { changed: false, message: "Trimmer disabled for this chat." };
  }

  const metrics = getPressureMetrics();
  const strategy = getEffectiveStrategy(settings, metrics);

  const turns = getTurnCandidates();
  if (turns.length <= strategy.keepTurns) {
    return {
      changed: false,
      message:
        `Nothing to trim. Visible turns: ${turns.length}. ` +
        `Mode: ${strategy.source}. Memory: ${metrics.memoryMB ?? "n/a"}MB. DOM: ${metrics.domNodes}.`
    };
  }

  let candidates = turns.slice(0, turns.length - strategy.keepTurns);

  if (strategy.codeHeavyOnly) {
    candidates = candidates.filter(isCodeHeavy);
  }

  if (!candidates.length) {
    return {
      changed: false,
      message:
        `No eligible older turns matched current trim rule. ` +
        `Mode: ${strategy.source}. Memory: ${metrics.memoryMB ?? "n/a"}MB. DOM: ${metrics.domNodes}.`
    };
  }

  const parent = candidates[0].parentElement;
  if (!parent) {
    return { changed: false, message: "Could not find parent container." };
  }

  let snapshots = [];
  if (settings.saveSnapshots) {
    snapshots = candidates.map((node, idx) =>
      extractSnapshot(node, idx + 1, strategy.mode, settings.maxSnapshotChars)
    );
    await appendSnapshots(snapshots, settings.maxSnapshotsPerChat);
  }

  for (let i = 0; i < candidates.length; i += 1) {
    const node = candidates[i];
    if (!(node instanceof HTMLElement)) continue;

    if (strategy.mode === "delete") {
      hardDelete(node);
    } else {
      const snapshot =
        snapshots[i] || extractSnapshot(node, i + 1, strategy.mode, settings.maxSnapshotChars);
      replaceWithPlaceholder(node, snapshot);
    }
  }

  if (settings.showMarker) {
    const marker = ensureMarker(parent);
    marker.textContent =
      `Trimmed in ${strategy.source}. ` +
      `Keeping last ${strategy.keepTurns} turns live. ` +
      `Code-heavy only: ${strategy.codeHeavyOnly ? "yes" : "no"}. ` +
      `Mode: ${strategy.mode}. ` +
      `Memory: ${metrics.memoryMB ?? "n/a"}MB. DOM: ${metrics.domNodes}. ` +
      `Placeholders: ${trimStats.placeholders}. Deleted: ${trimStats.deleted}. Snapshots: ${trimStats.snapshots}.`;
  }

  return {
    changed: true,
    message:
      `${strategy.source}: ` +
      `${strategy.mode === "delete" ? "Deleted" : "Replaced"} ${candidates.length} older turn(s). ` +
      `Memory: ${metrics.memoryMB ?? "n/a"}MB. DOM: ${metrics.domNodes}.`
  };
}

function scheduleTrim() {
  if (scheduled) return;
  scheduled = true;

  idle(async () => {
    scheduled = false;
    try {
      await trimDom();
    } catch (err) {
      console.error("[ChatGPT Tab Trimmer]", err);
    }
  });
}

function observeMain() {
  const main = getMain();
  if (!main) {
    setTimeout(observeMain, 1000);
    return;
  }

  if (observer) observer.disconnect();
  observer = new MutationObserver(() => {
    scheduleTrim();
  });

  observer.observe(main, {
    childList: true,
    subtree: true
  });

  if (intervalId) clearInterval(intervalId);
  intervalId = setInterval(scheduleTrim, 5000);

  scheduleTrim();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "TRIM_NOW") {
    trimDom().then(sendResponse);
    return true;
  }

  if (msg?.type === "SETTINGS_UPDATED") {
    scheduleTrim();
    sendResponse({ ok: true });
    return;
  }
});

observeMain();