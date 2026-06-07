/**
 * Service worker — message bus + LLM integration for VoiceNav.
 *
 * When the intent parser returns "unknown", the service worker:
 * 1. Requests page context from the content script
 * 2. Calls an OpenAI-compatible LLM API with context + user query
 * 3. Sends the response to Kokoro TTS
 */

import type {
  VoiceNavMessage,
  ActionResultMessage,
  TranscriptMessage,
  SessionStatusMessage,
  PageContextResponse,
} from "../shared/messages.js";
import { parseIntent } from "../intent/intent-parser.js";
import { getLLMSettings, LLM_CONFIG } from "../shared/config.js";

// ─── State ───────────────────────────────────────────────────────────────────

let activeTabId: number | null = null;
let offscreenReady = false;
let lastLLMCallTime = 0;
const LLM_COOLDOWN_MS = 3000; // min 3 seconds between LLM calls

// ─── Offscreen document ───────────────────────────────────────────────────────

const OFFSCREEN_URL = chrome.runtime.getURL("dist/offscreen/offscreen.html");

async function ensureOffscreen(): Promise<void> {
  try {
    if (typeof chrome.offscreen?.hasDocument === "function") {
      const existing = await chrome.offscreen.hasDocument();
      if (existing) {
        console.log("[VoiceNav SW] offscreen doc already exists");
        return;
      }
    }
  } catch (err) {
    console.warn("[VoiceNav SW] hasDocument check failed:", err);
  }

  try {
    console.log("[VoiceNav SW] creating offscreen document…");
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: [
        chrome.offscreen.Reason.USER_MEDIA,
        chrome.offscreen.Reason.AUDIO_PLAYBACK,
      ],
      justification: "Capture microphone audio and play TTS output",
    });
    console.log("[VoiceNav SW] offscreen document created");
  } catch (err) {
    console.error("[VoiceNav SW] failed to create offscreen document:", err);
    throw err;
  }
}

async function closeOffscreen(): Promise<void> {
  try {
    if (typeof chrome.offscreen?.hasDocument === "function") {
      if (await chrome.offscreen.hasDocument()) {
        await chrome.offscreen.closeDocument();
        console.log("[VoiceNav SW] offscreen document closed");
      }
    }
  } catch (err) {
    console.warn("[VoiceNav SW] closeDocument error:", err);
  }
  offscreenReady = false;
}

async function sendToOffscreen(msg: VoiceNavMessage, retries = 5): Promise<void> {
  for (let i = 0; i < retries; i++) {
    try {
      await chrome.runtime.sendMessage(msg);
      return;
    } catch (err) {
      if (i < retries - 1) {
        console.log(`[VoiceNav SW] offscreen not ready, retry ${i + 1}/${retries}…`);
        await new Promise(r => setTimeout(r, 500));
      } else {
        console.error("[VoiceNav SW] failed to reach offscreen after retries:", err);
      }
    }
  }
}

// ─── LLM integration ─────────────────────────────────────────────────────────

/** Strip markdown, formatting artifacts, and other non-speech content */
function cleanForTTS(text: string): string {
  return text
    // Remove markdown bold/italic: **text** → text, *text* → text
    .replace(/\*{1,3}([^*]+)\*{1,3}/g, "$1")
    // Remove markdown headers: ## Heading → Heading
    .replace(/^#{1,6}\s*/gm, "")
    // Remove markdown bullet points: - item → item
    .replace(/^[\s]*[-*•]\s*/gm, "")
    // Remove markdown links: [text](url) → text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    // Remove backticks: `code` → code
    .replace(/`([^`]+)`/g, "$1")
    // Remove parenthetical formatting notes: (Plain text, no markdown):
    .replace(/\((?:plain text|no markdown|formatting)[^)]*\):?\s*/gi, "")
    // Remove stray colons at start of response
    .replace(/^\s*:\s*/, "")
    // Collapse multiple spaces/newlines
    .replace(/\s+/g, " ")
    .trim();
}

async function handleUnknownIntent(transcript: string): Promise<void> {
  // ── Guard: skip short fragments (likely background noise) ──
  const wordCount = transcript.trim().split(/\s+/).length;
  if (wordCount < 3) {
    console.log(`[VoiceNav SW] skipping short transcript (${wordCount} words): "${transcript}"`);
    sendLog("warn", `Skipped (too short): "${transcript}"`);
    return;
  }

  // ── Guard: rate limit — don't spam the LLM ──
  const now = Date.now();
  if (now - lastLLMCallTime < LLM_COOLDOWN_MS) {
    console.log("[VoiceNav SW] LLM rate-limited, skipping");
    sendLog("warn", `Rate-limited, skipping: "${transcript}"`);
    return;
  }

  const { apiKey, apiUrl, model } = await getLLMSettings();

  if (!apiKey) {
    sendLog("warn", "No API key set — enter one in the settings below the Activity log");
    try {
      await chrome.runtime.sendMessage({
        kind: "speak",
        text: "I need an API key to answer questions. Please add one in the side panel settings.",
        priority: "high",
      });
    } catch {}
    return;
  }

  // ── Quick audio acknowledgement ──
  try {
    await chrome.runtime.sendMessage({ kind: "play_tone" });
  } catch {}

  // ── Re-query the active tab ──
  const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = currentTab?.id;
  if (!tabId) {
    sendLog("warn", "No active tab found");
    return;
  }
  activeTabId = tabId;

  // Ensure content script is injected
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["dist/content/content-script.js"],
    });
  } catch {}

  // 1. Get page context
  sendLog("info", "Analyzing page…");
  let pageContext: PageContextResponse;
  try {
    pageContext = await chrome.tabs.sendMessage(tabId, {
      kind: "page_context_request",
    });
    if (!pageContext?.content) throw new Error("empty response");
  } catch (err) {
    console.error("[VoiceNav SW] failed to get page context:", err);
    sendLog("error", "Could not read page — is VoiceNav enabled on this tab? Try reloading.");
    return;
  }

  // 2. Stream the LLM response → TTS in real time
  lastLLMCallTime = Date.now();
  sendLog("info", "Thinking…");

  try {
    const response = await fetch(apiUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: LLM_CONFIG.systemPrompt },
          {
            role: "user",
            content: `Page context:\n${pageContext.content}\n\nUser's question: "${transcript}"`,
          },
        ],
        max_tokens: LLM_CONFIG.maxTokens,
        temperature: 0,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error("[VoiceNav SW] LLM API error:", response.status, errText);
      sendLog("error", `LLM API error (${response.status})`);
      return;
    }

    const data = await response.json();
    const rawAnswer = data.choices?.[0]?.message?.content?.trim();
    const finishReason = data.choices?.[0]?.finish_reason ?? "unknown";

    console.log(`[VoiceNav SW] LLM finish_reason: ${finishReason}, raw: ${rawAnswer?.slice(0, 300)}`);

    if (!rawAnswer) {
      sendLog("warn", "LLM returned empty response");
      return;
    }

    // Parse the structured JSON response
    let llmAction: {
      action: string;
      params?: { target?: string; field?: string; value?: string };
      speech?: string;
    };

    try {
      // Strip markdown code fences if the model wraps JSON in ```json...```
      const jsonStr = rawAnswer.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
      llmAction = JSON.parse(jsonStr);
    } catch {
      // Model didn't return valid JSON — treat the whole response as speech
      console.warn("[VoiceNav SW] LLM returned non-JSON, treating as speech");
      const cleaned = cleanForTTS(rawAnswer);
      sendLog("info", `Assistant: "${cleaned}"`);
      try {
        await chrome.runtime.sendMessage({ kind: "speak", text: cleaned, priority: "normal" });
      } catch {}
      return;
    }

    const action = llmAction.action ?? "none";
    const speech = cleanForTTS(llmAction.speech ?? "");
    const params = llmAction.params ?? {};

    console.log(`[VoiceNav SW] LLM action: ${action}, params:`, params);
    sendLog("info", `Action: ${action}${params.target ? ` → ${params.target}` : ""}${params.field ? ` → ${params.field}` : ""}`);
    if (speech) sendLog("info", `Assistant: "${speech}"`);

    // Execute the action
    const [currentTab2] = await chrome.tabs.query({ active: true, currentWindow: true });
    const execTabId = currentTab2?.id ?? activeTabId;

    if (execTabId && action !== "none" && action !== "describe" && action !== "read_page") {
      // Map LLM action to NavigationIntent and send to content script
      let intent: any = null;

      switch (action) {
        case "scroll_down":  intent = { type: "scroll", direction: "down" }; break;
        case "scroll_up":    intent = { type: "scroll", direction: "up" }; break;
        case "go_back":      intent = { type: "go_back" }; break;
        case "go_forward":   intent = { type: "go_forward" }; break;
        case "click":
          if (params.target) intent = { type: "click", target: params.target };
          break;
        case "fill_field":
          if (params.field) intent = { type: "fill_field", field: params.field, value: params.value ?? "" };
          break;
        case "next_field":   intent = { type: "focus_next", role: "input" }; break;
        case "prev_field":   intent = { type: "focus_prev", role: "input" }; break;
        case "submit_form":  intent = { type: "submit_form" }; break;
      }

      if (intent) {
        try {
          await chrome.tabs.sendMessage(execTabId, { kind: "intent", intent });
        } catch (err) {
          console.warn("[VoiceNav SW] failed to send LLM action to tab:", err);
        }
      }
    }

    // Speak the response
    if (speech) {
      try {
        await chrome.runtime.sendMessage({ kind: "speak", text: speech, priority: "normal" });
      } catch {}
    }
  } catch (err) {
    console.error("[VoiceNav SW] LLM call failed:", err);
    sendLog("error", `LLM error: ${(err as Error).message}`);
  }
}

function sendLog(level: "info" | "warn" | "error", text: string) {
  chrome.runtime.sendMessage({
    kind: "log",
    level,
    text,
    ts: Date.now(),
  }).catch(() => {});
}

// ─── Action button → open side panel ─────────────────────────────────────────

chrome.action.onClicked.addListener(async (tab) => {
  await chrome.sidePanel.open({ tabId: tab.id! });
});

// ─── Message routing ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener(
  (msg: VoiceNavMessage, sender, sendResponse) => {
    handleMessage(msg, sender).then(sendResponse).catch(err => {
      console.error("[VoiceNav SW] message handler error:", err);
    });
    return true;
  }
);

async function handleMessage(
  msg: VoiceNavMessage,
  sender: chrome.runtime.MessageSender
): Promise<void> {
  switch (msg.kind) {

    case "session": {
      if (msg.action === "start") {
        console.log("[VoiceNav SW] session start requested");
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        activeTabId = tab?.id ?? null;
        await ensureOffscreen();
        await sendToOffscreen({ kind: "session", action: "start" });
      } else if (msg.action === "stop") {
        console.log("[VoiceNav SW] session stop requested");
        try { await chrome.runtime.sendMessage({ kind: "stop_audio" }); } catch {}
        try { await chrome.runtime.sendMessage({ kind: "session", action: "stop" }); } catch {}
        // Don't close the offscreen doc — models stay cached in memory
        // for instant restart on next "Start"
        activeTabId = null;
      }
      break;
    }

    case "transcript": {
      const t = msg as TranscriptMessage;
      if (!t.isFinal) break;

      console.log(`[VoiceNav SW] transcript: "${t.text}"`);

      const intent = parseIntent(t.text);
      console.log(`[VoiceNav SW] intent:`, intent);

      if (intent.type === "unknown") {
        // Not a navigation command — ask the LLM
        handleUnknownIntent(t.text).catch(err => {
          console.error("[VoiceNav SW] LLM handler error:", err);
        });
      } else {
        // Known navigation command — execute immediately (no echo).
        // The action_result confirmation will be spoken instead.
        sendLog("info", `Command: ${intent.type} (from "${t.text}")`);

        // Re-query active tab
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const tabId = tab?.id;
        if (tabId) {
          activeTabId = tabId;
          try {
            await chrome.tabs.sendMessage(tabId, { kind: "intent", intent });
          } catch (err) {
            console.warn("[VoiceNav SW] failed to send intent to tab:", err);
          }
        }
      }
      break;
    }

    case "action_result": {
      const r = msg as ActionResultMessage;
      try {
        await chrome.runtime.sendMessage({
          kind: "speak",
          text: r.feedback,
          priority: "high",
        });
      } catch {}
      sendLog(r.success ? "info" : "warn", r.feedback);
      break;
    }

    case "session_status": {
      const s = msg as SessionStatusMessage;
      offscreenReady = s.modelReady;
      break;
    }

    default:
      break;
  }
}

// ─── Tab change ──────────────────────────────────────────────────────────────

chrome.tabs.onActivated.addListener(({ tabId }) => {
  if (activeTabId !== null && tabId !== activeTabId) {
    chrome.runtime.sendMessage({ kind: "stop_audio" }).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === activeTabId) {
    closeOffscreen();
    activeTabId = null;
  }
});
