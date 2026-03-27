/**
 * apps/web — taskPayload utility tests (M41)
 *
 * Tests the pure payload formatting helpers in src/lib/taskPayload.ts
 * without requiring any browser/DOM environment.
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  truncateInstruction,
  formatContextValue,
  getContextEntries,
  INSTRUCTION_PREVIEW_LEN,
  CONTEXT_VALUE_PREVIEW_LEN,
} from "../taskPayload";

// ── truncateInstruction ────────────────────────────────────────────────────────

describe("truncateInstruction", () => {
  it("returns truncated=false when string fits within default limit", () => {
    const short = "hello world";
    const result = truncateInstruction(short);
    expect(result.preview).toBe(short);
    expect(result.truncated).toBe(false);
  });

  it("returns truncated=false when string is exactly the limit", () => {
    const exact = "a".repeat(INSTRUCTION_PREVIEW_LEN);
    const result = truncateInstruction(exact);
    expect(result.preview).toBe(exact);
    expect(result.truncated).toBe(false);
  });

  it("returns truncated=true when string exceeds default limit", () => {
    const long = "a".repeat(INSTRUCTION_PREVIEW_LEN + 1);
    const result = truncateInstruction(long);
    expect(result.truncated).toBe(true);
    expect(result.preview.length).toBeLessThanOrEqual(INSTRUCTION_PREVIEW_LEN);
  });

  it("breaks at a word boundary when a space falls in the last 20 %", () => {
    // "aaa...aaa word-rest" — single space just before the limit, no other spaces within window
    const prefix = "a".repeat(INSTRUCTION_PREVIEW_LEN - 5);
    const str = prefix + " wordrestofthetexthere";
    const result = truncateInstruction(str);
    expect(result.truncated).toBe(true);
    // Should cut at the space, not mid-word
    expect(result.preview).toBe(prefix);
  });

  it("breaks at a newline boundary when a newline falls in the last 20 %", () => {
    const prefix = "a".repeat(INSTRUCTION_PREVIEW_LEN - 3);
    const str = prefix + "\nmore text after newline";
    const result = truncateInstruction(str);
    expect(result.truncated).toBe(true);
    expect(result.preview).toBe(prefix.trimEnd());
  });

  it("cuts hard at maxLen when the only space is far from the limit", () => {
    // Single space at position 5, then the rest has no spaces
    const str = "hello" + "a".repeat(INSTRUCTION_PREVIEW_LEN + 50);
    const result = truncateInstruction(str);
    expect(result.truncated).toBe(true);
    // The space at position 5 is below the 80% threshold (240), so hard cut
    expect(result.preview.length).toBeLessThanOrEqual(INSTRUCTION_PREVIEW_LEN);
  });

  it("respects a custom maxLen parameter", () => {
    const str = "hello world, this is a longer string";
    const result = truncateInstruction(str, 10);
    expect(result.truncated).toBe(true);
    expect(result.preview.length).toBeLessThanOrEqual(10);
  });

  it("handles a string with no spaces (cuts hard at maxLen)", () => {
    const noSpaces = "x".repeat(INSTRUCTION_PREVIEW_LEN * 2);
    const result = truncateInstruction(noSpaces);
    expect(result.truncated).toBe(true);
    expect(result.preview.length).toBe(INSTRUCTION_PREVIEW_LEN);
  });

  it("handles an empty string", () => {
    const result = truncateInstruction("");
    expect(result.preview).toBe("");
    expect(result.truncated).toBe(false);
  });
});

// ── formatContextValue ────────────────────────────────────────────────────────

describe("formatContextValue", () => {
  it("returns 'null' for null", () => {
    expect(formatContextValue(null)).toBe("null");
  });

  it("returns '—' for undefined", () => {
    expect(formatContextValue(undefined)).toBe("—");
  });

  it("returns 'true' for true", () => {
    expect(formatContextValue(true)).toBe("true");
  });

  it("returns 'false' for false", () => {
    expect(formatContextValue(false)).toBe("false");
  });

  it("returns decimal string for number 0", () => {
    expect(formatContextValue(0)).toBe("0");
  });

  it("returns decimal string for positive number", () => {
    expect(formatContextValue(42)).toBe("42");
  });

  it("returns decimal string for negative number", () => {
    expect(formatContextValue(-3.14)).toBe("-3.14");
  });

  it("returns '(empty string)' for empty string", () => {
    expect(formatContextValue("")).toBe("(empty string)");
  });

  it("returns string verbatim when within limit", () => {
    expect(formatContextValue("hello")).toBe("hello");
  });

  it("returns string verbatim when exactly at default limit", () => {
    const exact = "a".repeat(CONTEXT_VALUE_PREVIEW_LEN);
    expect(formatContextValue(exact)).toBe(exact);
  });

  it("truncates string with ellipsis when over limit", () => {
    const long = "a".repeat(CONTEXT_VALUE_PREVIEW_LEN + 10);
    const result = formatContextValue(long);
    expect(result.endsWith("…")).toBe(true);
    expect(result.length).toBeLessThanOrEqual(CONTEXT_VALUE_PREVIEW_LEN);
  });

  it("respects custom maxLen for string", () => {
    const result = formatContextValue("hello world", 5);
    expect(result).toBe("hell…");
  });

  it("returns '[]' for empty array", () => {
    expect(formatContextValue([])).toBe("[]");
  });

  it("inlines a short array as JSON", () => {
    const arr = [1, 2, 3];
    expect(formatContextValue(arr)).toBe("[1,2,3]");
  });

  it("collapses a long array to '[N items]'", () => {
    // 30 items produce ~291 chars of JSON which exceeds the 200-char default limit
    const arr = Array.from({ length: 30 }, (_, i) => `item-${i}`);
    const result = formatContextValue(arr);
    expect(result).toBe("[30 items]");
  });

  it("uses singular 'item' for a single-element array that is too long", () => {
    const arr = ["a".repeat(CONTEXT_VALUE_PREVIEW_LEN + 10)];
    const result = formatContextValue(arr);
    expect(result).toBe("[1 item]");
  });

  it("returns '{}' for empty object", () => {
    expect(formatContextValue({})).toBe("{}");
  });

  it("inlines a small object as JSON", () => {
    const obj = { a: 1 };
    expect(formatContextValue(obj)).toBe('{"a":1}');
  });

  it("collapses a large object to '{N keys}'", () => {
    const obj: Record<string, string> = {};
    for (let i = 0; i < 30; i++) obj[`key${i}`] = "value".repeat(10);
    const result = formatContextValue(obj);
    expect(result).toBe("{30 keys}");
  });

  it("uses singular 'key' for a single-key object that is too large to inline", () => {
    const obj = { longKey: "x".repeat(CONTEXT_VALUE_PREVIEW_LEN + 10) };
    const result = formatContextValue(obj);
    expect(result).toBe("{1 key}");
  });
});

// ── getContextEntries ─────────────────────────────────────────────────────────

describe("getContextEntries", () => {
  it("returns empty array for empty context", () => {
    expect(getContextEntries({})).toEqual([]);
  });

  it("returns one entry for a single key", () => {
    const entries = getContextEntries({ name: "Alice" });
    expect(entries).toHaveLength(1);
    expect(entries[0].key).toBe("name");
    expect(entries[0].value).toBe("Alice");
  });

  it("marks isLong=false for a short string value", () => {
    const entries = getContextEntries({ greeting: "hello" });
    expect(entries[0].isLong).toBe(false);
  });

  it("marks isLong=true for a string exceeding maxValueLen", () => {
    const longVal = "x".repeat(CONTEXT_VALUE_PREVIEW_LEN + 1);
    const entries = getContextEntries({ note: longVal });
    expect(entries[0].isLong).toBe(true);
  });

  it("marks isLong=true when array is summarised", () => {
    const arr = Array.from({ length: 50 }, (_, i) => `item-${i}-long-value`);
    const entries = getContextEntries({ items: arr });
    expect(entries[0].isLong).toBe(true);
    expect(entries[0].value).toMatch(/^\[\d+ items?\]$/);
  });

  it("marks isLong=true when object is summarised", () => {
    const obj: Record<string, string> = {};
    for (let i = 0; i < 20; i++) obj[`k${i}`] = "value".repeat(5);
    const entries = getContextEntries({ meta: obj });
    expect(entries[0].isLong).toBe(true);
    expect(entries[0].value).toMatch(/^\{\d+ keys?\}$/);
  });

  it("marks isLong=false for a small inlined object", () => {
    const entries = getContextEntries({ opts: { a: 1 } });
    expect(entries[0].isLong).toBe(false);
    expect(entries[0].value).toBe('{"a":1}');
  });

  it("marks isLong=false for null value", () => {
    const entries = getContextEntries({ x: null });
    expect(entries[0].value).toBe("null");
    expect(entries[0].isLong).toBe(false);
  });

  it("preserves key order from the input object", () => {
    const ctx = { z: 1, a: 2, m: 3 };
    const keys = getContextEntries(ctx).map((e) => e.key);
    expect(keys).toEqual(["z", "a", "m"]);
  });

  it("handles multiple entries of mixed types", () => {
    const ctx = {
      name: "Alice",
      count: 7,
      active: true,
      config: null,
    };
    const entries = getContextEntries(ctx);
    expect(entries).toHaveLength(4);
    expect(entries.find((e) => e.key === "name")?.value).toBe("Alice");
    expect(entries.find((e) => e.key === "count")?.value).toBe("7");
    expect(entries.find((e) => e.key === "active")?.value).toBe("true");
    expect(entries.find((e) => e.key === "config")?.value).toBe("null");
  });

  it("respects a custom maxValueLen", () => {
    const entries = getContextEntries({ msg: "hello world" }, 5);
    expect(entries[0].value).toBe("hell…");
    expect(entries[0].isLong).toBe(true);
  });
});
