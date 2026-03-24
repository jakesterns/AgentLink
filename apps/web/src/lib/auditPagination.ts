/**
 * AgentLink Web — audit pagination helpers (M79)
 *
 * Pure, React-free helpers for cursor-based audit pagination state.
 * Extracted so the logic can be unit-tested without a browser or component tree.
 *
 * Pagination model (M78/M79):
 *   The audit log uses keyset pagination.  The server returns an opaque
 *   `next_cursor` string when more rows exist past the current page.
 *   Callers pass `next_cursor` back as `cursor` to advance forward.
 *
 *   Backward navigation is supported via a cursor history stack:
 *     - cursorHistory[i] = the cursor used to fetch page i+1
 *     - activeCursor = the cursor used to fetch the currently displayed page
 *       (null = first page, no cursor sent)
 *
 * Exports (M79):
 *   AuditPaginationState — state shape for the audit pagination machinery
 *   initialAuditPaginationState() — factory for a first-page state
 *   auditPaginationNext(state, nextCursor) — advance to next page
 *   auditPaginationPrev(state) — go back one page
 *   auditPaginationReset() — reset to first page (e.g. on filter change)
 *   auditPageSummaryText(count, total, hasMore) — mode-appropriate status line
 *   canGoPrev(state) — whether backward navigation is available
 *   canGoNext(nextCursor) — whether forward navigation is available
 */

// ── Types ─────────────────────────────────────────────────────────────────────

/**
 * The pagination state carried by the audit page component.
 *
 * activeCursor: the cursor sent to obtain the currently displayed page.
 *   null = first page (no cursor param sent to the server).
 *
 * cursorHistory: stack of cursors used to reach each prior page.
 *   Entry 0 = cursor for page 1 (always null).
 *   Entry N = cursor that was active when the user advanced to page N+1.
 *   Length == number of pages the user can go back to.
 */
export interface AuditPaginationState {
  /** Cursor sent for the current page fetch (null = first page). */
  activeCursor: string | null;
  /** Stack of cursors enabling backward navigation. */
  cursorHistory: ReadonlyArray<string | null>;
}

// ── Factory ───────────────────────────────────────────────────────────────────

/** Return the initial (first-page, no cursor) pagination state. */
export function initialAuditPaginationState(): AuditPaginationState {
  return { activeCursor: null, cursorHistory: [] };
}

// ── State transitions ─────────────────────────────────────────────────────────

/**
 * Advance to the next page using `nextCursor` from the last server response.
 *
 * Pushes the current activeCursor onto cursorHistory (enabling a future Prev),
 * then sets activeCursor = nextCursor.
 *
 * Returns the original state unchanged if nextCursor is null/undefined
 * (no further pages — caller should guard with canGoNext before calling).
 */
export function auditPaginationNext(
  state: AuditPaginationState,
  nextCursor: string | null | undefined,
): AuditPaginationState {
  if (!nextCursor) return state;
  return {
    activeCursor: nextCursor,
    cursorHistory: [...state.cursorHistory, state.activeCursor],
  };
}

/**
 * Go back one page by popping the cursor history stack.
 *
 * Returns the original state unchanged if cursorHistory is empty
 * (already on the first page — caller should guard with canGoPrev before calling).
 */
export function auditPaginationPrev(
  state: AuditPaginationState,
): AuditPaginationState {
  if (state.cursorHistory.length === 0) return state;
  const history = [...state.cursorHistory];
  const prevCursor = history.pop() ?? null;
  return { activeCursor: prevCursor, cursorHistory: history };
}

/**
 * Reset pagination to the first page.
 *
 * Call whenever filters change so the cursor stack is cleared and the first
 * page is fetched without a cursor.
 */
export function auditPaginationReset(): AuditPaginationState {
  return initialAuditPaginationState();
}

// ── Navigation availability ───────────────────────────────────────────────────

/** True when backward navigation is possible (not on the first page). */
export function canGoPrev(state: AuditPaginationState): boolean {
  return state.cursorHistory.length > 0;
}

/** True when the server returned a non-null next_cursor (more rows exist). */
export function canGoNext(nextCursor: string | null | undefined): boolean {
  return typeof nextCursor === "string" && nextCursor.length > 0;
}

// ── Display text ──────────────────────────────────────────────────────────────

/**
 * Build the mode-appropriate status line for the audit page header.
 *
 * Examples:
 *   auditPageSummaryText(50, 847, true)  → "Showing 50 of 847 events — newest first · more available"
 *   auditPageSummaryText(12, 12,  false) → "Showing 12 of 12 events — newest first"
 *   auditPageSummaryText(50, 847, false) → "Showing 50 of 847 events — newest first"
 *   auditPageSummaryText(0,  0,   false) → "No events"
 *
 * Does not embed page numbers (those are misleading in cursor mode).
 */
export function auditPageSummaryText(
  count: number,
  total: number,
  hasMore: boolean,
): string {
  if (count === 0) return "No events";
  const totalStr = total.toLocaleString();
  const noun = total === 1 ? "event" : "events";
  const base = `Showing ${count} of ${totalStr} ${noun} — newest first`;
  return hasMore ? `${base} · more available` : base;
}
