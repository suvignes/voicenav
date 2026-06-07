/**
 * Side panel — status display, transcript log, and session controls.
 */

import type { VoiceNavMessage, SessionStatusMessage, LogMessage, PageMetaMessage } from "../shared/messages.js";

// ─── DOM refs ─────────────────────────────────────────────────────────────────

const startBtn         = document.getElementById("start-btn")          as HTMLButtonElement;
const stopBtn          = document.getElementById("stop-btn")           as HTMLButtonElement;
const statusDot        = document.getElementById("status-dot")         as HTMLElement;
const statusText       = document.getElementById("status-text")        as HTMLElement;
const logList          = document.getElementById("log-list")           as HTMLElement;
const pageTitle        = document.getElementById("page-title")         as HTMLElement;
const pageMeta         = document.getElementById("page-meta")          as HTMLElement;
const loadProgressWrap = document.getElementById("load-progress-wrap") as HTMLElement;
const loadProgressBar  = document.getElementById("load-progress-bar")  as HTMLElement;
const loadStage        = document.getElementById("load-stage")         as HTMLElement;

// ─── Session state ────────────────────────────────────────────────────────────

let sessionActive = false;

startBtn.addEventListener("click", async () => {
  // Check if mic permission is already granted
  try {
    const perm = await navigator.permissions.query({ name: "microphone" as PermissionName });
    if (perm.state === "granted") {
      startSession();
      return;
    }
  } catch { /* permissions API may not be available — proceed to popup */ }

  // Open a popup window to request mic permission — side panels can't
  // show permission prompts because Chrome doesn't render them there.
  chrome.windows.create({
    url: chrome.runtime.getURL("dist/mic-permission.html"),
    type: "popup",
    width: 420,
    height: 260,
    focused: true,
  });

  // Wait for the popup to report back
  setStatus("loading");
  loadStage.textContent = "Waiting for microphone permission…";
  loadProgressWrap.hidden = false;
  loadProgressBar.style.width = "0%";
});

// Listen for the mic permission result from the popup
chrome.runtime.onMessage.addListener((msg: any) => {
  if (msg.kind !== "mic_permission") return;
  if (msg.granted) {
    startSession();
  } else {
    setStatus("idle");
    appendLog("error", "Microphone permission denied", Date.now());
    updateControls();
  }
});

function startSession() {
  sessionActive = true;
  updateControls();
  chrome.runtime.sendMessage({ kind: "session", action: "start" } satisfies VoiceNavMessage);
}

stopBtn.addEventListener("click", () => {
  sessionActive = false;
  updateControls();
  setStatus("idle");
  chrome.runtime.sendMessage({ kind: "session", action: "stop" } satisfies VoiceNavMessage);
});

function updateControls() {
  startBtn.disabled = sessionActive;
  stopBtn.disabled  = !sessionActive;
}

// ─── Incoming messages ────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg: VoiceNavMessage) => {
  switch (msg.kind) {
    case "session_status": {
      const s = msg as SessionStatusMessage;
      if (s.modelReady) {
        setStatus("listening");
        setProgress(null);
      } else {
        setStatus("loading");
        setProgress(s.progress ?? 0, s.stage ?? "Loading…");
      }
      break;
    }
    case "log": {
      const l = msg as LogMessage;
      appendLog(l.level, l.text, l.ts);
      break;
    }
    case "page_meta": {
      const p = msg as PageMetaMessage;
      pageTitle.textContent = p.title || p.url;
      pageMeta.textContent  =
        `${p.headingCount} headings · ${p.interactiveCount} interactive · ${p.landmarkCount} landmarks`;
      break;
    }
  }
});

// ─── Status indicator ─────────────────────────────────────────────────────────

type Status = "idle" | "loading" | "listening" | "speaking";

function setStatus(s: Status) {
  const labels: Record<Status, string> = {
    idle:      "Idle",
    loading:   "Loading models…",
    listening: "Listening",
    speaking:  "Speaking",
  };
  statusDot.dataset["status"] = s;
  statusText.textContent = labels[s];
  if (s !== "loading") setProgress(null);
}

/** Pass null to hide the bar, or a 0-100 value + label to show it. */
function setProgress(pct: number | null, stage?: string) {
  if (pct === null) {
    loadProgressWrap.hidden = true;
  } else {
    loadProgressWrap.hidden = false;
    loadProgressBar.style.width = `${pct}%`;
    loadStage.textContent = stage ?? "";
  }
}

// ─── Log ──────────────────────────────────────────────────────────────────────

function appendLog(level: "info" | "warn" | "error", text: string, ts: number) {
  const time = new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const row = document.createElement("div");
  row.className = `log-row log-${level}`;
  row.innerHTML = `<span class="log-time">${time}</span><span class="log-text">${text}</span>`;
  logList.prepend(row);

  // Keep at most 50 entries
  while (logList.children.length > 50) logList.lastElementChild?.remove();
}

// ─── Init ─────────────────────────────────────────────────────────────────────

setStatus("idle");
updateControls();

// ─── Settings ─────────────────────────────────────────────────────────────────

const apiUrlInput   = document.getElementById("api-url")           as HTMLInputElement;
const apiModelInput = document.getElementById("api-model")         as HTMLInputElement;
const apiKeyInput   = document.getElementById("api-key")           as HTMLInputElement;
const saveBtn       = document.getElementById("save-settings-btn") as HTMLButtonElement;

// Load saved settings
chrome.storage.sync.get(["llmApiKey", "llmApiUrl", "llmModel"]).then(stored => {
  if (stored.llmApiUrl)  apiUrlInput.value   = stored.llmApiUrl;
  if (stored.llmModel)   apiModelInput.value  = stored.llmModel;
  if (stored.llmApiKey)  apiKeyInput.value    = stored.llmApiKey;
});

saveBtn.addEventListener("click", async () => {
  const updates: Record<string, string> = {};
  if (apiUrlInput.value.trim())   updates.llmApiUrl  = apiUrlInput.value.trim();
  if (apiModelInput.value.trim()) updates.llmModel   = apiModelInput.value.trim();
  if (apiKeyInput.value.trim())   updates.llmApiKey  = apiKeyInput.value.trim();
  await chrome.storage.sync.set(updates);
  appendLog("info", "Settings saved", Date.now());
});

// ─── Active tab tracking ──────────────────────────────────────────────────────

async function updatePageInfo() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      pageTitle.textContent = tab.title || "Untitled";
      const url = tab.url ? new URL(tab.url) : null;
      pageMeta.textContent = url ? url.hostname + url.pathname : "";
    }
  } catch {}
}

// Update on tab switch
chrome.tabs.onActivated.addListener(() => updatePageInfo());

// Update when tab content changes (navigation, title update)
chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.title || changeInfo.url || changeInfo.status === "complete") {
    updatePageInfo();
  }
});

// Initial update
updatePageInfo();
