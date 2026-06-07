/**
 * copy-wasm.mjs — copies ONNX Runtime WASM files from both:
 *   1. onnxruntime-web       (used by VAD + TTS)
 *   2. @huggingface/transformers  (used by Moonshine STT)
 *
 * All files go to dist/offscreen/ which is where both our manual ORT
 * config and Transformers.js env.backends.onnx.wasm.wasmPaths point to.
 */

import { copyFileSync, mkdirSync, readdirSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const dest = join(root, "dist", "offscreen");

mkdirSync(dest, { recursive: true });

// Sources to copy from — order matters: later sources overwrite earlier ones,
// so Transformers.js's ORT files take priority (they may be a newer version).
const sources = [
  join(root, "node_modules", "onnxruntime-web", "dist"),
  join(root, "node_modules", "@huggingface", "transformers", "dist"),
];

let totalCopied = 0;

for (const src of sources) {
  if (!existsSync(src)) {
    console.log(`  skipping ${src} (not found)`);
    continue;
  }

  const files = readdirSync(src).filter(
    f => f.endsWith(".wasm") || f.endsWith(".mjs") || f.endsWith(".js")
  );

  for (const file of files) {
    copyFileSync(join(src, file), join(dest, file));
    totalCopied++;
  }

  console.log(`  copied ${files.length} files from ${src.replace(root, ".")}`);
}

console.log(`\nTotal: ${totalCopied} ONNX Runtime files → dist/offscreen/`);
