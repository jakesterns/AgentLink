/**
 * AgentLink — node queue-health summary helpers (M46/M47)
 *
 * Pure functions for deriving compact queue-health state counts for the
 * /nodes/[id] Queue Health section.  No I/O, no React.
 *
 * M46 (approximate): buildHealthCounts() — counts tasks from a local array;
 *   accurate only up to the HEALTH_LIMIT fetch size.
 *
 * M47 (accurate): deriveBucketCounts() — accepts server-backed totals from
 *   individual status-filtered API calls (limit=1 each) and derives all five
 *   bucket counts with exact server accuracy.
 *
 * Bucket definitions (shared by both approaches; maps to /tasks UI slices):
 *
 *   active         — first-attempt pending, routing, approved, executing,
 *                    streaming, cancel_requested, pending_approval
 *   awaiting_retry — pending after any requeue (M25: retry_origin set;
 *                    pre-M25 fallback: attempt_count > 0)
 *   failed         — failed, denied (terminal; needs operator attention)
 *   completed      — completed
 *   cancelled      — cancelled
 *
 * M47 server-query mapping (each an independent /tasks call with limit=1):
 *   awaiting_retry_auto   → status=pending + retry_origin=automatic
 *   awaiting_retry_manual → status=pending + retry_origin=manual
 *   failed                → status=failed
 *   denied                → status=denied  (grouped into "failed" display bucket)
 *   completed             → status=completed
 *   cancelled             → status=cancelled
 *   total                 → no status filter (from snapshot fetch, any limit)
 *
 * The "active" count is derived by subtraction:
 *   active = total − awaiting_retry − (failed + denied) − completed − cancelled
 * This avoids separate calls for each of the 6+ active sub-statuses.
 *
 * Note on pre-M25 tasks: tasks with attempt_count > 0 but no retry_origin
 * will be counted as "active" by the server-backed approach (status=pending
 * without retry_origin), whereas taskToBucket() classifies them as
 * "awaiting_retry". This is a known edge-case for legacy data; all M25+
 * tasks carry an explicit retry_origin.
 */

import type { Task } from "@agentlink/protocol";
import { buildTasksUrl } from "./taskUrl";

// ── Constants ─────────────────────────────────────────────────────────────────

/**
 * Maximum tasks to fetch per node category for approximate local counting.
 *
 * @deprecated M47: The node page now uses deriveBucketCounts() with
 * server-backed per-status queries instead of local counting.  HEALTH_LIMIT
 * is retained for any caller that still uses buildHealthCounts() directly,
 * but the recommended approach is accurate server-backed counts.
 */
export const HEALTH_LIMIT = 50;

// ── Types ─────────────────────────────────────────────────────────────────────

/** The five operator-facing queue-health buckets. */
export type QueueHealthBucket =
  | "active"
  | "awaiting_retry"
  | "failed"
  | "completed"
  | "cancelled";

/** Buckets in canonical display order. */
export const HEALTH_BUCKETS: ReadonlyArray<QueueHealthBucket> = [
  "active",
  "awaiting_retry",
  "failed",
  "completed",
  "cancelled",
];

// ── Bucket metadata ───────────────────────────────────────────────────────────

/** Human-readable label for each bucket. */
export const BUCKET_LABEL: Record<QueueHealthBucket, string> = {
  active:         "Active",
  awaiting_retry: "Awaiting Retry",
  failed:         "Failed",
  completed:      "Completed",
  cancelled:      "Cancelled",
};

/**
 * CSS hex color per bucket.
 * Palette is consistent with DISPLAY_STATE_COLOR in taskDisplay.ts.
 */
export const BUCKET_COLOR: Record<QueueHealthBucket, string> = {
  active:         "#3b82f6", // blue   — queued / in-flight
  awaiting_retry: "#6366f1", // indigo — retry backlog
  failed:         "#ef4444", // red    — needs attention
  completed:      "#22c55e", // green  — done
  cancelled:      "#6b7280", // gray   — operator-terminated
};

/**
 * /tasks UI slice name for each bucket.
 * Used by buildHealthChipUrl to construct drill-down links.
 */
export const BUCKET_SLICE: Record<QueueHealthBucket, string> = {
  active:         "active",
  awaiting_retry: "awaiting_retry",
  failed:         "failed",
  completed:      "completed",
  cancelled:      "cancelled",
};

// ── Bucket assignment ─────────────────────────────────────────────────────────

/**
 * Non-pending statuses that map to the "active" bucket.
 * "pending" maps to "active" when there is no retry context (first attempt),
 * or to "awaiting_retry" when retry context is present.
 */
const ACTIVE_STATUSES: ReadonlySet<string> = new Set([
  "routing",
  "approved",
  "executing",
  "streaming",
  "cancel_requested",
  "pending_approval",
]);

/**
 * Map a Task to its QueueHealthBucket.
 *
 * Awaiting-retry detection mirrors the M25 provenance logic in getDisplayState()
 * (taskDisplay.ts) for consistency: retry_origin field is preferred when present;
 * attempt_count > 0 is used as a pre-M25 fallback.
 *
 * @param task  Task object (fields read: status, retry_origin, attempt_count)
 */
export function taskToBucket(task: Task): QueueHealthBucket {
  const status = task.status as string;

  // Awaiting retry: pending after any prior requeue.
  // M25: retry_origin != null is the explicit signal.
  // Pre-M25 fallback: attempt_count > 0 means at least one execution occurred.
  if (
    status === "pending" &&
    (task.retry_origin != null || (task.attempt_count ?? 0) > 0)
  ) {
    return "awaiting_retry";
  }

  // Active: first-attempt pending, or any explicitly-active non-terminal status.
  if (status === "pending" || ACTIVE_STATUSES.has(status)) {
    return "active";
  }

  // Terminal failure (denied = policy-gate failure; grouped with failed for
  // operator attention — both require investigation).
  if (status === "failed" || status === "denied") return "failed";

  if (status === "completed") return "completed";
  if (status === "cancelled") return "cancelled";

  // Unknown statuses: treat as active (conservative — won't hide queue pressure).
  return "active";
}

// ── Local count aggregation (M46) ────────────────────────────────────────────

/**
 * Aggregate a task array into per-bucket counts.
 *
 * M46 approximate approach: counts are only as accurate as the task slice
 * passed in (typically HEALTH_LIMIT items).  Prefer deriveBucketCounts()
 * for accurate server-backed totals.
 *
 * @param tasks  Task list from fetchTasks (up to HEALTH_LIMIT items)
 */
export function buildHealthCounts(
  tasks: Task[],
): Record<QueueHealthBucket, number> {
  const counts: Record<QueueHealthBucket, number> = {
    active:         0,
    awaiting_retry: 0,
    failed:         0,
    completed:      0,
    cancelled:      0,
  };
  for (const task of tasks) {
    counts[taskToBucket(task)]++;
  }
  return counts;
}

// ── Accurate server-backed count model (M47) ──────────────────────────────────

/**
 * Raw server-backed totals for each independently queryable bucket component.
 *
 * Each field maps to a single /tasks API call with limit=1; the `total`
 * field in the response gives the exact count for that filter combination.
 *
 * Query mapping (AND-composed with target_node_id or requester_node_id):
 *   awaiting_retry_auto   → task_status=pending & retry_origin=automatic
 *   awaiting_retry_manual → task_status=pending & retry_origin=manual
 *   failed                → task_status=failed
 *   denied                → task_status=denied  (grouped into "failed" bucket)
 *   completed             → task_status=completed
 *   cancelled             → task_status=cancelled
 *   total                 → no status filter (from snapshot fetch)
 */
export interface BucketRawCounts {
  /** All tasks for this node (no status filter) — from snapshot fetch. */
  total:                 number;
  /** status=pending + retry_origin=automatic (M25 auto-requeue). */
  awaiting_retry_auto:   number;
  /** status=pending + retry_origin=manual (M25 operator-requeue). */
  awaiting_retry_manual: number;
  /** status=failed — terminal execution failures. */
  failed:                number;
  /** status=denied — policy-gate rejections (grouped into "failed" display). */
  denied:                number;
  /** status=completed — successful terminal tasks. */
  completed:             number;
  /** status=cancelled — operator-cancelled tasks. */
  cancelled:             number;
}

/**
 * Derive the five display bucket counts from raw server totals.
 *
 * The "active" bucket is computed by subtraction, avoiding separate queries
 * for each of the 6+ active sub-statuses (pending/routing/approved/executing/
 * streaming/cancel_requested/pending_approval):
 *
 *   active = total − awaiting_retry − (failed + denied) − completed − cancelled
 *
 * Math.max(0, …) guards against transient count inconsistencies (e.g. stale
 * cache or a task transitioning between queries).
 *
 * @param raw  Per-component server totals from fetchTasks limit=1 calls
 */
export function deriveBucketCounts(
  raw: BucketRawCounts,
): Record<QueueHealthBucket, number> {
  const awaiting_retry = raw.awaiting_retry_auto + raw.awaiting_retry_manual;
  const failed         = raw.failed + raw.denied;
  const completed      = raw.completed;
  const cancelled      = raw.cancelled;
  const active         = Math.max(
    0,
    raw.total - awaiting_retry - failed - completed - cancelled,
  );
  return { active, awaiting_retry, failed, completed, cancelled };
}

// ── URL helpers ───────────────────────────────────────────────────────────────

/**
 * Build a /tasks drill-down URL for a health chip.
 *
 * Composes the bucket's UI slice with the M44 node-filter params so the
 * operator lands in the correctly filtered task queue view.
 *
 * @param bucket          The health bucket being linked
 * @param opts.targetNodeId    Filter by target node (Targeted Work section)
 * @param opts.requesterNodeId Filter by requester node (Requested Work section)
 */
export function buildHealthChipUrl(
  bucket: QueueHealthBucket,
  opts: { targetNodeId?: string; requesterNodeId?: string },
): string {
  return buildTasksUrl({
    slice:           BUCKET_SLICE[bucket],
    targetNodeId:    opts.targetNodeId,
    requesterNodeId: opts.requesterNodeId,
  });
}
