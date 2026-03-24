/**
 * AgentLink — task payload formatting helpers (M41)
 *
 * Pure functions for formatting TaskPayload fields for the task detail page.
 * No I/O, no React — safe to use in both server and client contexts.
 *
 * Design properties:
 *  - Pure: same input always produces same output.
 *  - No I/O: all limits are parameterised for testability.
 *  - Compact: produce the shortest representation that conveys meaning.
 *  - Safe: never throws — falls back to a generic string for unknown types.
 */

// ── Constants ─────────────────────────────────────────────────────────────────

/** Default character limit for instruction preview on the task detail page. */
export const INSTRUCTION_PREVIEW_LEN = 300;

/** Default character limit per context value in the compact context display. */
export const CONTEXT_VALUE_PREVIEW_LEN = 200;

// ── Instruction truncation ────────────────────────────────────────────────────

/**
 * Truncate an instruction string to a bounded preview.
 *
 * When the instruction fits within `maxLen`, it is returned as-is.
 * When it must be truncated, the function prefers to break at a word
 * boundary (space or newline) found within the last 20 % of the limit —
 * this avoids splits mid-word while keeping the preview as full as possible.
 * If no suitable boundary exists in that range the string is cut hard at
 * `maxLen`.
 *
 * @returns `{ preview, truncated }` — `truncated` is false when the full
 *          string fits; true when it was shortened.
 */
export function truncateInstruction(
  instruction: string,
  maxLen: number = INSTRUCTION_PREVIEW_LEN,
): { preview: string; truncated: boolean } {
  if (instruction.length <= maxLen) {
    return { preview: instruction, truncated: false };
  }
  // Look for a whitespace boundary in the last 20 % of the allowed window.
  const minBreak = Math.floor(maxLen * 0.8);
  const spaceIdx   = instruction.lastIndexOf(" ", maxLen);
  const newlineIdx = instruction.lastIndexOf("\n", maxLen);
  const boundaryIdx = Math.max(spaceIdx, newlineIdx);
  const breakAt = boundaryIdx >= minBreak ? boundaryIdx : maxLen;
  return { preview: instruction.slice(0, breakAt).trimEnd(), truncated: true };
}

// ── Context value formatting ──────────────────────────────────────────────────

/**
 * Format a single context value as a compact, bounded human-readable string.
 *
 * Rules:
 *  - `null`      → "null"
 *  - `undefined` → "—"
 *  - boolean     → "true" / "false"
 *  - number      → decimal string
 *  - string      → verbatim up to `maxLen`, then trimmed with "…"
 *  - empty string → "(empty string)"
 *  - array       → inline JSON if it fits; otherwise "[N items]"
 *  - object      → inline JSON if it fits; otherwise "{N keys}"
 *  - other       → String(value)
 */
export function formatContextValue(
  value: unknown,
  maxLen: number = CONTEXT_VALUE_PREVIEW_LEN,
): string {
  if (value === null) return "null";
  if (value === undefined) return "—";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);

  if (typeof value === "string") {
    if (value.length === 0) return "(empty string)";
    if (value.length <= maxLen) return value;
    return value.slice(0, maxLen - 1) + "…";
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const inline = JSON.stringify(value);
    if (inline.length <= maxLen) return inline;
    return `[${value.length} item${value.length === 1 ? "" : "s"}]`;
  }

  if (typeof value === "object" && value !== null) {
    const keys = Object.keys(value as object);
    if (keys.length === 0) return "{}";
    const inline = JSON.stringify(value);
    if (inline.length <= maxLen) return inline;
    return `{${keys.length} ${keys.length === 1 ? "key" : "keys"}}`;
  }

  return String(value);
}

// ── Context entry list ────────────────────────────────────────────────────────

/** A single processed context entry ready for display. */
export interface ContextEntry {
  /** The context object key. */
  key: string;
  /** Formatted, bounded value string for rendering. */
  value: string;
  /**
   * True when the raw value was truncated or collapsed into a summary form
   * (e.g. "[5 items]", "{3 keys}", "some long text…").  Use to visually
   * de-emphasise the value or hint that full content is not shown.
   */
  isLong: boolean;
}

/**
 * Convert a context object into an ordered list of display-ready entries.
 *
 * Each value is passed through `formatContextValue` with `maxValueLen`.
 * `isLong` is set on any entry whose raw value exceeds `maxValueLen` or that
 * was collapsed into a summary form like "[N items]" / "{N keys}".
 */
export function getContextEntries(
  context: Record<string, unknown>,
  maxValueLen: number = CONTEXT_VALUE_PREVIEW_LEN,
): ContextEntry[] {
  return Object.entries(context).map(([key, val]) => {
    const formatted = formatContextValue(val, maxValueLen);

    // Detect whether the value was summarised or truncated.
    let rawLen: number;
    if (val === null || val === undefined) {
      rawLen = 0;
    } else if (typeof val === "string") {
      rawLen = val.length;
    } else {
      rawLen = JSON.stringify(val)?.length ?? 0;
    }

    const isSummary =
      /^\[\d+ items?\]$/.test(formatted) || /^\{\d+ keys?\}$/.test(formatted);
    const isLong = rawLen > maxValueLen || formatted.endsWith("…") || isSummary;

    return { key, value: formatted, isLong };
  });
}
