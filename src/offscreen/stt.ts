/**
 * STT wrapper — Whisper Base via Transformers.js (fully offline).
 *
 * Uses onnx-community/whisper-base (~190 MB, 74M params).
 * Significantly more accurate than Moonshine for English command
 * recognition, numbers, and short phrases.
 *
 * Model files are pre-downloaded by `npm run download-models` into
 * models/whisper-base/ and served as web_accessible_resources.
 * No network requests at runtime.
 *
 * Input:  16 kHz mono Float32Array (from the VAD pipeline)
 * Output: { text, confidence }
 */

// ─── Types ────────────────────────────────────────────────────────────────────

export interface TranscriptResult {
  text: string;
  confidence: number;
}

// ─── Module state ─────────────────────────────────────────────────────────────

let transcriber: any = null;
let isLoading = false;

// ─── Initialisation ───────────────────────────────────────────────────────────

export async function initSTT(
  onStage?: (msg: string) => void
): Promise<void> {
  if (transcriber || isLoading) return;
  isLoading = true;

  const t0 = performance.now();

  onStage?.("STT: loading Transformers.js…");
  const { pipeline, env } = await import("@huggingface/transformers");

  // ── Configure for Chrome extension context ─────────────────────────────
  env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL("dist/offscreen/");
  env.backends.onnx.wasm.proxy = false;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = chrome.runtime.getURL("models/");
  env.useBrowserCache = false;

  onStage?.("STT: loading Whisper Base…");
  transcriber = await pipeline(
    "automatic-speech-recognition",
    // Transformers.js appends to localModelPath →
    // chrome-extension://<id>/models/whisper-base/
    "whisper-base",
    {
      dtype: {
        encoder_model: "fp32",
        decoder_model_merged: "q4",
      },
      device: "wasm",
    }
  );

  isLoading = false;
  const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(`[VoiceNav STT] Whisper Base ready in ${elapsed}s`);
}

// ─── Transcription ────────────────────────────────────────────────────────────

export async function transcribe(pcm: Float32Array): Promise<TranscriptResult> {
  if (!transcriber) throw new Error("STT not initialised — call initSTT() first");

  const t0 = performance.now();
  const result = await transcriber(pcm, {
    sampling_rate: 16_000,
    language: "en",
    task: "transcribe",
  });

  const text = (result?.text ?? "").trim();
  const elapsed = (performance.now() - t0).toFixed(0);
  console.log(`[VoiceNav STT] "${text}" (${elapsed} ms)`);

  return {
    text,
    confidence: text.length > 0 ? 0.9 : 0,
  };
}
