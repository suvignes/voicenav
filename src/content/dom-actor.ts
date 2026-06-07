/**
 * DOM actor — translates NavigationIntents into real page interactions.
 *
 * Each handler returns a human-readable feedback string that the
 * service worker will forward to TTS for confirmation.
 */

import type { NavigationIntent, AriaRole } from "../shared/messages.js";
import { extractPage } from "./dom-extractor.js";
import { highlightElement, clearHighlight } from "./focus-manager.js";

// ─── Public entry point ───────────────────────────────────────────────────────

export interface ActionResult {
  success: boolean;
  feedback: string;
}

export async function executeIntent(intent: NavigationIntent): Promise<ActionResult> {
  try {
    switch (intent.type) {
      case "click":          return await doClick(intent.target);
      case "scroll":         return doScroll(intent.direction, intent.amount);
      case "focus_next":     return doFocusStep(1, intent.role);
      case "focus_prev":     return doFocusStep(-1, intent.role);
      case "read_page":      return doReadPage();
      case "read_heading":   return doReadHeading();
      case "read_selection": return doReadSelection();
      case "go_back":        history.back(); return ok("Going back");
      case "go_forward":     history.forward(); return ok("Going forward");
      case "follow_link":    return doFollowLink(intent.label);
      case "fill_field":     return doFillField(intent.field, intent.value);
      case "submit_form":    return doSubmitForm();
      case "stop":           return ok("Stopped");
      case "unknown":
        return fail(`Didn't understand: "${intent.transcript}"`);
    }
  } catch (err) {
    return fail(`Error: ${(err as Error).message}`);
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const ok   = (feedback: string): ActionResult => ({ success: true,  feedback });
const fail = (feedback: string): ActionResult => ({ success: false, feedback });

// ─── Click ────────────────────────────────────────────────────────────────────

async function doClick(target: string): Promise<ActionResult> {
  const el = findBestMatch(target, ["button", "link", "input", "checkbox", "radio", "menuitem"]);
  if (!el) return fail(`Couldn't find "${target}"`);

  highlightElement(el);
  (el as HTMLElement).click();
  await tick();
  clearHighlight();

  return ok(`Clicked: ${labelOf(el) || target}`);
}

// ─── Scroll ───────────────────────────────────────────────────────────────────

function doScroll(
  direction: "up" | "down" | "top" | "bottom",
  amount?: number
): ActionResult {
  const px = (amount ?? 3) * 120;
  switch (direction) {
    case "top":    window.scrollTo({ top: 0, behavior: "smooth" }); return ok("Scrolled to top");
    case "bottom": window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }); return ok("Scrolled to bottom");
    case "up":     window.scrollBy({ top: -px, behavior: "smooth" }); return ok("Scrolled up");
    case "down":   window.scrollBy({ top: px, behavior: "smooth" }); return ok("Scrolled down");
  }
}

// ─── Focus cycling ────────────────────────────────────────────────────────────

// Tracks the currently "focused" element in our virtual cursor
let virtualFocusIndex = -1;

function doFocusStep(delta: 1 | -1, role?: AriaRole): ActionResult {
  const segments = extractPage().filter(s =>
    !role || s.role === role || roleAliases(role).includes(s.role)
  );

  if (segments.length === 0) {
    return fail(role ? `No ${role}s found on page` : "Nothing to focus");
  }

  virtualFocusIndex = Math.max(
    0,
    Math.min(virtualFocusIndex + delta, segments.length - 1)
  );

  const seg = segments[virtualFocusIndex];
  highlightElement(seg.element);
  seg.element.scrollIntoView({ behavior: "smooth", block: "center" });
  (seg.element as HTMLElement).focus?.();

  const pos = `${virtualFocusIndex + 1} of ${segments.length}`;
  return ok(`${roleLabel(seg.role)} ${pos}: ${seg.text}`);
}

function roleAliases(role: AriaRole): string[] {
  if (role === "link") return ["link"];
  if (role === "button") return ["button"];
  if (role === "heading") return ["heading"];
  return [];
}

function roleLabel(role: string): string {
  return role.charAt(0).toUpperCase() + role.slice(1);
}

// ─── Read commands ────────────────────────────────────────────────────────────

function doReadPage(): ActionResult {
  const segments = extractPage();
  const text = segments
    .slice(0, 20) // first 20 segments to avoid overwhelming TTS
    .map(s => s.text)
    .join(". ");
  return ok(text || "Page appears to be empty");
}

function doReadHeading(): ActionResult {
  const heading = document.querySelector("h1, h2, h3, [role=heading]");
  if (!heading) return fail("No heading found");
  highlightElement(heading);
  return ok(heading.textContent?.trim() ?? "Empty heading");
}

function doReadSelection(): ActionResult {
  const sel = window.getSelection()?.toString().trim();
  if (!sel) return fail("Nothing is selected");
  return ok(sel);
}

// ─── Link follow ──────────────────────────────────────────────────────────────

function doFollowLink(label: string): ActionResult {
  const el = findBestMatch(label, ["link"]);
  if (!el) return fail(`No link matching "${label}"`);
  const href = (el as HTMLAnchorElement).href;
  if (href) window.location.href = href;
  return ok(`Following link: ${labelOf(el) || label}`);
}

// ─── Form filling ────────────────────────────────────────────────────────────

function doFillField(fieldLabel: string, value: string): ActionResult {
  // Find the input/textarea/select matching the label
  const segments = extractPage().filter(s =>
    ["textbox", "input", "checkbox", "radio", "listbox", "combobox"].includes(s.role)
  );

  const q = fieldLabel.toLowerCase();
  let target: Element | null = null;

  // Try matching by aria-label, placeholder, associated label, or text
  for (const seg of segments) {
    const el = seg.element as HTMLInputElement;
    const label = (
      el.getAttribute("aria-label") ??
      el.getAttribute("placeholder") ??
      el.labels?.[0]?.textContent?.trim() ??
      seg.text
    ).toLowerCase();

    if (label.includes(q) || q.includes(label)) {
      target = el;
      break;
    }
  }

  if (!target) return fail(`Couldn't find field "${fieldLabel}"`);

  const el = target as HTMLInputElement;
  highlightElement(el);
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.focus();

  if (el.type === "checkbox" || el.type === "radio") {
    el.click();
    return ok(`Toggled ${fieldLabel}`);
  }

  if (el.tagName === "SELECT") {
    // Try to select the option matching the value
    const select = el as unknown as HTMLSelectElement;
    const option = Array.from(select.options).find(
      o => o.text.toLowerCase().includes(value.toLowerCase())
    );
    if (option) {
      select.value = option.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return ok(`Selected ${option.text} in ${fieldLabel}`);
    }
    return fail(`Option "${value}" not found in ${fieldLabel}`);
  }

  // Text input / textarea — use React-compatible setter
  // Direct el.value = x doesn't work on React/Vue/Angular sites because
  // the framework manages state internally and ignores native DOM changes.
  const nativeSetter =
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set ??
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

  if (nativeSetter) {
    nativeSetter.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return ok(`Filled ${fieldLabel} with "${value}"`);
}

function doSubmitForm(): ActionResult {
  // Find the closest form to the currently focused element, or the first form on page
  const focused = document.activeElement;
  const form = focused?.closest("form") ?? document.querySelector("form");

  if (!form) {
    // Try clicking a submit button
    const submitBtn = document.querySelector(
      'button[type="submit"], input[type="submit"], button:not([type])'
    );
    if (submitBtn) {
      (submitBtn as HTMLElement).click();
      return ok("Clicked submit button");
    }
    return fail("No form found on this page");
  }

  // Trigger form submission
  const submitBtn = form.querySelector('button[type="submit"], input[type="submit"]');
  if (submitBtn) {
    (submitBtn as HTMLElement).click();
  } else {
    form.requestSubmit();
  }
  return ok("Form submitted");
}

// ─── Fuzzy element finder ─────────────────────────────────────────────────────

function findBestMatch(query: string, roles: string[]): Element | null {
  const segments = extractPage().filter(s => roles.includes(s.role));
  const q = query.toLowerCase().trim();
  if (!q) return null;

  // 1. Exact match
  const exact = segments.find(s => s.text.toLowerCase().trim() === q);
  if (exact) return exact.element;

  // 2. Query is substring of element text
  const contains = segments.find(s => s.text.toLowerCase().includes(q));
  if (contains) return contains.element;

  // 3. Element text is substring of query (handles "create account" in "click create account now")
  const reverse = segments.find(s =>
    q.includes(s.text.toLowerCase().trim())
  );
  if (reverse) return reverse.element;

  // 4. All query words appear in element text (handles "create account" → "Create an Account")
  const qWords = q.split(/\s+/).filter(Boolean);
  const allWordsMatch = segments.find(s => {
    const elText = s.text.toLowerCase();
    return qWords.every(w => elText.includes(w));
  });
  if (allWordsMatch) return allWordsMatch.element;

  // 5. Fuzzy: count overlapping words, pick best
  let best: Element | null = null;
  let bestScore = 0;

  const qWordSet = new Set(qWords);
  for (const seg of segments) {
    const words = seg.text.toLowerCase().split(/\s+/);
    const score = words.filter(w => qWordSet.has(w)).length;
    if (score > bestScore) { bestScore = score; best = seg.element; }
  }

  return best;
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function labelOf(el: Element): string {
  return (
    el.getAttribute("aria-label")
    ?? (el as HTMLInputElement).value
    ?? el.textContent?.trim()
    ?? ""
  );
}

function tick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 50));
}
