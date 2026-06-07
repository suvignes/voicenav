/**
 * TTS wrapper — Kokoro 82M via kokoro-js (fully offline).
 *
 * kokoro-js handles phonemisation, tokenisation, model loading, and
 * inference — replacing our manual ONNX wrapper + placeholder phonemiser.
 * It uses @huggingface/transformers internally (same as Moonshine STT).
 *
 * Model files are pre-downloaded by `npm run download-models` into
 * models/Kokoro-82M-ONNX/ and served as web_accessible_resources.
 */

import { TTS_CONFIG } from "../shared/config.js";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface TTSChunk {
  pcm: Float32Array;   // 24 kHz mono
  sampleRate: number;
}

// ─── Module state ─────────────────────────────────────────────────────────────

let tts: any = null;
let isLoading = false;

// ─── Initialisation ───────────────────────────────────────────────────────────

export async function initTTS(
  onStage?: (msg: string) => void
): Promise<void> {
  if (tts || isLoading) return;
  isLoading = true;

  const t0 = performance.now();

  // Configure Transformers.js env BEFORE kokoro-js loads its model.
  // kokoro-js uses @huggingface/transformers internally — same module
  // instance as our STT, so env settings carry over, but set them
  // explicitly in case TTS inits before STT.
  onStage?.("TTS: configuring…");
  const { env } = await import("@huggingface/transformers");
  env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL("dist/offscreen/");
  env.backends.onnx.wasm.proxy = false;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = chrome.runtime.getURL("models/");
  env.useBrowserCache = false;

  onStage?.("TTS: loading Kokoro…");
  const { KokoroTTS } = await import("kokoro-js");
  tts = await KokoroTTS.from_pretrained("Kokoro-82M-v1.0-ONNX", {
    dtype: "q8",
    device: "wasm",
  });

  isLoading = false;
  const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
  const voices = tts.list_voices?.() ?? [];
  console.log(`[VoiceNav TTS] Kokoro ready in ${elapsed}s`);
  console.log(`[VoiceNav TTS] available voices:`, voices);
  // Log to panel so user can verify the voice loaded
  chrome.runtime.sendMessage({
    kind: "log", level: "info",
    text: `TTS ready (${elapsed}s). Voices: ${Array.isArray(voices) ? voices.join(", ") : voices}`,
    ts: Date.now(),
  }).catch(() => {});
}

// ─── Text chunking ────────────────────────────────────────────────────────────

/**
 * Split text into sentences for TTS. Each chunk is a complete sentence
 * so pauses between chunks fall at natural boundaries (periods, ! , ?).
 * No splitting at commas or conjunctions — those create unnatural breaks.
 */
function chunkForTTS(text: string): string[] {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(Boolean);

  if (sentences.length === 0 && text.trim()) {
    sentences.push(text.trim());
  }

  return sentences;
}

// ─── Synthesis ────────────────────────────────────────────────────────────────

/**
 * Synthesise `text` and yield PCM chunks.
 * Text is split into small chunks for faster streaming.
 */
export async function* synthesise(
  text: string,
  voice = TTS_CONFIG.defaultVoice,
  _speakingRate = TTS_CONFIG.speakingRate
): AsyncGenerator<TTSChunk> {
  if (!tts) throw new Error("TTS not initialised — call initTTS() first");

  const chunks = chunkForTTS(text);
  console.log(`[VoiceNav TTS] ${chunks.length} chunks from ${text.length} chars`);

  for (const chunk of chunks) {
    try {
      const t0 = performance.now();
      const result = await tts.generate(chunk, { voice });
      const elapsed = (performance.now() - t0).toFixed(0);
      console.log(`[VoiceNav TTS] "${chunk.slice(0, 50)}…" → ${result.audio.length} samples (${elapsed} ms)`);

      yield {
        pcm: result.audio,
        sampleRate: result.sampling_rate,
      };
    } catch (err) {
      console.error(`[VoiceNav TTS] synthesis failed for "${chunk}":`, err);
      chrome.runtime.sendMessage({
        kind: "log", level: "error",
        text: `TTS error: ${(err as Error).message}`,
        ts: Date.now(),
      }).catch(() => {});
    }
  }
}
