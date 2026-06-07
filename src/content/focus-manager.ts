/**
 * Focus manager — draws a visible highlight ring around the currently
 * "focused" element in VoiceNav's virtual cursor.
 *
 * We use a separate overlay div rather than CSS :focus so the highlight
 * works on non-focusable elements (e.g. headings, paragraphs) and doesn't
 * interfere with the page's own focus styles.
 */

let overlay: HTMLDivElement | null = null;
let rafId: number | null = null;

// ─── Public API ───────────────────────────────────────────────────────────────

export function highlightElement(el: Element): void {
  ensureOverlay();
  repositionOverlay(el);

  // Follow element if it moves (e.g. page reflows)
  if (rafId !== null) cancelAnimationFrame(rafId);
  const track = () => {
    if (!overlay || !document.contains(el)) { clearHighlight(); return; }
    repositionOverlay(el);
    rafId = requestAnimationFrame(track);
  };
  rafId = requestAnimationFrame(track);
}

export function clearHighlight(): void {
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
  overlay?.remove();
  overlay = null;
}

// ─── Internal ─────────────────────────────────────────────────────────────────

function ensureOverlay(): void {
  if (overlay && document.contains(overlay)) return;

  overlay = document.createElement("div");
  overlay.id = "__voicenav_highlight__";
  overlay.setAttribute("aria-hidden", "true");

  Object.assign(overlay.style, {
    position:      "fixed",
    zIndex:        "2147483647",
    pointerEvents: "none",
    borderRadius:  "4px",
    outline:       "3px solid #005FCC",
    outlineOffset: "3px",
    boxShadow:     "0 0 0 6px rgba(0, 95, 204, 0.25)",
    transition:    "top 80ms ease, left 80ms ease, width 80ms ease, height 80ms ease",
  });

  document.documentElement.appendChild(overlay);
}

function repositionOverlay(el: Element): void {
  if (!overlay) return;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return;

  Object.assign(overlay.style, {
    top:    `${r.top}px`,
    left:   `${r.left}px`,
    width:  `${r.width}px`,
    height: `${r.height}px`,
  });
}
