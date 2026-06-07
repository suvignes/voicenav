/**
 * Offscreen document entry point.
 *
 * Pipeline: Mic → Volume gate → VAD (Silero) → STT (Moonshine) → intent → TTS
 *
 * Key behaviors:
 *  - Audio below MIN_AMPLITUDE is discarded (filters background noise)
 *  - VAD is muted while TTS is playing (prevents feedback loop)
 *  - TTS text is logged to the panel for visibility
 */

import { initVAD, createVADPipeline, type VADEvent } from "./vad.js";
import { initSTT, transcribe } from "./stt.js";
import { initTTS, synthesise } from "./tts.js";
import { INTENT_CONFIG, TTS_CONFIG, VAD_CONFIG } from "../shared/config.js";
import type { VoiceNavMessage, SpeakMessage } from "../shared/messages.js";
import * as ort from "onnxruntime-web";

// ─── ONNX Runtime environment (for VAD only) ─────────────────────────────────
ort.env.wasm.wasmPaths = chrome.runtime.getURL("dist/offscreen/");
ort.env.wasm.numThreads = 1;

// ─── Constants ────────────────────────────────────────────────────────────────

// Minimum peak amplitude to feed into VAD. Audio below this is silence
// (not even background noise). The Silero VAD handles speech vs noise
// discrimination — this gate only filters digital silence.
// Background speech is filtered by: rate limiting, min word count,
// echo suppression, and the intent parser.
const MIN_AMPLITUDE = 0.01;

// ─── Audio context & playback queue ──────────────────────────────────────────

const audioCtx = new AudioContext({ sampleRate: TTS_CONFIG.sampleRate });

interface QueueEntry { pcm: Float32Array; sampleRate: number }
const playbackQueue: QueueEntry[] = [];
let isPlaying = false;
let currentSource: AudioBufferSourceNode | null = null;

// True while TTS audio is being synthesised or played — VAD is muted
let isSpeaking = false;

function enqueue(pcm: Float32Array, sampleRate: number, highPriority = false) {
  if (highPriority) {
    currentSource?.stop();
    currentSource = null;
    playbackQueue.length = 0;
    isPlaying = false;
  }
  playbackQueue.push({ pcm, sampleRate });
  if (!isPlaying) drainQueue();
}

function drainQueue() {
  const entry = playbackQueue.shift();
  if (!entry) {
    isPlaying = false;
    isSpeaking = false; // TTS finished — resume VAD
    return;
  }
  isPlaying = true;

  const buf = audioCtx.createBuffer(1, entry.pcm.length, entry.sampleRate);
  buf.getChannelData(0).set(entry.pcm);

  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  src.connect(audioCtx.destination);
  src.onended = drainQueue;
  src.start();
  currentSource = src;
}

// ─── Simple tone generator ────────────────────────────────────────────────────

/** Play a sine wave tone at the given frequency for the given duration. */
function playTone(hz: number, durationSec: number, volume = 0.3): Promise<void> {
  return new Promise(resolve => {
    if (audioCtx.state === "suspended") audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.value = hz;
    gain.gain.value = volume;
    // Quick fade-out to avoid click
    gain.gain.setValueAtTime(volume, audioCtx.currentTime + durationSec - 0.02);
    gain.gain.linearRampToValueAtTime(0, audioCtx.currentTime + durationSec);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + durationSec);
    osc.onended = () => resolve();
  });
}

// ─── Microphone capture ───────────────────────────────────────────────────────

let micStream: MediaStream | null = null;
let micSource: MediaStreamAudioSourceNode | null = null;
let scriptProcessor: ScriptProcessorNode | null = null;

async function startMic(): Promise<void> {
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: { sampleRate: 16_000, channelCount: 1, echoCancellation: true },
  });

  const micCtx = new AudioContext({ sampleRate: 16_000 });
  micSource = micCtx.createMediaStreamSource(micStream);

  console.log(`[VoiceNav Mic] actual sample rate: ${micCtx.sampleRate} Hz`);
  if (micCtx.sampleRate !== 16000) {
    console.warn(`[VoiceNav Mic] expected 16000 Hz but got ${micCtx.sampleRate} Hz`);
  }

  scriptProcessor = micCtx.createScriptProcessor(4096, 1, 1);

  const vad = createVADPipeline(handleVADEvent);
  let audioChunkCount = 0;
  let gatedCount = 0;

  scriptProcessor.onaudioprocess = (e) => {
    const input = e.inputBuffer.getChannelData(0);
    audioChunkCount++;

    // ── Gate 1: mute while TTS is playing (echo cancellation) ──
    if (isSpeaking) return;

    // ── Gate 2: volume threshold (filter background noise) ──
    let maxAmp = 0;
    for (let i = 0; i < input.length; i++) {
      const a = Math.abs(input[i]);
      if (a > maxAmp) maxAmp = a;
    }

    if (maxAmp < MIN_AMPLITUDE) {
      gatedCount++;
      // Log occasionally so we know the gate is working
      if (gatedCount === 50) {
        console.log(`[VoiceNav Mic] gated ${gatedCount} quiet chunks (peak < ${MIN_AMPLITUDE})`);
        gatedCount = 0;
      }
      return;
    }

    // Log first few loud chunks
    if (audioChunkCount <= 5 || audioChunkCount % 200 === 0) {
      console.log(`[VoiceNav Mic] chunk #${audioChunkCount}, peak=${maxAmp.toFixed(4)}`);
    }

    vad.push(new Float32Array(input));
  };

  micSource.connect(scriptProcessor);
  scriptProcessor.connect(micCtx.destination);
  console.log("[VoiceNav Mic] capture started");
  sendLog("info", `Microphone active (${micCtx.sampleRate} Hz) — speak now`);
}

function stopMic(): void {
  scriptProcessor?.disconnect();
  micSource?.disconnect();
  micStream?.getTracks().forEach(t => t.stop());
  micStream = null;
  console.log("[VoiceNav Mic] capture stopped");
}

// ─── VAD → STT callback ───────────────────────────────────────────────────────

function sendLog(level: "info" | "warn" | "error", text: string) {
  chrome.runtime.sendMessage({ kind: "log", level, text, ts: Date.now() });
}

let isTranscribing = false;

function handleVADEvent(event: VADEvent) {
  if (event.type === "speech_start") {
    console.log("[VoiceNav VAD] speech detected");
    sendLog("info", "Speech detected…");
    return;
  }

  if (event.type !== "speech_end") return;

  // Skip very short utterances — likely noise or fragments
  if (event.pcm.length < VAD_CONFIG.minUtteranceSamples) {
    const ms = ((event.pcm.length / 16_000) * 1000).toFixed(0);
    console.log(`[VoiceNav VAD] skipping short utterance (${ms} ms < ${(VAD_CONFIG.minUtteranceSamples / 16).toFixed(0)} ms)`);
    return;
  }

  // Don't queue another transcription if one is already running
  if (isTranscribing) {
    console.log("[VoiceNav VAD] skipping — transcription in progress");
    return;
  }

  const durationMs = ((event.pcm.length / 16_000) * 1000).toFixed(0);
  console.log(`[VoiceNav VAD] speech ended, ${event.pcm.length} samples (${durationMs} ms)`);
  sendLog("info", `Recording: ${durationMs} ms — transcribing…`);

  isTranscribing = true;
  transcribe(event.pcm).then(result => {
    isTranscribing = false;
    console.log(`[VoiceNav STT] result: "${result.text}" (confidence: ${result.confidence})`);

    if (!result.text) {
      sendLog("warn", "Transcription returned empty");
      return;
    }

    // Filter out Whisper's non-speech annotations:
    // [BLANK_AUDIO], [Music], (laughing), (crowd chattering), etc.
    if (/^\s*[\[(].*[\])]\s*$/.test(result.text)) {
      console.log(`[VoiceNav STT] filtered non-speech: "${result.text}"`);
      return;
    }

    if (result.confidence < INTENT_CONFIG.minTranscriptConfidence) {
      sendLog("warn", `Low confidence (${result.confidence.toFixed(2)}): "${result.text}"`);
      return;
    }

    sendLog("info", `Heard: "${result.text}"`);

    chrome.runtime.sendMessage({
      kind: "transcript",
      text: result.text,
      confidence: result.confidence,
      isFinal: true,
    } satisfies VoiceNavMessage);
  }).catch(err => {
    isTranscribing = false;
    console.error("[VoiceNav STT] transcription error:", err);
    sendLog("error", `STT error: ${(err as Error).message}`);
  });
}

// ─── TTS speak queue ─────────────────────────────────────────────────────────
// Serializes speak requests so only one Kokoro synthesis runs at a time.
// Streaming LLM sends many small speak messages — without the queue,
// concurrent Kokoro calls block each other on the single WASM thread.

interface SpeakRequest { text: string; highPriority: boolean }
const speakQueue: SpeakRequest[] = [];
let speakProcessing = false;

function queueSpeak(text: string, highPriority: boolean) {
  if (highPriority) {
    // High priority: clear queue and interrupt current audio
    speakQueue.length = 0;
    currentSource?.stop();
    currentSource = null;
    playbackQueue.length = 0;
    isPlaying = false;
  }
  speakQueue.push({ text, highPriority: false }); // only first is high
  if (!speakProcessing) processSpeakQueue();
}

async function processSpeakQueue() {
  if (speakProcessing) return;
  speakProcessing = true;

  while (speakQueue.length > 0) {
    const req = speakQueue.shift()!;
    await speakText(req.text, req.highPriority);
  }

  speakProcessing = false;
}

async function speakText(text: string, highPriority: boolean): Promise<void> {
  if (audioCtx.state === "suspended") await audioCtx.resume();

  const preview = text.length > 60 ? text.slice(0, 60) + "…" : text;
  sendLog("info", `Speaking: "${preview}"`);
  console.log(`[VoiceNav TTS] speaking: "${text}"`);

  isSpeaking = true;

  // Pipeline: synthesize sentence by sentence, enqueue each immediately.
  // First sentence plays while the next is being synthesized.
  // Pauses between sentences (at periods) sound natural.
  let chunksEnqueued = 0;
  for await (const chunk of synthesise(text)) {
    enqueue(chunk.pcm, chunk.sampleRate, highPriority);
    highPriority = false;
    chunksEnqueued++;
  }

  if (chunksEnqueued === 0) {
    if (speakQueue.length === 0 && playbackQueue.length === 0) {
      isSpeaking = false;
    }
    sendLog("warn", "TTS produced no audio");
  }
}

// ─── Message handler ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg: VoiceNavMessage) => {
  switch (msg.kind) {
    case "session":
      if (msg.action === "start") bootstrap();
      else if (msg.action === "stop") shutdown();
      break;

    case "speak": {
      const s = msg as SpeakMessage;
      queueSpeak(s.text, s.priority === "high");
      break;
    }

    case "stop_audio":
      speakQueue.length = 0;
      currentSource?.stop();
      currentSource = null;
      playbackQueue.length = 0;
      isPlaying = false;
      isSpeaking = false;
      break;

    case "play_tone":
      // Quick acknowledgement chime — mute VAD briefly
      isSpeaking = true;
      playTone(660, 0.1, 0.2).then(() => {
        if (speakQueue.length === 0 && playbackQueue.length === 0 && !isPlaying) {
          isSpeaking = false;
        }
      });
      break;
  }
});

// ─── Bootstrap / shutdown ─────────────────────────────────────────────────────

let modelsReady = false;
let bootstrapping = false;
let sessionRunning = false;

function reportStage(stage: string, progress: number) {
  chrome.runtime.sendMessage({
    kind: "session_status",
    listening: false,
    speaking: false,
    modelReady: false,
    stage,
    progress,
  });
}

async function bootstrap(): Promise<void> {
  if (bootstrapping || sessionRunning) {
    console.warn("[VoiceNav] bootstrap called while already running — ignoring");
    return;
  }
  bootstrapping = true;

  try {
    if (modelsReady) {
      // Models cached from previous session — skip straight to mic
      console.log("[VoiceNav] models cached, fast restart");
      reportStage("Starting microphone…", 90);
      await startMic();

      sessionRunning = true;

      chrome.runtime.sendMessage({
        kind: "session_status",
        listening: true,
        speaking: false,
        modelReady: true,
        stage: "Ready",
        progress: 100,
      });

      isSpeaking = true;
      await playTone(880, 0.15);
      await playTone(1320, 0.2);
      queueSpeak("VoiceNav is ready, say a command", false);
    } else {
      // First load — initialize all models
      reportStage("Starting…", 0);

      reportStage("Loading VAD (Silero)", 10);
      await initVAD((msg) => reportStage(msg, 10));

      reportStage("Loading STT (Whisper Base)", 30);
      await initSTT((msg) => reportStage(msg, 30));

      reportStage("Loading TTS (Kokoro)", 60);
      await initTTS((msg) => reportStage(msg, 60));

      reportStage("Starting microphone…", 90);
      modelsReady = true;
      await startMic();

      sessionRunning = true;

      chrome.runtime.sendMessage({
        kind: "session_status",
        listening: true,
        speaking: false,
        modelReady: true,
        stage: "Ready",
        progress: 100,
      });

      isSpeaking = true;
      await playTone(880, 0.15);
      await playTone(1320, 0.2);
      queueSpeak("VoiceNav is ready, say a command", false);
    }
  } catch (err) {
    console.error("[VoiceNav] bootstrap failed:", err);
    shutdown();
  } finally {
    bootstrapping = false;
  }
}

function shutdown(): void {
  stopMic();
  currentSource?.stop();
  playbackQueue.length = 0;
  isPlaying = false;
  isSpeaking = false;
  // Don't clear modelsReady — models stay cached for fast restart
  sessionRunning = false;
  isTranscribing = false;
}
