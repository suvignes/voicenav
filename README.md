# VoiceNav

A Chrome extension for blind and low-vision users that converts page content to speech and accepts voice commands for navigation — fully on-device using local AI models.

Inspired by [Modal's low-latency voice bot](https://modal.com/blog/low-latency-voice-bot), adapted for browser-based accessibility.

---

## Architecture

```
Mic → VAD (Silero) → STT (Moonshine) → Intent parser → DOM actor → page
                                                                    ↓
                                               TTS (Kokoro) ← feedback
```

The pipeline runs entirely in-browser with no server round-trips:

- **VAD** — Silero VAD (ONNX, ~2 MB) detects speech start/end via ONNX Runtime Web
- **STT** — Moonshine Tiny (ONNX, ~76 MB) transcribes speech via Transformers.js
- **TTS** — Kokoro 82M (ONNX, ~92 MB) synthesises speech via kokoro-js
- **Intent** — rule-based parser maps transcripts to navigation actions
- **DOM** — content script executes actions (click, scroll, focus, read)

All models run inside a Chrome MV3 `offscreen` document. The service worker routes messages between the offscreen doc, content scripts, and the side panel. No audio leaves the device after the initial model download.

---

## Prerequisites

- Node.js 20+
- Chrome 116+ (offscreen document + side panel APIs)
- ~170 MB disk space for model weights

---

## Install

```bash
# 1. Install dependencies
npm install

# 2. Download model weights from Hugging Face (~170 MB)
#    Files are cached in models/ — only downloads on first run.
bash scripts/download-models.sh

# 3. Build all extension bundles
npm run build
```

This produces a `dist/` directory with the compiled extension.

---

## Load in Chrome

1. Go to `chrome://extensions`
2. Enable **Developer mode** (top right toggle)
3. Click **Load unpacked** → select this project's root directory
4. Click the VoiceNav icon in the toolbar → opens the side panel
5. Click **Start listening** in the side panel
6. A popup will ask for microphone permission — click **Allow microphone**
7. Wait for models to load (progress shown in the side panel)
8. Speak a command

---

## Models

All models are downloaded once by `scripts/download-models.sh` and stored in `models/` (gitignored). They are served as `web_accessible_resources` so the offscreen document can load them.

| Model | Package | Source | Size | Purpose |
|---|---|---|---|---|
| Silero VAD | onnxruntime-web | [onnx-community/silero-vad](https://huggingface.co/onnx-community/silero-vad) | ~2 MB | Voice activity detection — gates STT so it only processes speech |
| Moonshine Tiny | @huggingface/transformers | [onnx-community/moonshine-tiny-ONNX](https://huggingface.co/onnx-community/moonshine-tiny-ONNX) | ~76 MB | Speech-to-text — 27M param encoder-decoder, q4 quantized decoder |
| Kokoro 82M | kokoro-js | [onnx-community/Kokoro-82M-ONNX](https://huggingface.co/onnx-community/Kokoro-82M-ONNX) | ~92 MB | Text-to-speech — q8 quantized, 24 kHz output, af_heart voice |

Model files on disk:

```
models/
├── silero-vad.onnx                          # Silero VAD
├── moonshine-tiny-ONNX/                     # Moonshine Tiny STT
│   ├── config.json
│   ├── tokenizer.json
│   ├── tokenizer_config.json
│   ├── preprocessor_config.json
│   ├── generation_config.json
│   └── onnx/
│       ├── encoder_model.onnx               # fp32 encoder (31 MB)
│       └── decoder_model_merged_q4.onnx     # q4 decoder (45 MB)
└── Kokoro-82M-ONNX/                         # Kokoro TTS
    ├── config.json
    ├── tokenizer.json
    ├── tokenizer_config.json
    ├── onnx/
    │   └── model_quantized.onnx             # q8 model (92 MB)
    └── voices/
        └── af_heart.bin                     # default voice pack
```

---

## Supported voice commands

| Command | Action |
|---|---|
| `read the page` | Narrate visible content |
| `read heading` | Read the first heading |
| `scroll down` / `scroll up` | Scroll the page |
| `scroll to top` / `scroll to bottom` | Jump to extremes |
| `next` / `previous` | Move virtual cursor to next/prev element |
| `next button` / `next link` | Move cursor filtered by ARIA role |
| `click <label>` | Click the best-matching element |
| `follow link <label>` | Navigate to a matching anchor |
| `go back` / `go forward` | Browser history navigation |
| `stop` | Interrupt TTS playback |

---

## Project structure

```
voicenav/
├── manifest.json                    # Chrome MV3 manifest
├── package.json
├── vite.config.ts                   # Multi-entry build + static asset copy
├── tsconfig.json
├── icons/                           # Extension icons (16/48/128)
├── scripts/
│   ├── download-models.sh           # Fetches ONNX weights from Hugging Face
│   └── copy-wasm.mjs               # Copies ONNX Runtime WASM into dist/
├── src/
│   ├── background/
│   │   └── service-worker.ts        # Message bus, offscreen lifecycle
│   ├── content/
│   │   ├── content-script.ts        # Injected into pages, handles intents
│   │   ├── dom-extractor.ts         # ARIA tree → readable text segments
│   │   ├── dom-actor.ts             # Executes navigation actions
│   │   └── focus-manager.ts         # Visual highlight ring
│   ├── offscreen/
│   │   ├── offscreen.html           # Required by MV3 for audio APIs
│   │   ├── offscreen.ts             # Mic capture, VAD→STT pipeline, audio queue
│   │   ├── vad.ts                   # Silero VAD via ONNX Runtime Web
│   │   ├── stt.ts                   # Moonshine Tiny via Transformers.js
│   │   └── tts.ts                   # Kokoro 82M via kokoro-js
│   ├── intent/
│   │   └── intent-parser.ts         # Rule-based transcript → NavigationIntent
│   ├── panel/
│   │   ├── panel.html               # Side panel UI
│   │   ├── panel.ts                 # Status, transcript log, controls
│   │   └── panel.css
│   ├── shared/
│   │   ├── messages.ts              # Typed chrome.runtime message contracts
│   │   └── config.ts                # Model paths, VAD thresholds, voice settings
│   ├── mic-permission.html          # Popup for mic permission grant
│   └── mic-permission.js
└── tests/
    └── unit/
        └── intent-parser.test.ts
```

---

## Development

```bash
# Watch mode — rebuilds on save
npm run dev

# Unit tests
npm test

# Type check
npm run typecheck
```

To inspect the pipeline at runtime:

1. Go to `chrome://extensions`
2. Find VoiceNav and click **service worker** under "Inspect views" to see message routing logs
3. Click **offscreen.html** (appears after starting a session) to see VAD/STT/TTS logs

---

## Latency budget

| Stage | Target | Notes |
|---|---|---|
| VAD detection | < 30 ms | Per 512-sample frame via ONNX Runtime WASM |
| STT (Moonshine) | 200–500 ms | Depends on utterance length |
| Intent parse | < 1 ms | Rule-based, synchronous |
| DOM action | < 50 ms | Click / scroll / focus |
| TTS first chunk (Kokoro) | 300–800 ms | Via kokoro-js, sentence-level streaming |
| **Total** | **~600–1400 ms** | Mid-range laptop, WASM SIMD enabled |

---

## Key dependencies

| Package | Version | Purpose |
|---|---|---|
| `onnxruntime-web` | ^1.18.0 | Runs Silero VAD in WASM |
| `@huggingface/transformers` | ^3.4.0 | Runs Moonshine STT (shared with kokoro-js) |
| `kokoro-js` | ^1.0.0 | Runs Kokoro TTS with built-in phonemiser |
| `vite` | ^5.2.11 | Multi-entry MV3 extension build |
| `typescript` | ^5.4.5 | Type safety across message contracts |

---

## Known limitations & TODOs

- [ ] AudioWorklet replacement for deprecated ScriptProcessorNode
- [ ] LLM fallback intent parser for complex/ambiguous commands
- [ ] Multi-language support (Moonshine + Kokoro both support language packs)
- [ ] Form filling commands (`type <text> in <field>`)
- [ ] Table navigation commands
- [ ] WebGPU acceleration (Transformers.js + kokoro-js both support it)
- [ ] Reduce ONNX Runtime duplication (VAD uses standalone, STT/TTS use Transformers.js bundled)
