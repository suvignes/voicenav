import { defineConfig } from "vite";
import { resolve } from "path";
import { copyFileSync, mkdirSync, writeFileSync } from "fs";
import { dirname as pathDirname } from "path";

/**
 * Multi-entry Vite build for the VoiceNav MV3 extension.
 */

// Minimal offscreen.html — emitted as a string so there is no source-file
// dependency that could go missing.
const OFFSCREEN_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>VoiceNav Offscreen</title></head>
<body><script src="offscreen.js" type="module"><\/script></body>
</html>`;

// Plugin to copy static HTML/CSS assets into dist/ after build.
// All paths are resolved to absolute using __dirname so the plugin works
// regardless of what directory Vite sets as CWD during the hook.
function copyStaticAssets() {
  const r = (p: string) => resolve(__dirname, p);
  const copies: [string, string][] = [
    [r("src/panel/panel.html"), r("dist/panel/panel.html")],
    [r("src/panel/panel.css"),  r("dist/panel/panel.css")],
    [r("src/mic-permission.html"), r("dist/mic-permission.html")],
    [r("src/mic-permission.js"),   r("dist/mic-permission.js")],
  ];
  return {
    name: "copy-static-assets",
    closeBundle() {
      // Copy panel HTML + CSS from src
      for (const [src, dest] of copies) {
        mkdirSync(pathDirname(dest), { recursive: true });
        copyFileSync(src, dest);
      }
      // Write offscreen.html inline — no src file needed
      const offscreenDest = r("dist/offscreen/offscreen.html");
      mkdirSync(pathDirname(offscreenDest), { recursive: true });
      writeFileSync(offscreenDest, OFFSCREEN_HTML, "utf8");
    },
  };
}

export default defineConfig({
  plugins: [copyStaticAssets()],

  build: {
    outDir: "dist",
    sourcemap: true,
    minify: false,
    target: "es2022",
    emptyOutDir: true,

    rollupOptions: {
      input: {
        "background/service-worker": resolve(__dirname, "src/background/service-worker.ts"),
        "content/content-script":    resolve(__dirname, "src/content/content-script.ts"),
        "offscreen/offscreen":       resolve(__dirname, "src/offscreen/offscreen.ts"),
        "panel/panel":               resolve(__dirname, "src/panel/panel.ts"),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "[name][extname]",
      },
      external: [],
    },
  },

  resolve: {
    alias: {
      "@shared": resolve(__dirname, "src/shared"),
    },
  },
});
