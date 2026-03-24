/**
 * AgentLink — /tasks row detail helpers (M37)
 *
 * Pure functions that extract structured detail sections from a Task for
 * display in the expanded detail panel.  No React or rendering concerns.
 *
 * Exported for unit testing and reuse by TasksClient.
 */

import type { Task } from "@agentlink/protocol";

// ── Data types ────────────────────────────────────────────────────────────────

/** A single labeled value in the expanded detail panel. */
export interface TaskDetailField {
  label: string;
  value: string;
  /** Optional CSS color applied to the value. */
  color?: string;
  /** Render value in monospace. */
  mono?: boolean;
  /** Allow value to wrap across lines (for prose fields). */
  wrap?: boolean;
}

/** A logical grouping of related fields. */
export interface TaskDetailSection {
  /** Omitted for the primary identity section. */
  title?: string;
  fields: TaskDetailField[];
}

// ── Color constants ───────────────────────────────────────────────────────────

/** CSS color per failure_class value. */
export const FAILURE_CLASS_COLOR: Record<string, string> = {
  terminal: "#dc2626",  // red-600
  transient: "#d97706", // amber-600
};

/** CSS color per retry_origin value. */
export const RETRY_ORIGIN_COLOR: Record<string, string> = {
  automatic: "#6366f1", // indigo-500
  manual: "#7c3aed",    // violet-700
};

// ── Formatting helpers ────────────────────────────────────────────────────────

/**
 * Format an ISO 8601 timestamp as a short absolute datetime string.
 * Exported for testability.
 */
export function formatAbsoluteTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Truncate a string to maxLen characters, appending "…" if truncated.
 * Exported for testability.
 */
export function truncate(s: string, maxLen: number): string {
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen).trimEnd() + "…";
}

// ── Detail section builder ────────────────────────────────────────────────────

/**
 * Returns ordered detail sections for a task's expanded detail panel.
 *
 * Sections (M37):
 *  1. Core identity — always present: task_id, status, requester, created_at,
 *     and optional updated_at / target_agent_id / deadline when set.
 *  2. Failure / Retry — included when failure or retry data is present:
 *     last_failure_class, retry_origin, attempt count, retry_after, error.
 *  3. Operator Note — included only when operator_note is set.
 */
export function getTaskDetailSections(task: Task): TaskDetailSection[] {
  const sections: TaskDetailSection[] = [];

  // ── 1. Core identity ──────────────────────────────────────────────────────

  const coreFields: TaskDetailField[] = [
    { label: "Task ID", value: task.task_id, mono: true },
    { label: "Status", value: task.status as string },
    { label: "Requester", value: task.requester_user_id ?? "—" },
    { label: "Created", value: formatAbsoluteTime(task.created_at) },
  ];

  // Include updated_at only when it differs from created_at.
  if (task.updated_at && task.updated_at !== task.created_at) {
    coreFields.push({ label: "Updated", value: formatAbsoluteTime(task.updated_at) });
  }
  if (task.target_agent_id) {
    coreFields.push({ label: "Target Agent", value: task.target_agent_id, mono: true });
  }
  if (task.deadline) {
    coreFields.push({ label: "Deadline", value: formatAbsoluteTime(task.deadline) });
  }

  sections.push({ fields: coreFields });

  // ── 2. Failure / Retry context ────────────────────────────────────────────

  const hasFailureContext =
    task.last_failure_class != null ||
    task.retry_origin != null ||
    (task.attempt_count != null && task.attempt_count > 0) ||
    task.error != null;

  if (hasFailureContext) {
    const retryFields: TaskDetailField[] = [];

    if (task.last_failure_class != null) {
      retryFields.push({
        label: "Failure Class",
        value: task.last_failure_class,
        color: FAILURE_CLASS_COLOR[task.last_failure_class],
      });
    }
    if (task.retry_origin != null) {
      retryFields.push({
        label: "Retry Origin",
        value: task.retry_origin,
        color: RETRY_ORIGIN_COLOR[task.retry_origin],
      });
    }
    if (task.attempt_count != null) {
      retryFields.push({
        label: "Attempts",
        value: `${task.attempt_count} / ${task.max_attempts ?? 1}`,
      });
    }
    if (task.retry_after != null) {
      retryFields.push({
        label: "Retry After",
        value: formatAbsoluteTime(task.retry_after),
      });
    }
    if (task.error != null) {
      retryFields.push({ label: "Error Code", value: task.error.code, mono: true });
      retryFields.push({
        label: "Error",
        value: truncate(task.error.message, 200),
        color: "#dc2626",
        wrap: true,
      });
    }

    if (retryFields.length > 0) {
      sections.push({ title: "Failure / Retry", fields: retryFields });
    }
  }

  // ── 3. Operator note ──────────────────────────────────────────────────────

  if (task.operator_note) {
    sections.push({
      title: "Operator Note",
      fields: [{ label: "Note", value: truncate(task.operator_note, 300), wrap: true }],
    });
  }

  return sections;
}
