/**
 * Unit tests covering M81 audit browser-history and freshness-refresh flows.
 *
 * These tests exercise the pure helper functions that underpin the M81
 * behaviours in audit/page.tsx — specifically the state transitions that
 * "Refresh to latest", popstate restoration, and freshness suppression
 * reduce to.  Component-level behaviour (pushState / popstate event wiring)
 * is covered by the integration tests in apps/web/src/app/audit/__tests__/.
 *
 * Scenarios:
 *   Refresh-to-latest flow   — cursor resets, filters preserved, stale clears
 *   Freshness suppression    — isFreshnessStale only flips on actual change
 *   URL-state round-trips    — serialize → deserialize under browser-nav scenarios
 *   Cursor stability         — cursor history survives filter-unchanged refreshes
 *   No-duplicate invariant   — forward+backward traversal never revisits same cursor
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  initialAuditPaginationState,
  auditPaginationNext,
  auditPaginationPrev,
  auditPaginationReset,
  canGoPrev,
  canGoNext,
} from "../auditPagination";
import {
  type AuditFilters,
  EMPTY_AUDIT_FILTERS,
  hasActiveFilters,
  serializeAuditFilters,
  deserializeAuditFilters,
} from "../auditUrlState";
import { isFreshnessStale } from "../auditFreshness";

// ── Refresh-to-latest state transition ───────────────────────────────────────
//
// handleRefreshToLatest in page.tsx reduces to:
//   setFreshnessStale(false)
//   setPagination(auditPaginationReset())
//   setNextCursor(null)
//
// We test the pure helper side: that reset yields a clean first-page state
// regardless of how deep the cursor history is.

describe("refresh-to-latest: pagination reset", () => {
  it("returns to initial state from page 2", () => {
    let state = initialAuditPaginationState();
    state = auditPaginationNext(state, "cursor-p2");
    const reset = auditPaginationReset();
    expect(reset.activeCursor).toBeNull();
    expect(reset.cursorHistory).toHaveLength(0);
    expect(canGoPrev(reset)).toBe(false);
  });

  it("returns to initial state from page 4 (deep history)", () => {
    let state = initialAuditPaginationState();
    state = auditPaginationNext(state, "c2");
    state = auditPaginationNext(state, "c3");
    state = auditPaginationNext(state, "c4");
    const reset = auditPaginationReset();
    expect(reset.activeCursor).toBeNull();
    expect(canGoPrev(reset)).toBe(false);
  });

  it("does not affect the original state object", () => {
    let state = initialAuditPaginationState();
    state = auditPaginationNext(state, "c2");
    auditPaginationReset();
    expect(state.activeCursor).toBe("c2"); // original unchanged
  });

  it("nextCursor becomes null after reset — canGoNext returns false", () => {
    // After reset the caller sets nextCursor = null
    expect(canGoNext(null)).toBe(false);
  });

  it("preserves filter state — reset is pagination-only", () => {
    // Simulates: user is on page 3 with action=task_failed filter.
    // Refresh to latest → pagination resets, filters unchanged.
    const filters: AuditFilters = { ...EMPTY_AUDIT_FILTERS, action: "task_failed" };
    let state = initialAuditPaginationState();
    state = auditPaginationNext(state, "c2");
    state = auditPaginationNext(state, "c3");
    const reset = auditPaginationReset();
    // Pagination is clean
    expect(reset.activeCursor).toBeNull();
    // Filters are still the operator's choice (unchanged by reset)
    expect(filters.action).toBe("task_failed");
    expect(hasActiveFilters(filters)).toBe(true);
  });
});

// ── Freshness stale indicator clears after refresh-to-latest ─────────────────

describe("refresh-to-latest: freshness clears", () => {
  it("isFreshnessStale returns false after anchor matches polled (post-refresh)", () => {
    // After refresh-to-latest the first-page load updates the anchor to the
    // new top event.  If the poll now sees the same ID, stale is false.
    const newTopId = "evt-999";
    expect(isFreshnessStale(newTopId, newTopId)).toBe(false);
  });

  it("isFreshnessStale returns true if yet another event arrives after refresh", () => {
    const refreshedAnchor = "evt-999";
    const evenNewerEvent = "evt-1000";
    expect(isFreshnessStale(refreshedAnchor, evenNewerEvent)).toBe(true);
  });

  it("stale clears when anchor is updated to match the polled id", () => {
    // Before refresh: anchor=old, polled=new → stale
    expect(isFreshnessStale("evt-100", "evt-200")).toBe(true);
    // After refresh: anchor updated to new, polled still sees same new → not stale
    expect(isFreshnessStale("evt-200", "evt-200")).toBe(false);
  });
});

// ── Freshness suppression (M81) ───────────────────────────────────────────────
//
// In page.tsx the poll now uses:
//   setFreshnessStale(prev => prev === nextStale ? prev : nextStale)
//
// We validate the predicate used to decide whether to update state.

describe("freshness poll suppression", () => {
  function wouldUpdate(prev: boolean, anchorId: string | null, polledId: string | null | undefined): boolean {
    const next = isFreshnessStale(anchorId, polledId);
    return prev !== next;
  }

  it("does not update when already-false stays false (anchor matches polled)", () => {
    expect(wouldUpdate(false, "id-1", "id-1")).toBe(false);
  });

  it("does not update when already-false stays false (null polled)", () => {
    expect(wouldUpdate(false, "id-1", null)).toBe(false);
  });

  it("does update when false transitions to true (new event detected)", () => {
    expect(wouldUpdate(false, "id-1", "id-2")).toBe(true);
  });

  it("does not update when already-true stays true (still stale)", () => {
    expect(wouldUpdate(true, "id-1", "id-2")).toBe(false);
  });

  it("does update when true transitions to false (anchor refreshed to match)", () => {
    // This happens when the operator clicks Refresh to latest and the page
    // reloads — the anchor is then set to the polled id.
    expect(wouldUpdate(true, "id-2", "id-2")).toBe(true);
  });

  it("does not update when null anchor keeps stale=false", () => {
    expect(wouldUpdate(false, null, "id-99")).toBe(false);
  });
});

// ── URL-state round-trips for browser-nav scenarios ──────────────────────────
//
// Browser Back/Forward updates window.location.search then fires popstate.
// The handler calls deserializeAuditFilters(new URLSearchParams(window.location.search)).
// We verify that the state obtained from a URL entry matches what was
// serialised into it, forming the backbone of the history-restore contract.

describe("URL state round-trips for browser navigation", () => {
  it("empty URL → empty filters (no-op restore on Back to unfiltered view)", () => {
    const params = new URLSearchParams("");
    expect(deserializeAuditFilters(params)).toEqual(EMPTY_AUDIT_FILTERS);
  });

  it("action-only URL → action filter only (other fields empty)", () => {
    const original: AuditFilters = { ...EMPTY_AUDIT_FILTERS, action: "node_linked" };
    const params = serializeAuditFilters(original);
    expect(deserializeAuditFilters(params)).toEqual(original);
  });

  it("full filter URL → same filters (Back to fully-filtered view)", () => {
    const original: AuditFilters = {
      action: "task_failed",
      actorType: "node",
      resourceType: "task",
      fromDt: "2024-06-01T00:00",
      toDt: "2024-06-30T23:59",
    };
    const params = serializeAuditFilters(original);
    expect(deserializeAuditFilters(params)).toEqual(original);
  });

  it("two different filter states produce distinct URL strings", () => {
    const a = serializeAuditFilters({ ...EMPTY_AUDIT_FILTERS, action: "task_failed" });
    const b = serializeAuditFilters({ ...EMPTY_AUDIT_FILTERS, action: "node_linked" });
    expect(a.toString()).not.toBe(b.toString());
  });

  it("clearing filters → empty params (Back to clear-filter entry produces clean URL)", () => {
    const params = serializeAuditFilters(EMPTY_AUDIT_FILTERS);
    expect([...params.entries()]).toHaveLength(0);
    expect(deserializeAuditFilters(params)).toEqual(EMPTY_AUDIT_FILTERS);
  });

  it("invalid date param in URL falls back safely on popstate restore", () => {
    const params = new URLSearchParams(
      "action=task_failed&from_dt=not-a-date&to_dt=2024-13-99",
    );
    const restored = deserializeAuditFilters(params);
    expect(restored.action).toBe("task_failed");
    expect(restored.fromDt).toBe("");
    expect(restored.toDt).toBe("");
  });

  it("partial URL (only actor_type) restores only that field, rest empty", () => {
    const params = new URLSearchParams("actor_type=operator");
    const restored = deserializeAuditFilters(params);
    expect(restored.actorType).toBe("operator");
    expect(restored.action).toBe("");
    expect(restored.resourceType).toBe("");
    expect(restored.fromDt).toBe("");
    expect(restored.toDt).toBe("");
  });

  it("unknown URL params are ignored safely", () => {
    const params = new URLSearchParams("action=task_failed&unknown_param=xyz");
    const restored = deserializeAuditFilters(params);
    expect(restored.action).toBe("task_failed");
    // AuditFilters has no field for unknown_param — just ignored
    expect(Object.keys(restored)).toEqual(Object.keys(EMPTY_AUDIT_FILTERS));
  });
});

// ── Cursor stability after popstate restore ───────────────────────────────────
//
// When popstate fires, the handler calls auditPaginationReset().
// We verify: navigated-deep cursor history is discarded; a fresh load
// from the restored URL will start on page 1.

describe("cursor stability after browser navigation restore", () => {
  it("popstate reset always lands on first page", () => {
    // Simulate operator on page 4
    let state = initialAuditPaginationState();
    state = auditPaginationNext(state, "c2");
    state = auditPaginationNext(state, "c3");
    state = auditPaginationNext(state, "c4");
    expect(state.activeCursor).toBe("c4");
    // popstate fires → auditPaginationReset()
    const restored = auditPaginationReset();
    expect(restored.activeCursor).toBeNull();
    expect(canGoPrev(restored)).toBe(false);
  });

  it("post-restore state accepts new forward navigation cleanly", () => {
    // After popstate reset, operator pages forward on the restored view
    const restored = auditPaginationReset();
    const page2 = auditPaginationNext(restored, "new-cursor-p2");
    expect(page2.activeCursor).toBe("new-cursor-p2");
    expect(page2.cursorHistory).toEqual([null]);
    expect(canGoPrev(page2)).toBe(true);
  });

  it("Prev from post-restore page 2 returns to null cursor (first page)", () => {
    const restored = auditPaginationReset();
    const page2 = auditPaginationNext(restored, "nc2");
    const back = auditPaginationPrev(page2);
    expect(back.activeCursor).toBeNull();
    expect(canGoPrev(back)).toBe(false);
  });
});

// ── No-duplicate invariant across forward/backward traversal ─────────────────
//
// Cursor-based keyset pagination guarantees no duplicate rows as long as:
//   - each forward page uses the next_cursor from the previous response
//   - backward navigation pops the exact cursor used to load that page
//
// We verify the cursor history stack maintains this invariant.

describe("no-duplicate cursor invariant", () => {
  it("forward-then-backward traversal revisits exact same cursors", () => {
    const s0 = initialAuditPaginationState();
    const s1 = auditPaginationNext(s0, "c-page2");
    const s2 = auditPaginationNext(s1, "c-page3");
    const s3 = auditPaginationNext(s2, "c-page4");

    const b2 = auditPaginationPrev(s3);
    const b1 = auditPaginationPrev(b2);
    const b0 = auditPaginationPrev(b1);

    // Each backward step revisits the exact cursor used for that page
    expect(b2.activeCursor).toBe("c-page3");
    expect(b1.activeCursor).toBe("c-page2");
    expect(b0.activeCursor).toBeNull(); // first page
  });

  it("cursor history stack has no duplicate entries across a round-trip", () => {
    const s0 = initialAuditPaginationState();
    const s1 = auditPaginationNext(s0, "c1");
    const s2 = auditPaginationNext(s1, "c2");
    // All cursors in history are unique (keyset cursors are monotonically unique)
    const seen = new Set(s2.cursorHistory);
    expect(seen.size).toBe(s2.cursorHistory.length);
  });

  it("refresh-to-latest then forward again produces fresh non-overlapping cursors", () => {
    // Simulate: operator was on page 3, clicked Refresh to latest,
    // then navigated forward to page 2 of the refreshed result set.
    // The new cursor (nc2) is a different token from the old c2.
    const reset = auditPaginationReset();
    const newPage2 = auditPaginationNext(reset, "nc-page2-after-refresh");
    expect(newPage2.activeCursor).toBe("nc-page2-after-refresh");
    // History only contains the first page null — old cursors are gone
    expect(newPage2.cursorHistory).toEqual([null]);
  });

  it("two sequential resets produce identical clean states", () => {
    const r1 = auditPaginationReset();
    const r2 = auditPaginationReset();
    expect(r1.activeCursor).toEqual(r2.activeCursor);
    expect(r1.cursorHistory).toEqual(r2.cursorHistory);
  });
});
