/**
 * AgentLink — node activity live-refresh helpers (M50/M51/M53/M54/M55/M56/M57/M58/M64)
 *
 * Pure functions for controlling and displaying live-refresh state on the
 * node detail page.  No I/O, no React — fully unit-testable.
 *
 * REFRESH_INTERVAL_MS                  — default polling cadence
 * STALE_THRESHOLD_MS                   — age beyond which active-node data is "stale" (M53)
 * LIVE_ANNOUNCEMENT_CLEAR_MS           — delay before the live region text is cleared (M58)
 * formatRefreshedAge()                 — human-readable "last refreshed" age string
 * NodeActivityHealthSummary            — minimal health shape for gating decisions (M51)
 * shouldAutoRefreshNodeActivity()      — gating predicate: poll only when live work exists (M51)
 * ActivityPollErrorKind                — coarse error classification for a failed poll (M54)
 * ActivityRefreshState                 — discriminated union of all display states (M53/M54)
 * getActivityRefreshState()            — derive current display state from polling conditions (M53/M54)
 * formatActivityStatusLabel()          — human-readable status line for the freshness indicator (M53/M54)
 * getActivityRefreshDotColor()         — indicator dot color per state (M53/M54)
 * getRefreshButtonLabel()              — visible label for the manual refresh / retry button (M55)
 * getRefreshButtonAriaLabel()          — accessible label for the manual refresh / retry button (M56)
 * getActivityStatusAnnouncement()      — brief announcement text for a single state (M56)
 * shouldAnnounceActivityTransition()   — gate: should a transition produce an announcement? (M57)
 * getTransitionAnnouncementText()      — combined gate + text for meaningful transitions (M57)
 * getCoordinatedAnnouncement()         — priority-based coordinator for competing announcement sources (M64)
 */

// ── Constants ─────────────────────────────────────────────────────────────────

/**
 * Default interval (ms) between automatic node-activity refreshes.
 *
 * 10 s is operationally useful for active systems (task queues that change
 * frequently) without generating excessive server load for idle nodes.
 */
export const REFRESH_INTERVAL_MS = 10_000;

/**
 * Age threshold (ms) beyond which an active node's activity data is considered
 * stale and the UI escalates from "failed" to "stale".
 *
 * 30 s = 3 × REFRESH_INTERVAL_MS — if three consecutive polls have failed for
 * an active node, the operator is clearly not seeing fresh data and the
 * indicator should escalate beyond a single-failure warning.
 *
 * Settled nodes (no active/awaiting_retry work) are intentionally excluded
 * from the stale check — they don't poll, so their age growing is expected.
 */
export const STALE_THRESHOLD_MS = 30_000;

/**
 * Delay (ms) before the aria-live region text is cleared after an announcement.
 *
 * After a meaningful state transition is announced, the live region content is
 * reset to an empty string after this delay.  This prevents stale announcements
 * from being re-read by screen readers when focus returns to the region, and
 * avoids repeated reads on component re-renders.
 *
 * 7 s gives most screen readers ample time to complete the short announcement
 * text while keeping the region clean between state transitions.  It is
 * intentionally shorter than the next automatic poll cycle (REFRESH_INTERVAL_MS
 * = 10 s) so the region is typically empty before the next potential announcement.
 */
export const LIVE_ANNOUNCEMENT_CLEAR_MS = 7_000;

// ── Freshness formatting ───────────────────────────────────────────────────────

/**
 * Convert a last-refreshed timestamp into a human-readable age string.
 *
 * Used by NodeActivityRefresh to render the subtle freshness indicator
 * below the activity section header.
 *
 * Thresholds:
 *  < 5 s  → "just now"
 *  < 60 s → "Xs ago"  (whole seconds)
 *  ≥ 60 s → "Xm ago"  (whole minutes)
 *
 * @param lastRefreshedAt  Timestamp (ms since epoch) of the most recent refresh
 * @param now              Injectable current time for deterministic testing
 *                         (defaults to Date.now())
 */
export function formatRefreshedAge(
  lastRefreshedAt: number,
  now = Date.now(),
): string {
  const diffMs  = Math.max(0, now - lastRefreshedAt);
  const diffSec = Math.floor(diffMs / 1000);

  if (diffSec < 5)  return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  return `${Math.floor(diffSec / 60)}m ago`;
}

// ── Refresh gating (M51) ──────────────────────────────────────────────────────

/**
 * Minimal subset of NodeActivity.health that the gating predicate needs.
 *
 * Structurally compatible with `NodeActivity["health"]` from
 * `@agentlink/protocol` — no explicit import required, enabling this module
 * to stay free of protocol package dependencies.
 */
export interface NodeActivityHealthSummary {
  targeted:  { active: number; awaiting_retry: number };
  requested: { active: number; awaiting_retry: number };
}

/**
 * Return true when the node has live work that could change soon.
 *
 * Polls only when either direction has in-flight tasks (active) or tasks
 * queued for retry (awaiting_retry).  A node with only completed, failed,
 * or cancelled tasks is "settled" — polling it every 10 s would serve no
 * operational purpose and generate unnecessary load.
 *
 * @param health  Current health summary from the latest activity fetch
 */
export function shouldAutoRefreshNodeActivity(
  health: NodeActivityHealthSummary,
): boolean {
  return (
    health.targeted.active         > 0 ||
    health.requested.active        > 0 ||
    health.targeted.awaiting_retry > 0 ||
    health.requested.awaiting_retry > 0
  );
}

// ── Refresh-state model (M53/M54) ────────────────────────────────────────────

/**
 * Coarse classification of a failed node-activity poll result.
 *
 * Mirrors ActivityFetchErrorKind from nodeActivityClient without importing it,
 * keeping this module free of client-fetch dependencies.
 *
 *  not_found — the proxy returned 404; node may have been removed
 *  error     — any other failure (5xx, network, etc.)
 */
export type ActivityPollErrorKind = "not_found" | "error";

/**
 * All possible display states for the node activity freshness indicator.
 *
 *  refreshing — a fetch is in flight right now
 *  live       — active node, last fetch succeeded, data is fresh
 *  settled    — no active/retry work; polling intentionally paused
 *  failed     — last fetch attempt errored; data still recent (< STALE_THRESHOLD_MS)
 *  stale      — active node; last successful refresh older than STALE_THRESHOLD_MS
 *  removed    — last poll returned 404; node may no longer exist (M54)
 */
export type ActivityRefreshState =
  | "refreshing"
  | "live"
  | "settled"
  | "failed"
  | "stale"
  | "removed";

/**
 * Derive the current freshness display state from observable polling conditions.
 *
 * Priority order (highest wins):
 *  1. refreshing  — fetch in flight; overrides everything
 *  2. removed     — last poll returned 404; node may be gone (M54)
 *  3. stale       — active node + age > STALE_THRESHOLD_MS (escalated concern)
 *  4. failed      — active node + last poll returned a generic error
 *  5. settled     — no live work; polling intentionally skipped
 *  6. live        — all healthy
 *
 * "stale" and "failed" are scoped to `isActive === true`; a settled node's
 * data growing old is expected behaviour.  "removed" applies regardless of
 * isActive because a 404 means the node endpoint is gone.
 *
 * @param isFetching        True while a fetch is in-flight
 * @param isActive          True when shouldAutoRefreshNodeActivity returned true
 *                          for the latest known health, or when health is null
 * @param lastSuccessAt     Timestamp (ms) of the most recent successful fetch
 * @param lastPollErrorKind Error kind from the last failed poll, or null if the
 *                          last poll succeeded (M54)
 * @param now               Injectable current time for deterministic testing
 */
export function getActivityRefreshState({
  isFetching,
  isActive,
  lastSuccessAt,
  lastPollErrorKind,
  now = Date.now(),
}: {
  isFetching: boolean;
  isActive: boolean;
  lastSuccessAt: number;
  lastPollErrorKind: ActivityPollErrorKind | null;
  now?: number;
}): ActivityRefreshState {
  if (isFetching) return "refreshing";
  if (lastPollErrorKind === "not_found") return "removed";
  const ageMs = now - lastSuccessAt;
  if (isActive && ageMs > STALE_THRESHOLD_MS) return "stale";
  if (isActive && lastPollErrorKind === "error") return "failed";
  if (!isActive) return "settled";
  return "live";
}

/**
 * Human-readable status line for the node activity freshness indicator.
 *
 * @param state        Current ActivityRefreshState
 * @param age          Pre-formatted age string from formatRefreshedAge (e.g. "8s ago")
 * @param hasCachedData True when a prior successful fetch exists; affects the
 *                     "removed" label — omit the age clause when there is no
 *                     cached data to refer to (M54)
 */
export function formatActivityStatusLabel(
  state: ActivityRefreshState,
  age: string,
  hasCachedData = true,
): string {
  switch (state) {
    case "refreshing": return "Refreshing\u2026";
    case "live":       return `Live activity \u00b7 refreshed ${age}`;
    case "settled":    return `Activity settled \u00b7 refreshed ${age}`;
    case "failed":     return `Refresh failed \u00b7 showing last successful data from ${age}`;
    case "stale":      return `Activity stale \u00b7 last successful refresh ${age}`;
    case "removed":    return hasCachedData
      ? `Node unavailable \u00b7 showing last successful data from ${age}`
      : "Node unavailable";
  }
}

/**
 * Indicator dot color for each ActivityRefreshState.
 *
 *  refreshing → amber  (#f59e0b) — in-flight, transient
 *  live       → green  (#22c55e) — healthy and active
 *  settled    → gray   (#6b7280) — healthy but paused
 *  failed     → amber  (#f59e0b) — recent single failure (warning, not alarm)
 *  stale      → red    (#ef4444) — sustained failure, operator should investigate
 *  removed    → red    (#ef4444) — node unavailable/deleted (M54)
 */
export function getActivityRefreshDotColor(state: ActivityRefreshState): string {
  switch (state) {
    case "refreshing": return "#f59e0b";
    case "live":       return "#22c55e";
    case "settled":    return "#6b7280";
    case "failed":     return "#f59e0b";
    case "stale":      return "#ef4444";
    case "removed":    return "#ef4444";
  }
}

/**
 * Label for the manual refresh / retry button.
 *
 * Error and degraded states ("failed", "stale", "removed") use "Retry" to
 * signal operator-driven recoverability.  Healthy states use "Refresh now"
 * as a low-emphasis voluntary override of the automatic polling cadence.
 *
 * @param state  Current ActivityRefreshState
 */
export function getRefreshButtonLabel(state: ActivityRefreshState): string {
  return (state === "failed" || state === "stale" || state === "removed")
    ? "Retry"
    : "Refresh now";
}

/**
 * Accessible aria-label for the manual refresh / retry button (M56).
 *
 * Provides richer screen-reader context than the compact visible label by
 * scoping the action to "node activity" and using a full verb phrase.
 *
 *  error/degraded states → "Retry node activity refresh"
 *  healthy/neutral states → "Refresh node activity now"
 *
 * @param state  Current ActivityRefreshState
 */
export function getRefreshButtonAriaLabel(state: ActivityRefreshState): string {
  return (state === "failed" || state === "stale" || state === "removed")
    ? "Retry node activity refresh"
    : "Refresh node activity now";
}

/**
 * Brief screen-reader announcement text for meaningful activity state transitions (M56).
 *
 * Intended for a polite aria-live region.  Returns an empty string for
 * "refreshing" and "live" to avoid announcing on every automatic poll cycle —
 * the visible status line and button label already convey those states without
 * requiring auditory interruption every 10 seconds.
 *
 *  settled  → "Node activity settled"
 *  failed   → "Node activity refresh failed"
 *  stale    → "Node activity data is stale"
 *  removed  → "Node unavailable"
 *  live     → "" (normal poll success — not announced)
 *  refreshing → "" (transient in-flight — too frequent to announce)
 *
 * @param state  Current ActivityRefreshState
 */
export function getActivityStatusAnnouncement(state: ActivityRefreshState): string {
  switch (state) {
    case "refreshing": return "";
    case "live":       return "";
    case "settled":    return "Node activity settled";
    case "failed":     return "Node activity refresh failed";
    case "stale":      return "Node activity data is stale";
    case "removed":    return "Node unavailable";
  }
}

// ── Announcement debounce (M57) ───────────────────────────────────────────────

/**
 * Return true when transitioning from prev to next warrants a live-region
 * announcement.  Callers must pass the last *stable* (non-"refreshing") prev
 * state — skipping updates while "refreshing" is active ensures that a brief
 * settled → refreshing → settled cycle does not appear as a genuine state change.
 *
 * Rules:
 *  - "refreshing" as next: never announced (transient)
 *  - prev === next: no stable change, never announced
 *  - "failed", "stale", "removed": always announced
 *  - "settled": announced unless the node was already settled
 *    (live → settled is announced; settled → settled is suppressed)
 *  - "live": announced unless the node was already live
 *    (recovery and new-activity transitions are announced; poll cycles are suppressed)
 *
 * @param prev  Last stable ActivityRefreshState (caller must not pass "refreshing")
 * @param next  Incoming ActivityRefreshState
 */
export function shouldAnnounceActivityTransition(
  prev: ActivityRefreshState,
  next: ActivityRefreshState,
): boolean {
  if (next === "refreshing") return false;
  if (prev === next) return false;
  if (next === "failed" || next === "stale" || next === "removed") return true;
  if (next === "settled") return prev !== "settled";
  if (next === "live")    return prev !== "live";
  return false;
}

/**
 * Combined gate and text helper for transition-based announcements (M57).
 *
 * Returns an empty string when the transition should be suppressed per
 * shouldAnnounceActivityTransition.  For "live" recovery specifically,
 * returns a positive confirmation ("Node activity up to date") rather than
 * the empty string emitted by getActivityStatusAnnouncement("live") — which
 * is intentionally silent to avoid chatter on every automatic poll cycle.
 *
 * Intended to be called with the last *stable* prev state (see
 * shouldAnnounceActivityTransition for the stability contract).
 *
 * @param prev  Last stable ActivityRefreshState
 * @param next  Incoming ActivityRefreshState
 */
export function getTransitionAnnouncementText(
  prev: ActivityRefreshState,
  next: ActivityRefreshState,
): string {
  if (!shouldAnnounceActivityTransition(prev, next)) return "";
  if (next === "live") return "Node activity up to date";
  return getActivityStatusAnnouncement(next);
}

// ── Announcement coordination (M64) ──────────────────────────────────────────

/**
 * Resolve two competing announcement candidates into a single coordinated string
 * using explicit priority rules (M64).
 *
 * Called once per refresh cycle after both announcement sources are available:
 *  - activityStateText: from getTransitionAnnouncementText() — "" when suppressed
 *  - snapshotText: combined getSnapshotAnnouncementText() for targeted + requested — "" when no diffs
 *
 * Priority rules (highest to lowest):
 *  1. HIGH — degraded activity states (failed / stale / removed):
 *       activityStateText wins unconditionally; snapshotText is suppressed.
 *       Operators must know the node is in trouble; change detail can wait.
 *  2. Snapshot changes beat low-priority activity transitions (live / settled):
 *       snapshotText is returned when non-empty; the routine state transition
 *       ("Node activity up to date", "Node activity settled") is suppressed.
 *       The snapshot change is more actionable for an operator.
 *  3. Activity-state-only fallback:
 *       activityStateText returned when snapshotText is empty.
 *       Covers genuine transitions with no accompanying snapshot diff
 *       (e.g. recovery from failure on an idle node).
 *  4. Both empty → "" (no-change refresh; live region stays silent).
 *
 * @param activityStateText  Result of getTransitionAnnouncementText(); "" when suppressed
 * @param snapshotText       Joined result of getSnapshotAnnouncementText() per section; "" when no diffs
 * @param refreshState       Current ActivityRefreshState, used to identify high-priority degraded states
 */
export function getCoordinatedAnnouncement(
  activityStateText: string,
  snapshotText: string,
  refreshState: ActivityRefreshState,
): string {
  // Rule 1: HIGH-priority degraded states win — suppress snapshot chatter
  if (
    activityStateText &&
    (refreshState === "failed" || refreshState === "stale" || refreshState === "removed")
  ) {
    return activityStateText;
  }

  // Rule 2: snapshot changes are more actionable than routine transitions
  if (snapshotText) return snapshotText;

  // Rule 3: activity-state-only fallback (e.g. recovery, settled transition)
  if (activityStateText) return activityStateText;

  // Rule 4: nothing to announce
  return "";
}
