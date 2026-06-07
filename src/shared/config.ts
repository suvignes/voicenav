/**
 * Central configuration. Override values via chrome.storage.sync
 * so users can persist preferences across devices.
 */

export const MODEL_PATHS = {
  /** Silero VAD — speech/silence detector */
  vad: chrome.runtime.getURL("models/silero-vad.onnx"),
} as const;

export const VAD_CONFIG = {
  /** Sample rate expected by Silero VAD */
  sampleRate: 16_000,
  /** Frame size in samples (30 ms @ 16 kHz) */
  frameSamples: 512,
  /** Probability threshold above which a frame is "speech" */
  speechThreshold: 0.5,
  /** Consecutive silent frames before end-of-utterance is declared */
  silenceFramesToEnd: 25,       // ~800 ms — allows natural pauses
  /** Consecutive speech frames before STT is triggered */
  speechFramesToStart: 3,       // ~90 ms
  /** Pre-buffer: number of frames kept before speech_start to capture
   *  the beginning of the word that triggered detection */
  preBufferFrames: 10,          // ~320 ms
  /** Minimum utterance duration in samples — shorter is discarded */
  minUtteranceSamples: 12_800,  // 800 ms @ 16 kHz
} as const;

export const TTS_CONFIG = {
  /** Default voice ID from the Kokoro voice pack */
  defaultVoice: "af_heart",
  /** Speech rate multiplier (1.0 = normal) */
  speakingRate: 1.1,
  /** Chunk size in tokens — smaller = lower first-chunk latency */
  chunkTokens: 50,
  /** Sample rate of Kokoro output */
  sampleRate: 24_000,
} as const;

export const INTENT_CONFIG = {
  /** Minimum confidence from STT to attempt intent parsing */
  minTranscriptConfidence: 0.6,
} as const;

export const LLM_CONFIG = {
  /** OpenAI-compatible API endpoint */
  defaultApiUrl: "https://api.openai.com/v1/chat/completions",
  /** Model to use */
  defaultModel: "gpt-4o-mini",
  /** Max tokens */
  maxTokens: 1024,
  /** System prompt — enforces structured action schema */
  systemPrompt: `You are VoiceNav, a voice assistant for blind users navigating the web. You receive page structure and a spoken request (may have transcription errors — infer intent).

Respond with valid JSON only. No markdown, no text outside the JSON.

IMPORTANT — STT ERROR HANDLING:
The user's speech is transcribed by an imperfect model. Common errors:
- "subscribe" often means "describe"
- "scrape" often means "describe"  
- "hold down" often means "scroll down"
When the transcript is ambiguous between a description request and a click action, ALWAYS prefer describe. Only use click when the user clearly names a specific button or link.

SCHEMA:
{
  "action": "scroll_down" | "scroll_up" | "click" | "fill_field" | "describe" | "next_field" | "prev_field" | "submit_form" | "read_page" | "go_back" | "go_forward" | "none",
  "params": { "target": "element label", "field": "field label", "value": "text to enter" },
  "speech": "Concise spoken response (plain English, no formatting)"
}

ACTIONS:
- scroll_down/scroll_up: Speech "Scrolling down/up."
- click: params.target = exact label from page context. Speech "Clicking [label]."
- fill_field: params.field = field label, params.value = text. Speech "Filling [field] with [value]."
- describe: Keep every sentence under 15 words. Start with page type in under 10 words. Then list key elements in separate short sentences. User can ask follow-up questions to drill deeper.
- next_field/prev_field: Speech "Moving to [field name]."
- submit_form: Speech "Submitting the form."
- none: Speech = ask for clarification.

FORM HANDLING — guide step by step:
1. Describe all fields in order: "This form has 3 fields: Name, Email, and Message."
2. Tell how to fill each: "To fill the first field, say: fill Name with your name"
3. Report field types (text, dropdown, checkbox, radio) and options/choices if any.
4. Report current values and required/optional status.
5. After all fields, suggest: "To submit, say: submit form"

SCREEN READER PARITY:
- Identify ALL interactive elements with their roles and states (checked, disabled, expanded, required).
- For tables, describe rows x columns and headers.
- Reference elements by visible label so user can say "click [label]".`,
} as const;

/** Get stored LLM settings */
export async function getLLMSettings(): Promise<{
  apiKey: string | null;
  apiUrl: string;
  model: string;
}> {
  const stored = await chrome.storage.sync.get(["llmApiKey", "llmApiUrl", "llmModel"]);
  return {
    apiKey: stored.llmApiKey ?? null,
    apiUrl: stored.llmApiUrl ?? LLM_CONFIG.defaultApiUrl,
    model: stored.llmModel ?? LLM_CONFIG.defaultModel,
  };
}

/** Store LLM settings */
export async function setLLMSettings(settings: {
  apiKey?: string;
  apiUrl?: string;
  model?: string;
}): Promise<void> {
  const updates: Record<string, string> = {};
  if (settings.apiKey !== undefined) updates.llmApiKey = settings.apiKey;
  if (settings.apiUrl !== undefined) updates.llmApiUrl = settings.apiUrl;
  if (settings.model !== undefined)  updates.llmModel = settings.model;
  await chrome.storage.sync.set(updates);
}
