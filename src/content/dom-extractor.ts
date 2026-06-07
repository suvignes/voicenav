/**
 * DOM extractor — reads the page's accessibility tree and produces
 * an ordered list of text segments suitable for TTS narration.
 *
 * Prefers ARIA labels and roles over raw innerText so the output
 * matches what a screen reader would announce.
 */

export interface PageSegment {
  text: string;
  role: string;
  element: Element;
  landmark?: string;
}

// ─── Landmark roles ───────────────────────────────────────────────────────────

const LANDMARK_ROLES = new Set([
  "main", "navigation", "banner", "contentinfo",
  "search", "complementary", "form", "region",
]);

// ─── Roles to skip (decorative / structural noise) ───────────────────────────

const SKIP_ROLES = new Set([
  "presentation", "none", "separator",
]);

// ─── Main extractor ───────────────────────────────────────────────────────────

/**
 * Extract all meaningful content from the page in document order.
 */
export function extractPage(): PageSegment[] {
  const segments: PageSegment[] = [];
  let currentLandmark: string | undefined;

  function visit(el: Element) {
    // Skip invisible elements
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return;
    if ((el as HTMLElement).hidden) return;

    const role = getRole(el);

    // Track landmark context
    if (LANDMARK_ROLES.has(role)) {
      currentLandmark = labelOf(el) ?? role;
    }

    if (SKIP_ROLES.has(role)) return;

    const text = accessibleName(el);
    if (text) {
      segments.push({ text, role, element: el, landmark: currentLandmark });
      // Don't descend into elements we've already consumed the name of
      if (role !== "generic" && role !== "group" && role !== "list") return;
    }

    for (const child of el.children) visit(child);
  }

  visit(document.body);
  return segments;
}

/**
 * Produce a natural-language summary of the page suitable for the
 * initial TTS announcement after navigation.
 */
export function describePage(): string {
  const title = document.title || "untitled page";
  const h1 = document.querySelector("h1")?.textContent?.trim() ?? "";
  const mainEl = document.querySelector("main, [role=main]");
  const headings = Array.from(document.querySelectorAll("h1, h2, h3"))
    .slice(0, 5)
    .map(h => h.textContent?.trim())
    .filter(Boolean)
    .join(", ");

  const buttons = document.querySelectorAll("button, [role=button]").length;
  const links = document.querySelectorAll("a[href]").length;
  const inputs = document.querySelectorAll("input, textarea, select").length;

  let desc = `Page: ${h1 || title}. `;
  if (headings) desc += `Headings: ${headings}. `;
  desc += `${links} links, ${buttons} buttons`;
  if (inputs > 0) desc += `, ${inputs} form fields`;
  desc += ".";

  return desc;
}

// ─── ARIA helpers ─────────────────────────────────────────────────────────────

function getRole(el: Element): string {
  const explicit = el.getAttribute("role");
  if (explicit) return explicit;

  const tag = el.tagName.toLowerCase();
  const type = (el as HTMLInputElement).type?.toLowerCase();

  const implicit: Record<string, string> = {
    a: "link", button: "button", h1: "heading", h2: "heading",
    h3: "heading", h4: "heading", h5: "heading", h6: "heading",
    img: "img", input: type === "checkbox" ? "checkbox"
      : type === "radio" ? "radio" : "textbox",
    select: "listbox", textarea: "textbox",
    nav: "navigation", main: "main", header: "banner",
    footer: "contentinfo", aside: "complementary",
    form: "form", search: "search",
    ul: "list", ol: "list", li: "listitem",
    table: "table", tr: "row", th: "columnheader", td: "cell",
    dialog: "dialog", menu: "menu", menuitem: "menuitem",
  };

  return implicit[tag] ?? "generic";
}

function accessibleName(el: Element): string {
  // 1. aria-labelledby
  const lbId = el.getAttribute("aria-labelledby");
  if (lbId) {
    const label = document.getElementById(lbId)?.textContent?.trim();
    if (label) return label;
  }

  // 2. aria-label
  const ariaLabel = el.getAttribute("aria-label");
  if (ariaLabel) return ariaLabel;

  // 3. <label> association
  if ((el as HTMLInputElement).labels?.length) {
    return Array.from((el as HTMLInputElement).labels!)
      .map(l => l.textContent?.trim())
      .join(" ");
  }

  // 4. alt text for images
  if (el.tagName === "IMG") return (el as HTMLImageElement).alt ?? "";

  // 5. value for inputs
  const tag = el.tagName.toLowerCase();
  if (["input", "textarea"].includes(tag)) {
    const placeholder = (el as HTMLInputElement).placeholder;
    return placeholder ? `Input: ${placeholder}` : "";
  }

  // 6. button/link text content
  if (["button", "a", "h1", "h2", "h3", "h4", "h5", "h6"].includes(tag)) {
    return el.textContent?.trim() ?? "";
  }

  return "";
}

function labelOf(el: Element): string | undefined {
  return el.getAttribute("aria-label")
    ?? el.getAttribute("aria-labelledby")
      ? document.getElementById(el.getAttribute("aria-labelledby")!)
          ?.textContent?.trim()
      : undefined;
}
