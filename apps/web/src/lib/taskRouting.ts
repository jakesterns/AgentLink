/**
 * AgentLink — task routing/budget hint formatting helpers (M42)
 *
 * Pure functions for rendering Task.budget_hints on the detail page.
 * No I/O, no React — safe in both server and client contexts.
 *
 * Design properties:
 *  - Pure: same input always produces the same output.
 *  - Key-aware: recognises common unit suffixes (USD, ms, tokens, …).
 *  - Null-safe: filters absent values and accepts null/undefined hints.
 *  - Testable: all behaviour is driven by the function arguments alone.
 */

import { formatContextValue } from "./taskPayload";

// ── Types ─────────────────────────────────────────────────────────────────────

/** A single processed budget/routing hint entry ready for display. */
export interface BudgetHintEntry {
  /** Raw key from the budget_hints object (e.g. "max_cost_usd"). */
  key: string;
  /** Human-readable label (e.g. "Max Cost (USD)"). */
  label: string;
  /** Formatted value string (e.g. "$0.25"). */
  value: string;
}

// ── Key humanization ──────────────────────────────────────────────────────────

/** Known unit suffixes and their parenthesised display labels. */
const UNIT_SUFFIXES: [suffix: string, display: string][] = [
  ["_usd",    " (USD)"],
  ["_ms",     " (ms)"],
  ["_tokens", " (tokens)"],
  ["_chars",  " (chars)"],
  ["_bytes",  " (bytes)"],
];

/**
 * Convert a snake_case budget hint key into a compact human-readable label.
 *
 * Known unit suffixes are stripped from the snake_case base and appended
 * in parentheses.  The remaining words are title-cased.
 *
 * Examples:
 *   "max_cost_usd"    → "Max Cost (USD)"
 *   "max_tokens"      → "Max Tokens (tokens)"
 *   "max_latency_ms"  → "Max Latency (ms)"
 *   "priority_cap"    → "Priority Cap"
 *   "retry_budget"    → "Retry Budget"
 */
export function humanizeBudgetKey(key: string): string {
  let base = key;
  let unit = "";

  for (const [suffix, display] of UNIT_SUFFIXES) {
    if (key.endsWith(suffix)) {
      base = key.slice(0, key.length - suffix.length);
      unit = display;
      break;
    }
  }

  const titled = base
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

  return titled + unit;
}

// ── Value formatting ──────────────────────────────────────────────────────────

/**
 * Format a budget hint value with key-aware display.
 *
 * Number formatting rules (applied when `value` is a number):
 *  - `_usd`    suffix → "$N.NN"   (two decimal places)
 *  - `_ms`     suffix → "N ms"    (locale-formatted integer)
 *  - `_tokens` suffix → "N tokens"
 *  - `_chars`  suffix → "N chars"
 *  - `_bytes`  suffix → human-readable size (B / KB / MB)
 *  - all other numbers → locale-formatted integer/decimal
 *
 * Non-number values fall back to `formatContextValue` from taskPayload.ts.
 */
export function formatBudgetValue(key: string, value: unknown): string {
  if (typeof value === "number") {
    if (key.endsWith("_usd")) {
      return `$${value.toFixed(2)}`;
    }
    if (key.endsWith("_ms")) {
      return `${value.toLocaleString()} ms`;
    }
    if (key.endsWith("_tokens")) {
      return `${value.toLocaleString()} tokens`;
    }
    if (key.endsWith("_chars")) {
      return `${value.toLocaleString()} chars`;
    }
    if (key.endsWith("_bytes")) {
      if (value < 1_024) return `${value} B`;
      if (value < 1_048_576) return `${(value / 1_024).toFixed(1)} KB`;
      return `${(value / 1_048_576).toFixed(2)} MB`;
    }
    // Generic number: locale-formatted, preserves decimals.
    return value.toLocaleString();
  }

  return formatContextValue(value, 200);
}

// ── Entry list ────────────────────────────────────────────────────────────────

/**
 * Convert a budget_hints object into an ordered list of display-ready entries.
 *
 * - Returns `[]` when `hints` is null, undefined, or an empty object.
 * - Entries whose value is `null` or `undefined` are excluded (they carry no
 *   operator-useful information).
 * - Order is preserved from the original object.
 */
export function getBudgetHintEntries(
  hints: Record<string, unknown> | null | undefined,
): BudgetHintEntry[] {
  if (!hints) return [];
  return Object.entries(hints)
    .filter(([, val]) => val !== null && val !== undefined)
    .map(([key, val]) => ({
      key,
      label: humanizeBudgetKey(key),
      value: formatBudgetValue(key, val),
    }));
}
