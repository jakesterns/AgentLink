/**
 * apps/web — task list display helpers (M20/M25)
 *
 * Pure functions for deriving richer display states from raw Task objects.
 * Separating this logic from the component makes it testable independently.
 *
 * Display states extend the raw TaskStatus to surface retry sub-states that
 * operators need to see at a glance in the task queue:
 *
 *   pending            → first attempt, never failed
 *   awaiting_retry     → pending after automatic system requeue (M18/M19/M25)
 *   manually_requeued  → pending after operator manual retry (M23/M25)
 *   pending_approval   → requires human approval before execution
 *   executing          → currently running on a node
 *   cancel_requested   → cancellation signal sent, waiting for node to ack (M10)
 *   completed          → finished successfully
 *   retry_exhausted    → failed after all retry attempts were used (transient) (M18)
 *   failed             → terminal failure (never retried or terminal class)
 *   cancelled          → explicitly cancelled
 *   denied             → blocked by policy at creation time (M9)
 *
 * M25: retry_origin field ("automatic" | "manual") enables explicit provenance
 * for pending-after-retry states; pre-M25 tasks fall back to attempt_count/
 * last_failure_class heuristics.
 */

import type { Task } from "@agentlink/protocol";

// ── Display state ─────────────────────────────────────────────────────────────

/**
 * Derived display state for the task list view.
 * More granular than raw TaskStatus to surface retry sub-states.
 */
export type DisplayState =
  | "pending"             // first-attempt pending, never previously failed
  | "awaiting_retry"      // pending after automatic system requeue (M18/M25)
  | "manually_requeued"   // pending after operator manual retry (M23/M25)
  | "pending_approval"    // held for human approval
  | "executing"           // running on a node
  | "cancel_requested"    // cancellation signal sent, awaiting node ack
  | "completed"           // finished successfully
  | "retry_exhausted"     // failed: transient error, retries exhausted
  | "failed"              // failed: terminal error
  | "cancelled"           // explicitly cancelled
  | "denied";             // blocked by policy

/**
 * Derive a display state from a Task.
 *
 * M25: uses retry_origin for explicit provenance when available.
 * Falls back to attempt_count / last_failure_class for pre-M25 tasks.
 *
 * Enriched pending states:
 *  - "awaiting_retry":    retry_origin="automatic" (or pre-M25: attempt_count>0 + transient)
 *  - "manually_requeued": retry_origin="manual"    (or pre-M25: attempt_count>0 + non-transient)
 *  - "pending":           no prior requeue
 *
 * Enriched failed states:
 *  - "retry_exhausted": last_failure_class="transient" (all retries consumed)
 *  - "failed":          terminal failure
 */
export function getDisplayState(task: Task): DisplayState {
  if (task.status === "pending") {
    if ((task.attempt_count ?? 0) > 0) {
      // M25: use explicit retry_origin when present
      if (task.retry_origin === "manual") return "manually_requeued";
      if (task.retry_origin === "automatic") return "awaiting_retry";
      // Pre-M25 fallback: infer from last_failure_class
      return task.last_failure_class === "transient" ? "awaiting_retry" : "manually_requeued";
    }
    return "pending";
  }
  if (task.status === "failed") {
    return task.last_failure_class === "transient" ? "retry_exhausted" : "failed";
  }
  // All other statuses map directly
  return task.status as DisplayState;
}

// ── Display labels + colors ───────────────────────────────────────────────────

/** Human-readable label for each display state. */
export const DISPLAY_STATE_LABEL: Record<DisplayState, string> = {
  pending:            "pending",
  awaiting_retry:     "awaiting retry",
  manually_requeued:  "manually requeued",
  pending_approval:   "pending approval",
  executing:          "executing",
  cancel_requested:   "cancel requested",
  completed:          "completed",
  retry_exhausted:    "retry exhausted",
  failed:             "failed",
  cancelled:          "cancelled",
  denied:             "denied",
};

/** Dot/badge color for each display state. */
export const DISPLAY_STATE_COLOR: Record<DisplayState, string> = {
  pending:            "#3b82f6", // blue
  awaiting_retry:     "#6366f1", // indigo — auto-requeue
  manually_requeued:  "#7c3aed", // violet — operator-requeue, distinct from auto
  pending_approval:   "#a855f7", // purple
  executing:          "#f59e0b", // amber
  cancel_requested:   "#fb923c", // orange-400
  completed:          "#22c55e", // green
  retry_exhausted:    "#f97316", // orange — softer than terminal red
  failed:             "#ef4444", // red
  cancelled:          "#6b7280", // gray
  denied:             "#f97316", // orange
};

// ── Filter categories ─────────────────────────────────────────────────────────

/**
 * Task list filter categories available in the tab bar.
 * "awaiting_retry" gets its own tab because it's high-signal for operators.
 */
export type FilterCategory =
  | "all"
  | "active"
  | "awaiting_retry"
  | "completed"
  | "failed"
  | "cancelled";

/** Display label for each filter tab. */
export const FILTER_LABEL: Record<FilterCategory, string> = {
  all:            "All",
  active:         "Active",
  awaiting_retry: "Awaiting Retry",
  completed:      "Completed",
  failed:         "Failed",
  cancelled:      "Cancelled / Denied",
};

/** Display states that fall under the "active" filter. */
const ACTIVE_STATES: ReadonlySet<DisplayState> = new Set([
  "pending",
  "awaiting_retry",
  "manually_requeued",
  "pending_approval",
  "executing",
  "cancel_requested",
]);

/**
 * Returns true if the task matches the given filter category.
 */
export function matchesFilter(task: Task, filter: FilterCategory): boolean {
  const ds = getDisplayState(task);
  switch (filter) {
    case "all":            return true;
    case "active":         return ACTIVE_STATES.has(ds);
    // M25: "awaiting_retry" tab shows both auto-requeue AND manual-requeue
    case "awaiting_retry": return ds === "awaiting_retry" || ds === "manually_requeued";
    case "completed":      return ds === "completed";
    case "failed":         return ds === "failed" || ds === "retry_exhausted";
    case "cancelled":      return ds === "cancelled" || ds === "denied";
  }
}

/**
 * Returns per-filter counts for rendering count badges on tabs.
 */
export function countByFilter(tasks: Task[]): Record<FilterCategory, number> {
  const counts: Record<FilterCategory, number> = {
    all: tasks.length,
    active: 0,
    awaiting_retry: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const task of tasks) {
    const ds = getDisplayState(task);
    if (ACTIVE_STATES.has(ds))                                        counts.active++;
    if (ds === "awaiting_retry" || ds === "manually_requeued")        counts.awaiting_retry++;
    if (ds === "completed")                                           counts.completed++;
    if (ds === "failed" || ds === "retry_exhausted") counts.failed++;
    if (ds === "cancelled" || ds === "denied")       counts.cancelled++;
  }
  return counts;
}

/**
 * Returns true if the task has retry metadata worth showing in the list.
 * Used to decide whether to render the Attempts column cell.
 */
export function hasRetryContext(task: Task): boolean {
  return (task.max_attempts ?? 1) > 1 || (task.attempt_count ?? 0) > 0;
}
