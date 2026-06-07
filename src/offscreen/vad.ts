/**
 * Silero VAD wrapper — onnx-community/silero-vad interface.
 *
 * This model (model.onnx from onnx-community/silero-vad) uses a merged
 * state tensor instead of separate h/c tensors:
 *
 *   Inputs:  input  [1, 512]      — PCM frame @ 16 kHz
 *            sr     [1]           — sample rate (int64)
 *            state  [2, 1, 128]   — LSTM state (h and c concatenated)
 *   Outputs: output [1, 1]        — speech probability
 *            stateN [2, 1, 128]   — updated LSTM state
 */

import * as ort from "onnxruntime-web";
import { MODEL_PATHS, VAD_CONFIG } from "../shared/config.js";

// ─── Module state ─────────────────────────────────────────────────────────────

let session: ort.InferenceSession | null = null;

// Merged LSTM state tensor [2, 1, 128]
let state = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);

export async function initVAD(
  onStage?: (msg: string) => void
): Promise<void> {
  if (session) return;

  // ── Step 1: fetch ──────────────────────────────────────────────────────────
  onStage?.("VAD: fetching model…");
  const t0 = performance.now();
  console.log(`[VoiceNav VAD] fetching from: ${MODEL_PATHS.vad}`);
  const modelResp = await fetch(MODEL_PATHS.vad);
  if (!modelResp.ok) {
    throw new Error(
      `VAD model fetch failed (${modelResp.status}). ` +
      `Run: bash scripts/download-models.sh`
    );
  }
  const modelBytes = await modelResp.arrayBuffer();
  const sizeKB = (modelBytes.byteLength / 1024).toFixed(0);
  console.log(`[VoiceNav VAD] fetch: ${(performance.now() - t0).toFixed(0)} ms  (${sizeKB} KB)`);
  if (modelBytes.byteLength < 100_000) {
    throw new Error(`VAD model is only ${sizeKB} KB — expected ~2200 KB. Re-run download-models.sh`);
  }

  // ── Step 2: compile ────────────────────────────────────────────────────────
  onStage?.("VAD: compiling model…");
  const t1 = performance.now();
  session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "disabled",
  });
  console.log(`[VoiceNav VAD] compile: ${(performance.now() - t1).toFixed(0)} ms`);

  // Log actual input/output names so mismatches are immediately visible
  const inputNames  = session.inputNames;
  const outputNames = session.outputNames;
  const inputTypes = session.inputNames.map(n => session.inputMetadata?.[n]?.type ?? "?");
  console.log("[VoiceNav VAD] inputs:", inputNames, "types:", inputTypes, "outputs:", outputNames);

  // ── Step 3: warm-up ────────────────────────────────────────────────────────
  onStage?.("VAD: warming up…");
  const t2 = performance.now();
  const dummyFeeds = makeFeed(new Float32Array(VAD_CONFIG.frameSamples),
                              new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]));
  await session.run(dummyFeeds);
  console.log(`[VoiceNav VAD] warmup: ${(performance.now() - t2).toFixed(0)} ms`);
  console.log(`[VoiceNav VAD] ready — total: ${(performance.now() - t0).toFixed(0)} ms`);
}

export function resetVADState(): void {
  state = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);
}

// Build the feed dict by matching known tensor names, not by position.
// The onnx-community/silero-vad model uses: input, sr, state
function makeFeed(
  frame: Float32Array,
  stateIn: ort.Tensor
): Record<string, ort.Tensor> {
  const inputTensor = new ort.Tensor("float32", frame, [1, VAD_CONFIG.frameSamples]);
  const srTensor    = new ort.Tensor("int64", BigInt64Array.from([BigInt(VAD_CONFIG.sampleRate)]), [1]);

  const names = session?.inputNames ?? ["input", "sr", "state"];
  const feed: Record<string, ort.Tensor> = {};
  for (const name of names) {
    if (name.includes("state") || name === "h" || name === "c")  feed[name] = stateIn;
    else if (name === "sr" || name.includes("rate"))              feed[name] = srTensor;
    else                                                         feed[name] = inputTensor;
  }
  return feed;
}

/**
 * Score a single 512-sample frame.
 * Returns speech probability in [0, 1].
 */
export async function scoreFrame(frame: Float32Array): Promise<number> {
  if (!session) throw new Error("VAD not initialised — call initVAD() first");
  if (frame.length !== VAD_CONFIG.frameSamples) {
    throw new Error(`VAD expects ${VAD_CONFIG.frameSamples} samples, got ${frame.length}`);
  }

  const out = await session.run(makeFeed(frame, state));

  // Update state — output name is "stateN" in onnx-community model
  const [, stateOutName] = session.outputNames;
  state = out[stateOutName] ?? out.stateN ?? out.hn;

  // Output probability — first output
  const [outName] = session.outputNames;
  return (out[outName].data as Float32Array)[0];
}

// ─── Higher-level utterance segmenter ────────────────────────────────────────

export type VADEvent =
  | { type: "speech_start" }
  | { type: "speech_end";  pcm: Float32Array }
  | { type: "frame";       prob: number };

export function createVADPipeline(emit: (event: VADEvent) => void) {
  const { frameSamples, speechThreshold, silenceFramesToEnd, speechFramesToStart, preBufferFrames } = VAD_CONFIG;

  let buffer = new Float32Array(0);
  let speechFrames = 0;
  let silenceFrames = 0;
  let inSpeech = false;
  const utteranceBuffer: Float32Array[] = [];

  // Pre-buffer: ring of recent frames kept BEFORE speech is detected.
  // When speech_start fires, these are prepended to the utterance so the
  // first word isn't clipped (VAD needs ~3 speech frames to trigger).
  const preBuffer: Float32Array[] = [];

  // Sequential processing queue — LSTM state must not be accessed concurrently
  let processing = false;
  const frameQueue: Float32Array[] = [];

  async function processQueue() {
    if (processing) return;
    processing = true;

    while (frameQueue.length > 0) {
      const frame = frameQueue.shift()!;
      let prob: number;
      try {
        prob = await scoreFrame(frame);
      } catch (err) {
        console.error("[VoiceNav VAD] scoreFrame error:", err);
        continue;
      }

      emit({ type: "frame", prob });

      if (prob >= speechThreshold) {
        silenceFrames = 0;
        speechFrames++;
        if (!inSpeech && speechFrames >= speechFramesToStart) {
          inSpeech = true;
          // Prepend pre-buffer to capture the start of the word
          utteranceBuffer.length = 0;
          for (const f of preBuffer) utteranceBuffer.push(f);
          preBuffer.length = 0;
          emit({ type: "speech_start" });
        }
        if (inSpeech) utteranceBuffer.push(frame.slice());
      } else {
        speechFrames = 0;
        if (inSpeech) {
          utteranceBuffer.push(frame.slice());
          silenceFrames++;
          if (silenceFrames >= silenceFramesToEnd) {
            inSpeech = false;
            silenceFrames = 0;
            const total = utteranceBuffer.reduce((n, f) => n + f.length, 0);
            const pcm = new Float32Array(total);
            let offset = 0;
            for (const f of utteranceBuffer) { pcm.set(f, offset); offset += f.length; }
            utteranceBuffer.length = 0;
            emit({ type: "speech_end", pcm });
          }
        } else {
          // Not in speech — maintain the rolling pre-buffer
          preBuffer.push(frame.slice());
          while (preBuffer.length > preBufferFrames) preBuffer.shift();
        }
      }
    }

    processing = false;
  }

  return {
    push(chunk: Float32Array) {
      // Append to buffer
      const merged = new Float32Array(buffer.length + chunk.length);
      merged.set(buffer);
      merged.set(chunk, buffer.length);
      buffer = merged;

      // Slice into frames and enqueue
      while (buffer.length >= frameSamples) {
        frameQueue.push(buffer.slice(0, frameSamples));
        buffer = buffer.slice(frameSamples);
      }

      // Kick off sequential processing (no-op if already running)
      processQueue();
    },
  };
}
