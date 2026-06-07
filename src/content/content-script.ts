/**
 * Content script — injected into every page.
 *
 * Responsibilities:
 *  - Listen for IntentMessages from the service worker
 *  - Execute intents via dom-actor and send ActionResultMessages back
 *  - Detect SPA navigation via page-observer and announce new pages
 *  - Send initial page metadata on load
 */

import { executeIntent } from "./dom-actor.js";
import { describePage, extractPage } from "./dom-extractor.js";
import { clearHighlight } from "./focus-manager.js";
import type { VoiceNavMessage, IntentMessage } from "../shared/messages.js";

// ─── Message handler ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener(
  (msg: VoiceNavMessage, _sender, sendResponse) => {
    if (msg.kind === "intent") {
      const { intent } = msg as IntentMessage;
      executeIntent(intent).then(result => {
        chrome.runtime.sendMessage({
          kind: "action_result",
          success: result.success,
          feedback: result.feedback,
          intent,
        } satisfies VoiceNavMessage);
        sendResponse({ ok: true });
      });
      return true; // keep channel open for async
    }

    if (msg.kind === "page_context_request") {
      // Build a detailed text summary of the page for the LLM
      const segments = extractPage();
      const parts: string[] = [];

      parts.push(`Page title: ${document.title || "untitled"}`);
      parts.push(`URL: ${location.href}`);

      const headings = segments.filter(s => s.role === "heading");
      if (headings.length > 0) {
        parts.push(`Headings: ${headings.map(h => h.text).join(", ")}`);
      }

      const links = segments.filter(s => s.role === "link").slice(0, 20);
      if (links.length > 0) {
        parts.push(`Links: ${links.map(l => l.text).join(", ")}`);
      }

      const buttons = segments.filter(s => s.role === "button").slice(0, 15);
      if (buttons.length > 0) {
        parts.push(`Buttons: ${buttons.map(b => b.text).join(", ")}`);
      }

      const inputs = segments.filter(s =>
        ["textbox", "checkbox", "radio", "listbox"].includes(s.role)
      ).slice(0, 10);
      if (inputs.length > 0) {
        parts.push(`Form fields: ${inputs.map(i => i.text || i.role).join(", ")}`);
      }

      // Include some body text for context (first 500 chars)
      const bodyText = segments
        .filter(s => s.role === "generic" || s.role === "listitem")
        .map(s => s.text)
        .join(" ")
        .slice(0, 500);
      if (bodyText) {
        parts.push(`Page text: ${bodyText}`);
      }

      sendResponse({
        kind: "page_context_response",
        title: document.title,
        url: location.href,
        content: parts.join("\n"),
      });
      return;
    }
  }
);

// ─── Page metadata ────────────────────────────────────────────────────────────

function sendPageMeta() {
  const segments = extractPage();
  const headings  = segments.filter(s => s.role === "heading").length;
  const landmarks = segments.filter(s =>
    ["navigation", "main", "banner", "contentinfo", "complementary"].includes(s.role)
  ).length;
  const interactive = segments.filter(s =>
    ["button", "link", "textbox", "checkbox", "radio", "listbox"].includes(s.role)
  ).length;

  chrome.runtime.sendMessage({
    kind: "page_meta",
    title: document.title,
    url: location.href,
    headingCount: headings,
    landmarkCount: landmarks,
    interactiveCount: interactive,
  } satisfies VoiceNavMessage);
}

// ─── SPA navigation detection ─────────────────────────────────────────────────

let lastUrl = location.href;

const observer = new MutationObserver(() => {
  if (location.href !== lastUrl) {
    lastUrl = location.href;
    clearHighlight();
    // Give the SPA a moment to render before reading the new page
    setTimeout(() => {
      sendPageMeta();
      // Announce the new page via TTS
      chrome.runtime.sendMessage({
        kind: "speak",
        text: describePage(),
        priority: "high",
      } satisfies VoiceNavMessage);
    }, 600);
  }
});

observer.observe(document.body, { subtree: true, childList: true });

// ─── Initial load ─────────────────────────────────────────────────────────────

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", sendPageMeta);
} else {
  sendPageMeta();
}
