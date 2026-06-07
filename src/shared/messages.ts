/**
 * Typed chrome.runtime message contracts.
 * Every message sent between contexts (service-worker ↔ content ↔ offscreen ↔ panel)
 * must use one of these types so we get compile-time safety across the boundary.
 */

// ─── Intent types ────────────────────────────────────────────────────────────

export type NavigationIntent =
  | { type: "click";        target: string }
  | { type: "scroll";       direction: "up" | "down" | "top" | "bottom"; amount?: number }
  | { type: "focus_next";   role?: AriaRole }
  | { type: "focus_prev";   role?: AriaRole }
  | { type: "read_page" }
  | { type: "read_heading" }
  | { type: "read_selection" }
  | { type: "go_back" }
  | { type: "go_forward" }
  | { type: "follow_link";  label: string }
  | { type: "fill_field";   field: string; value: string }
  | { type: "submit_form" }
  | { type: "stop" }
  | { type: "unknown";      transcript: string };

export type AriaRole =
  | "button" | "link" | "input" | "checkbox" | "radio"
  | "heading" | "landmark" | "listitem" | "menuitem";

// ─── Message payloads ────────────────────────────────────────────────────────

/** Offscreen → SW: raw transcript from Parakeet */
export interface TranscriptMessage {
  kind: "transcript";
  text: string;
  confidence: number;
  isFinal: boolean;
}

/** SW → Content: resolved intent to execute */
export interface IntentMessage {
  kind: "intent";
  intent: NavigationIntent;
}

/** Content → SW: result of executing an intent */
export interface ActionResultMessage {
  kind: "action_result";
  success: boolean;
  feedback: string;        // human-readable, e.g. "Clicked: Sign in"
  intent: NavigationIntent;
}

/** SW → Offscreen: text to synthesise and play */
export interface SpeakMessage {
  kind: "speak";
  text: string;
  priority: "high" | "normal"; // high interrupts current audio
}

/** SW → Offscreen: stop all audio */
export interface StopAudioMessage {
  kind: "stop_audio";
}

/** SW ↔ Offscreen: lifecycle */
export interface SessionMessage {
  kind: "session";
  action: "start" | "stop" | "status";
}

/** Offscreen → SW: VAD / session state update */
export interface SessionStatusMessage {
  kind: "session_status";
  listening: boolean;
  speaking: boolean;
  modelReady: boolean;
  /** Human-readable description of the current loading stage */
  stage?: string;
  /** Loading progress 0–100, only meaningful while modelReady is false */
  progress?: number;
}

/** Any context → Panel: push a log entry */
export interface LogMessage {
  kind: "log";
  level: "info" | "warn" | "error";
  text: string;
  ts: number;
}

/** Content → SW: page metadata after extraction */
export interface PageMetaMessage {
  kind: "page_meta";
  title: string;
  url: string;
  landmarkCount: number;
  headingCount: number;
  interactiveCount: number;
}

/** SW → Content: request detailed page context for LLM */
export interface PageContextRequest {
  kind: "page_context_request";
}

/** Content → SW: detailed page context for LLM */
export interface PageContextResponse {
  kind: "page_context_response";
  title: string;
  url: string;
  content: string;  // human-readable summary of page structure
}

// ─── Union & helpers ──────────────────────────────────────────────────────────

export type VoiceNavMessage =
  | TranscriptMessage
  | IntentMessage
  | ActionResultMessage
  | SpeakMessage
  | StopAudioMessage
  | SessionMessage
  | SessionStatusMessage
  | LogMessage
  | PageMetaMessage
  | PageContextRequest
  | PageContextResponse;

/** Type-safe wrapper around chrome.runtime.sendMessage */
export function sendMessage(msg: VoiceNavMessage): Promise<void> {
  return chrome.runtime.sendMessage(msg);
}

/** Type-safe wrapper to send to a specific tab's content script */
export function sendToTab(tabId: number, msg: VoiceNavMessage): Promise<void> {
  return chrome.tabs.sendMessage(tabId, msg);
}
