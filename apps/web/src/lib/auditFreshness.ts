/**
 * AgentLink Web — audit freshness signaling helpers (M80)
 *
 * Pure, React-free helpers for detecting when newer audit events have
 * arrived above the operator's current page view.
 *
 * Design contract:
 *   - A "freshness anchor" is the event_id of the most recent event seen
 *     on the last successful first-page load (activeCursor = null).
 *   - A background poll fetches limit=1 with the same active filters
 *     every FRESHNESS_POLL_INTERVAL_MS milliseconds.
 *   - If the poll returns a different event_id than the anchor, the view
 *     is stale — a "New events available" indicator should be shown.
 *   - The indicator clears automatically after any first-page reload.
 *   - Freshness checks are best-effort: poll errors are silently swallowed
 *     to avoid disrupting the operator's view on transient API failures.
 *
 * Exports (M80):
 *   FRESHNESS_POLL_INTERVAL_MS — how often to poll (30 s)
 *   isFreshnessStale           — pure staleness predicate
 */

// ── Constants ─────────────────────────────────────────────────────────────────

/**
 * How often (in ms) the audit page polls for newer events.
 *
 * 30 seconds is frequent enough to give operators timely signals without
 * creating noticeable API load.  The poll is a single limit=1 request,
 * so its cost is minimal.
 */
export const FRESHNESS_POLL_INTERVAL_MS = 30_000;

// ── Predicate ─────────────────────────────────────────────────────────────────

/**
 * Return true when a freshness poll has detected newer events above the
 * operator's current view.
 *
 * @param anchorId   event_id of the most recent event from the last first-page
 *                   load.  null means no anchor has been established yet
 *                   (e.g. the very first load is still in flight).
 * @param polledId   event_id returned by the freshness check (limit=1, same
 *                   filters, no cursor).  null/undefined means the check
 *                   returned no events (empty result set for these filters).
 *
 * Returns false when:
 *   - anchorId is null (no baseline — nothing to compare against)
 *   - polledId is falsy (no events match the current filters)
 *   - polledId equals anchorId (no new events since last anchor)
 * Returns true only when both are non-empty strings and they differ.
 */
export function isFreshnessStale(
  anchorId: string | null,
  polledId: string | null | undefined,
): boolean {
  if (!anchorId) return false;
  if (!polledId) return false;
  return polledId !== anchorId;
}
