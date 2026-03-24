/**
 * AgentLink — node task snapshot helpers (M45/M69)
 *
 * Pure functions for rendering a compact bounded list of recent tasks
 * on the /nodes/[id] detail page.  No I/O, no React — safe in both
 * server and client contexts.
 *
 * Design properties:
 *  - Pure: same input always produces the same output.
 *  - Testable: all behaviour is driven by function arguments alone.
 *  - Bounded: SNAPSHOT_LIMIT caps the rows fetched/shown per category.
 *  - Context-aware: each row carries both requester and target fields so
 *    the component can choose which to display per section.
 *
 * M69: accepts NodeActivityRecentTask instead of full Task records.
 * The compact DTO contains exactly the six fields this module uses.
 */

import type { NodeActivityRecentTask } from "@agentlink/protocol";

// ── Constants ─────────────────────────────────────────────────────────────────

/** Maximum tasks to show per snapshot category (targeting / requested). */
export const SNAPSHOT_LIMIT = 5;

// ── Types ─────────────────────────────────────────────────────────────────────

/** A single display-ready row in the node task snapshot. */
export interface SnapshotRow {
  /** Full task UUID. */
  taskId: string;
  /** Task type string (e.g. "research"). */
  taskType: string;
  /** Raw status value (e.g. "failed"). */
  status: string;
  /** Human-readable status label (e.g. "Failed", "Cancelling"). */
  statusLabel: string;
  /** CSS hex color for the status badge. */
  statusColor: string;
  /** The user who submitted this task. */
  requesterUserId: string;
  /** The node assigned to execute this task, or null if unrouted. */
  targetNodeId: string | null;
  /** Short relative time string (e.g. "2m ago"). */
  timeAgo: string;
}

// ── Status helpers ─────────────────────────────────────────────────────────────

/**
 * Map a raw task status string to a compact display color.
 *
 * Color palette is consistent with the display-state scheme used in TasksClient
 * but mapped directly from raw status rather than display state.
 */
export function snapshotStatusColor(status: string): string {
  switch (status) {
    case "completed":
      return "#22c55e";   // green
    case "failed":
    case "denied":
      return "#ef4444";   // red
    case "executing":
    case "streaming":
      return "#6366f1";   // indigo
    case "cancel_requested":
      return "#f59e0b";   // amber
    case "cancelled":
      return "#6b7280";   // gray
    case "pending":
      return "#9ca3af";   // light gray
    case "routing":
    case "approved":
      return "#3b82f6";   // blue
    default:
      return "#6b7280";
  }
}

/**
 * Convert a raw task status string to a compact human-readable label.
 *
 * Known overrides for awkward multi-word statuses; all others are title-cased.
 */
export function snapshotStatusLabel(status: string): string {
  switch (status) {
    case "cancel_requested":
      return "Cancelling";
    default:
      return status
        .split("_")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
  }
}

// ── Time helper ───────────────────────────────────────────────────────────────

/**
 * Convert an ISO 8601 timestamp to a short relative time string.
 *
 * @param iso  ISO timestamp (e.g. task.created_at)
 * @param now  Current time in ms; defaults to Date.now() — injectable for tests
 */
export function snapshotTimeAgo(iso: string, now: number = Date.now()): string {
  const diffMs = now - new Date(iso).getTime();
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60)    return `${diffSec}s ago`;
  if (diffSec < 3_600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3_600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

// ── Row builder ───────────────────────────────────────────────────────────────

/**
 * Convert a NodeActivityRecentTask array into display-ready SnapshotRow objects.
 *
 * Input tasks are expected to be pre-sorted newest-first (API default, M68
 * deterministic tie-break).  The caller is responsible for limiting the
 * input to SNAPSHOT_LIMIT before or after calling this function.
 *
 * @param tasks  Compact snapshot items from NodeActivity.recent
 * @param now    Injectable current timestamp for deterministic tests
 */
export function buildSnapshotRows(
  tasks: NodeActivityRecentTask[],
  now: number = Date.now(),
): SnapshotRow[] {
  return tasks.map((task) => ({
    taskId: task.task_id,
    taskType: task.task_type,
    status: task.status,
    statusLabel: snapshotStatusLabel(task.status),
    statusColor: snapshotStatusColor(task.status),
    requesterUserId: task.requester_user_id,
    targetNodeId: task.target_node_id ?? null,
    timeAgo: snapshotTimeAgo(task.created_at, now),
  }));
}
