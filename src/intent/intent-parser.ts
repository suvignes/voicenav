/**
 * Intent parser — maps a raw transcript string to a NavigationIntent.
 *
 * Two-pass strategy:
 *  1. Exact match — transcript IS the command (most reliable)
 *  2. Fuzzy match — transcript CONTAINS a command keyword (handles
 *     extra words from STT noise, e.g. "put it scroll down" → scroll down)
 *
 * If neither pass matches, returns { type: "unknown" } which triggers
 * the LLM fallback in the service worker.
 */

import type { NavigationIntent, AriaRole } from "../shared/messages.js";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function norm(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[.,!?]+$/, "")
    // Collapse repeated phrases: "go down go down go down" → "go down"
    .replace(/(\b\w+(?:\s+\w+)?\b)(?:\s*,?\s*\1)+/gi, "$1");
}

// ─── Role mapping ─────────────────────────────────────────────────────────────

const ROLE_MAP: Record<string, AriaRole> = {
  button: "button", buttons: "button",
  link: "link", links: "link",
  input: "input", field: "input", textbox: "input",
  checkbox: "checkbox",
  radio: "radio",
  heading: "heading", header: "heading", headline: "heading",
  landmark: "landmark",
  item: "listitem", "list item": "listitem",
  menu: "menuitem", "menu item": "menuitem",
};

function parseRole(word: string): AriaRole | undefined {
  return ROLE_MAP[word?.toLowerCase()];
}

// ─── Command patterns ─────────────────────────────────────────────────────────

type Rule = [RegExp, (m: RegExpMatchArray) => NavigationIntent];

// Patterns that work in both exact and fuzzy mode (no ^ $ anchors)
const COMMANDS: Rule[] = [
  // Stop / cancel
  [/\b(stop|cancel|quiet|silence|shut up|be quiet|pause)\b/, () => ({ type: "stop" })],

  // Read commands
  [/\bread (the )?(page|everything|all|content)\b/, () => ({ type: "read_page" })],
  [/\bread (the )?(heading|headline|title)\b/, () => ({ type: "read_heading" })],
  [/\bread (the )?(selection|selected|highlighted)\b/, () => ({ type: "read_selection" })],

  // Scroll — top/bottom
  [/\b(scroll |go |move )?(to the? )?(top|very top|beginning)\b/, () => ({ type: "scroll", direction: "top" })],
  [/\b(scroll |go |move )?(to the? )?(bottom|very bottom|end)\b/, () => ({ type: "scroll", direction: "bottom" })],

  // Scroll — up/down (many aliases, including "hold" which Whisper
  // sometimes produces instead of "scroll")
  [/\b(scroll |go |move |page |hold )?(up|upward)(?: (\d+))?\b/, m => ({
    type: "scroll", direction: "up", amount: m[3] ? parseInt(m[3]) : undefined,
  })],
  [/\b(scroll |go |move |page |hold )?(down|downward)(?: (\d+))?\b/, m => ({
    type: "scroll", direction: "down", amount: m[3] ? parseInt(m[3]) : undefined,
  })],

  // Navigate history
  [/\bgo back\b/, () => ({ type: "go_back" })],
  [/\bgo forward\b/, () => ({ type: "go_forward" })],

  // Focus next/prev with optional role filter
  [/\b(next|forward) (\w+)\b/, m => ({
    type: "focus_next", role: parseRole(m[2]),
  })],
  [/\b(previous|prev) (\w+)\b/, m => ({
    type: "focus_prev", role: parseRole(m[2]),
  })],
  [/\bnext\b/, () => ({ type: "focus_next" })],
  [/\b(previous|prev)\b/, () => ({ type: "focus_prev" })],

  // Click / activate (must be near the end to avoid false positives)
  [/\b(click|press|tap|activate|select|hit) (.+)/, m => ({
    type: "click", target: m[2].trim().replace(/[.,!?]+$/, ""),
  })],

  // Follow link
  [/\b(follow|open|go to|visit) (?:the )?(?:link )?(.+)/, m => ({
    type: "follow_link", label: m[2].trim().replace(/[.,!?]+$/, ""),
  })],

  // Fill form field: "fill email with test@example.com"
  [/\bfill (\w[\w\s]*?) with (.+)/, m => ({
    type: "fill_field",
    field: m[1].trim(),
    value: m[2].trim().replace(/[.,!?]+$/, ""),
  })],

  // Submit form
  [/\b(submit|send|submit form|send form)\b/, () => ({ type: "submit_form" })],
];

// ─── Parser ───────────────────────────────────────────────────────────────────

export function parseIntent(transcript: string): NavigationIntent {
  const t = norm(transcript);

  for (const [pattern, factory] of COMMANDS) {
    const m = t.match(pattern);
    if (m) return factory(m);
  }

  return { type: "unknown", transcript };
}
