#!/usr/bin/env bash
# download-models.sh — fetch ONNX model weights from Hugging Face
#
# Run:  bash scripts/download-models.sh
#       npm run download-models

set -euo pipefail

MODELS_DIR="$(cd "$(dirname "$0")/.." && pwd)/models"
mkdir -p "$MODELS_DIR"

HF="https://huggingface.co"

# ── Helper ────────────────────────────────────────────────────────────────────
dl() {
  local dest="$1" url="$2"
  if [[ -f "$dest" ]]; then
    local size=$(wc -c < "$dest")
    if [[ "$size" -gt 1000 ]]; then
      echo "  ✓ $(basename "$dest") ($(( size / 1024 )) KB) — cached"
      return
    fi
    rm "$dest"
  fi
  echo "  ⬇ $(basename "$dest")…"
  curl -L --progress-bar --fail -o "$dest" "$url" || {
    echo "  ✗ Failed: $url" >&2; rm -f "$dest"; exit 1
  }
}

# ── 1. Silero VAD (~2 MB) ─────────────────────────────────────────────────────
echo "=== Silero VAD ==="
dl "$MODELS_DIR/silero-vad.onnx" \
   "$HF/onnx-community/silero-vad/resolve/main/onnx/model.onnx"

# ── 2. Whisper Base STT (~150 MB total) ────────────────────────────────────────
echo "=== Whisper Base STT ==="
WHIS="$MODELS_DIR/whisper-base"
WHIS_ONNX="$WHIS/onnx"
mkdir -p "$WHIS_ONNX"
WHIS_REPO="onnx-community/whisper-base"

dl "$WHIS/config.json"              "$HF/$WHIS_REPO/resolve/main/config.json"
dl "$WHIS/tokenizer.json"           "$HF/$WHIS_REPO/resolve/main/tokenizer.json"
dl "$WHIS/tokenizer_config.json"    "$HF/$WHIS_REPO/resolve/main/tokenizer_config.json"
dl "$WHIS/preprocessor_config.json" "$HF/$WHIS_REPO/resolve/main/preprocessor_config.json"
dl "$WHIS/generation_config.json"   "$HF/$WHIS_REPO/resolve/main/generation_config.json"
dl "$WHIS_ONNX/encoder_model.onnx"              "$HF/$WHIS_REPO/resolve/main/onnx/encoder_model.onnx"
dl "$WHIS_ONNX/decoder_model_merged_q4.onnx"    "$HF/$WHIS_REPO/resolve/main/onnx/decoder_model_merged_q4.onnx"

# ── 3. Kokoro TTS (~92 MB model + config + voice) ────────────────────────────
# kokoro-js expects onnx-community/Kokoro-82M-v1.0-ONNX repo layout
echo "=== Kokoro TTS ==="
KOKO="$MODELS_DIR/Kokoro-82M-v1.0-ONNX"
KOKO_ONNX="$KOKO/onnx"
KOKO_VOICES="$KOKO/voices"
mkdir -p "$KOKO_ONNX" "$KOKO_VOICES"
KOKO_REPO="onnx-community/Kokoro-82M-v1.0-ONNX"

# Config files
dl "$KOKO/config.json"           "$HF/$KOKO_REPO/resolve/main/config.json"
dl "$KOKO/tokenizer.json"        "$HF/$KOKO_REPO/resolve/main/tokenizer.json"
dl "$KOKO/tokenizer_config.json" "$HF/$KOKO_REPO/resolve/main/tokenizer_config.json"

# ONNX model — q8 quantized (92 MB)
dl "$KOKO_ONNX/model_quantized.onnx" "$HF/$KOKO_REPO/resolve/main/onnx/model_quantized.onnx"

# Voice pack — af_heart (default voice)
dl "$KOKO_VOICES/af_heart.bin" "$HF/$KOKO_REPO/resolve/main/voices/af_heart.bin"

echo ""
echo "All models downloaded to $MODELS_DIR"
echo "Next step: npm run build"
