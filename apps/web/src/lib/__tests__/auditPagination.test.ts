/**
 * Unit tests for auditPagination.ts (M79)
 *
 * Covers:
 *   initialAuditPaginationState — first-page state shape
 *   auditPaginationNext         — cursor advance, history push, no-op on null cursor
 *   auditPaginationPrev         — history pop, no-op on empty history
 *   auditPaginationReset        — returns clean first-page state
 *   canGoPrev                   — reflects history length
 *   canGoNext                   — reflects next_cursor presence
 *   auditPageSummaryText        — mode-appropriate display strings
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  type AuditPaginationState,
  initialAuditPaginationState,
  auditPaginationNext,
  auditPaginationPrev,
  auditPaginationReset,
  canGoPrev,
  canGoNext,
  auditPageSummaryText,
} from "../auditPagination";

// ── initialAuditPaginationState ───────────────────────────────────────────────

describe("initialAuditPaginationState", () => {
  it("returns activeCursor = null", () => {
    expect(initialAuditPaginationState().activeCursor).toBeNull();
  });

  it("returns empty cursorHistory", () => {
    expect(initialAuditPaginationState().cursorHistory).toHaveLength(0);
  });

  it("returns a new object each call", () => {
    expect(initialAuditPaginationState()).not.toBe(initialAuditPaginationState());
  });
});

// ── auditPaginationNext ───────────────────────────────────────────────────────

describe("auditPaginationNext", () => {
  const first = initialAuditPaginationState();

  it("sets activeCursor to nextCursor", () => {
    const next = auditPaginationNext(first, "cursor-abc");
    expect(next.activeCursor).toBe("cursor-abc");
  });

  it("pushes prior activeCursor onto cursorHistory", () => {
    const next = auditPaginationNext(first, "cursor-abc");
    expect(next.cursorHistory).toHaveLength(1);
    expect(next.cursorHistory[0]).toBeNull(); // first page had null cursor
  });

  it("chains correctly across two advances", () => {
    const s1 = auditPaginationNext(first, "c1");
    const s2 = auditPaginationNext(s1, "c2");
    expect(s2.activeCursor).toBe("c2");
    expect(s2.cursorHistory).toEqual([null, "c1"]);
  });

  it("returns state unchanged when nextCursor is null", () => {
    const result = auditPaginationNext(first, null);
    expect(result).toBe(first); // same reference
  });

  it("returns state unchanged when nextCursor is undefined", () => {
    const result = auditPaginationNext(first, undefined);
    expect(result).toBe(first);
  });

  it("returns state unchanged when nextCursor is empty string", () => {
    const result = auditPaginationNext(first, "");
    expect(result).toBe(first);
  });

  it("does not mutate the original state", () => {
    const original = initialAuditPaginationState();
    auditPaginationNext(original, "c1");
    expect(original.activeCursor).toBeNull();
    expect(original.cursorHistory).toHaveLength(0);
  });
});

// ── auditPaginationPrev ───────────────────────────────────────────────────────

describe("auditPaginationPrev", () => {
  it("returns state unchanged on empty history", () => {
    const state = initialAuditPaginationState();
    expect(auditPaginationPrev(state)).toBe(state);
  });

  it("restores activeCursor from the top of history", () => {
    const s0 = initialAuditPaginationState();
    const s1 = auditPaginationNext(s0, "c1");
    const back = auditPaginationPrev(s1);
    expect(back.activeCursor).toBeNull(); // back to first page
  });

  it("shrinks cursorHistory by one", () => {
    const s0 = initialAuditPaginationState();
    const s1 = auditPaginationNext(s0, "c1");
    const back = auditPaginationPrev(s1);
    expect(back.cursorHistory).toHaveLength(0);
  });

  it("chains correctly: next → next → prev → prev = initial", () => {
    const s0 = initialAuditPaginationState();
    const s1 = auditPaginationNext(s0, "c1");
    const s2 = auditPaginationNext(s1, "c2");
    const b1 = auditPaginationPrev(s2);
    const b0 = auditPaginationPrev(b1);
    expect(b0.activeCursor).toBeNull();
    expect(b0.cursorHistory).toHaveLength(0);
  });

  it("does not mutate the original state", () => {
    const s0 = initialAuditPaginationState();
    const s1 = auditPaginationNext(s0, "c1");
    const historyBefore = [...s1.cursorHistory];
    auditPaginationPrev(s1);
    expect(s1.cursorHistory).toEqual(historyBefore);
  });
});

// ── auditPaginationReset ──────────────────────────────────────────────────────

describe("auditPaginationReset", () => {
  it("returns activeCursor = null regardless of prior state", () => {
    expect(auditPaginationReset().activeCursor).toBeNull();
  });

  it("returns empty cursorHistory", () => {
    expect(auditPaginationReset().cursorHistory).toHaveLength(0);
  });

  it("clears deep history", () => {
    let state = initialAuditPaginationState();
    state = auditPaginationNext(state, "c1");
    state = auditPaginationNext(state, "c2");
    state = auditPaginationNext(state, "c3");
    const reset = auditPaginationReset();
    expect(reset.activeCursor).toBeNull();
    expect(reset.cursorHistory).toHaveLength(0);
  });
});

// ── canGoPrev ─────────────────────────────────────────────────────────────────

describe("canGoPrev", () => {
  it("false on initial state", () => {
    expect(canGoPrev(initialAuditPaginationState())).toBe(false);
  });

  it("true after one advance", () => {
    const state = auditPaginationNext(initialAuditPaginationState(), "c1");
    expect(canGoPrev(state)).toBe(true);
  });

  it("false after advance + prev (back to start)", () => {
    const s1 = auditPaginationNext(initialAuditPaginationState(), "c1");
    const back = auditPaginationPrev(s1);
    expect(canGoPrev(back)).toBe(false);
  });

  it("reflects history length: true iff length > 0", () => {
    const state: AuditPaginationState = {
      activeCursor: "cx",
      cursorHistory: [null, "c1"],
    };
    expect(canGoPrev(state)).toBe(true);
  });
});

// ── canGoNext ─────────────────────────────────────────────────────────────────

describe("canGoNext", () => {
  it("false for null", () => {
    expect(canGoNext(null)).toBe(false);
  });

  it("false for undefined", () => {
    expect(canGoNext(undefined)).toBe(false);
  });

  it("false for empty string", () => {
    expect(canGoNext("")).toBe(false);
  });

  it("true for a non-empty string", () => {
    expect(canGoNext("cursor-xyz")).toBe(true);
  });

  it("true for any non-empty opaque value", () => {
    expect(canGoNext("eyJvY2N1cnJlZF9hdCI6Ii4uLiIsImV2ZW50X2lkIjoiLi4uIn0")).toBe(true);
  });
});

// ── auditPageSummaryText ──────────────────────────────────────────────────────

describe("auditPageSummaryText", () => {
  it("returns 'No events' when count is 0", () => {
    expect(auditPageSummaryText(0, 0, false)).toBe("No events");
  });

  it("returns 'No events' when count is 0 even if total > 0", () => {
    // e.g. filter narrowed to 0 results on this page
    expect(auditPageSummaryText(0, 100, false)).toBe("No events");
  });

  it("includes count, total, and 'newest first'", () => {
    const text = auditPageSummaryText(50, 847, false);
    expect(text).toContain("50");
    expect(text).toContain("847");
    expect(text).toContain("newest first");
  });

  it("appends '· more available' when hasMore is true", () => {
    const text = auditPageSummaryText(50, 847, true);
    expect(text).toContain("more available");
  });

  it("does not append '· more available' when hasMore is false", () => {
    const text = auditPageSummaryText(12, 12, false);
    expect(text).not.toContain("more available");
  });

  it("uses singular 'event' when total is 1", () => {
    const text = auditPageSummaryText(1, 1, false);
    expect(text).toContain("1 event");
    expect(text).not.toContain("events");
  });

  it("uses plural 'events' when total > 1", () => {
    const text = auditPageSummaryText(2, 2, false);
    expect(text).toContain("events");
  });

  it("does not include page numbers", () => {
    const text = auditPageSummaryText(50, 847, true);
    expect(text).not.toMatch(/page \d+ of \d+/i);
  });

  it("returns a non-empty string for any positive count", () => {
    expect(auditPageSummaryText(1, 1000, true).length).toBeGreaterThan(0);
  });
});

// ── Round-trip navigation scenario ───────────────────────────────────────────

describe("cursor navigation round-trip", () => {
  it("next → next → prev → prev returns to initial state", () => {
    let state = initialAuditPaginationState();
    expect(canGoPrev(state)).toBe(false);

    state = auditPaginationNext(state, "cursor-page2");
    expect(state.activeCursor).toBe("cursor-page2");
    expect(canGoPrev(state)).toBe(true);

    state = auditPaginationNext(state, "cursor-page3");
    expect(state.activeCursor).toBe("cursor-page3");
    expect(state.cursorHistory).toHaveLength(2);

    state = auditPaginationPrev(state);
    expect(state.activeCursor).toBe("cursor-page2");
    expect(state.cursorHistory).toHaveLength(1);

    state = auditPaginationPrev(state);
    expect(state.activeCursor).toBeNull();
    expect(state.cursorHistory).toHaveLength(0);
    expect(canGoPrev(state)).toBe(false);
  });

  it("reset after navigation clears everything", () => {
    let state = initialAuditPaginationState();
    state = auditPaginationNext(state, "c1");
    state = auditPaginationNext(state, "c2");
    const reset = auditPaginationReset();
    expect(reset.activeCursor).toBeNull();
    expect(reset.cursorHistory).toHaveLength(0);
  });
});
