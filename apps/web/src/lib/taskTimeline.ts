/**
 * AgentLink — task timeline derivation helpers (M40)
 *
 * Pure functions for building a compact ordered timeline from an existing
 * Task object.  All entries are inferred from the fields already present in
 * the fetched task payload — no additional API calls are required.
 *
 * Design properties:
 *  - Pure: given the same Task input always produces the same output.
 *  - No I/O: formatRetryEligibility accepts a `now` param for testability.
 *  - Compact: minimum number of high-signal entries (not an event log).
 *  - Backward-compatible: works correctly when optional fields are absent.
 *
 * Narrative structure:
 *  1. Task created                      (always present)
 *  2. Deadline                          (when task.deadline is set)
 *  3. Prior failure history             (when attempt_count > 0 and last_failure_class set)
 *  4. Manual requeue                    (when retry_origin === "manual")
 *  5. Cancellation note                 (when operator_note set on a cancelled task)
 *  6. Current / terminal state          (always last, isCurrent: true)
 *
 * Entry kinds and their corresponding dot colors:
 *   success → #22c55e  green    (completed)
 *   warning → #f59e0b  amber    (transient failures, deadline)
 *   error   → #ef4444  red      (terminal failures, denied, exhausted)
 *   info    → #3b82f6  blue     (created, manual requeue)
 *   muted   → #6b7280  gray     (cancelled, deadline past on terminal task)
 *   active  → #2563eb  indigo   (in-progress states: executing, pending, routing…)
 */

import type { Task } from "@agentlink/protocol";

export type TimelineKind = "success" | "warning" | "error" | "info" | "muted" | "active";

export interface TimelineEntry {
  /** Primary label for the event. */
  label: string;
  /** Optional secondary detail line — kept short to preserve compactness. */
  detail?: string;
  /** Optional ISO timestamp.  Rendered human-readable by the page. */
  timestamp?: string;
  /** Visual/semantic kind — determines dot color and label weight. */
  kind: TimelineKind;
  /** True on the last (current / final) entry only. */
  isCurrent: boolean;
}

/** Dot color for each TimelineKind.  Usable in server and client components. */
export const TIMELINE_KIND_COLOR: Record<TimelineKind, string> = {
  success: "#22c55e",
  warning: "#f59e0b",
  error:   "#ef4444",
  info:    "#3b82f6",
  muted:   "#6b7280",
  active:  "#2563eb",
};

const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "denied"]);

// ── Exported pure helpers ───────────────────────────────────────────────────────

/**
 * Truncate a string to maxLen characters, appending "…" if truncated.
 * Exported for unit testing.
 */
export function truncateTimeline(s: string, maxLen: number): string {
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 1) + "…";
}

/**
 * Format a retry_after ISO string as a short human-readable relative phrase.
 *
 * @param isoString  The ISO-8601 retry eligibility datetime.
 * @param now        Epoch ms for "now" — defaults to Date.now() but can be
 *                   overridden in tests to produce deterministic output.
 */
export function formatRetryEligibility(isoString: string, now: number = Date.now()): string {
  const ms = new Date(isoString).getTime() - now;
  if (ms <= 0) return "now (eligible)";
  const sec = Math.ceil(ms / 1000);
  if (sec < 60) return `in ${sec}s`;
  return `in ${Math.ceil(sec / 60)}m`;
}

// ── Main export ─────────────────────────────────────────────────────────────────

/**
 * Derive a compact ordered timeline narrative from an existing Task object.
 *
 * The timeline describes how the task reached its current state:
 * creation → prior failures → retry/operator context → current/terminal outcome.
 *
 * Only the last entry has `isCurrent: true`.  All other entries are historical.
 */
export function getTaskTimeline(task: Task): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const status = task.status;
  const attemptCount = task.attempt_count ?? 0;
  const maxAttempts = task.max_attempts ?? 1;
  const isTerminal = TERMINAL_STATUSES.has(status);

  // Number of claim–failure cycles that have fully concluded.
  //
  // "executing": current attempt is in flight → (attemptCount - 1) prior failures.
  // "completed": last attempt succeeded     → (attemptCount - 1) prior failures.
  // all others : every claimed attempt ended in failure or was cancelled/denied.
  const priorFailures =
    status === "executing" || status === "completed"
      ? Math.max(0, attemptCount - 1)
      : attemptCount;

  // ── 1. Created ────────────────────────────────────────────────────
  entries.push({
    label: "Task created",
    timestamp: task.created_at as string | undefined,
    kind: "info",
    isCurrent: false,
  });

  // ── 2. Deadline ───────────────────────────────────────────────────
  if (task.deadline) {
    const isPast = new Date(task.deadline as string) < new Date();
    entries.push({
      label: isPast ? "Deadline passed" : "Deadline",
      timestamp: task.deadline as string,
      // Warning only while task is still active — muted once it's done.
      kind: isPast && !isTerminal ? "warning" : "muted",
      isCurrent: false,
    });
  }

  // ── 3. Prior failure history ──────────────────────────────────────
  // Only emit failure entries when last_failure_class is set — guarantees
  // we have concrete evidence of failure rather than guessing from
  // attempt_count alone (which could also increment for completed attempts).
  //
  // For terminal failures: the prior transient runs are shown here; the
  // terminal failure entry itself appears in buildCurrentEntry (so it
  // gets the updated_at timestamp).
  if (priorFailures > 0 && task.last_failure_class) {
    if (task.last_failure_class === "terminal") {
      // Show any transient predecessors; the terminal entry is the current state.
      const priorTransient = priorFailures - 1;
      if (priorTransient > 0) {
        entries.push({
          label:
            priorTransient === 1
              ? "1 transient failure — retried automatically"
              : `${priorTransient} transient failures — retried automatically`,
          kind: "warning",
          isCurrent: false,
        });
      }
    } else {
      // All priorFailures were transient (last_failure_class === "transient").
      entries.push({
        label:
          priorFailures === 1
            ? "Attempt 1 failed (transient)"
            : `${priorFailures} attempts failed (transient)`,
        kind: "warning",
        isCurrent: false,
      });
    }
  }

  // ── 4. Manual requeue ─────────────────────────────────────────────
  // Shown when the most recent requeue was operator-initiated.
  // Placed after the failure entry so the narrative reads naturally:
  //   "failed → operator intervened and requeued it"
  if (task.retry_origin === "manual") {
    entries.push({
      label: "Manually requeued by operator",
      detail: task.operator_note
        ? `Note: "${truncateTimeline(task.operator_note, 80)}"`
        : undefined,
      kind: "info",
      isCurrent: false,
    });
  }

  // ── 5. Cancellation note ──────────────────────────────────────────
  // Show only when there is a note AND the task was cancelled (not manually
  // retried, since the note was already shown in the manual-requeue entry).
  if (
    task.operator_note &&
    task.retry_origin !== "manual" &&
    (status === "cancelled" || status === "cancel_requested")
  ) {
    entries.push({
      label: "Cancellation note",
      detail: `"${truncateTimeline(task.operator_note, 80)}"`,
      kind: "muted",
      isCurrent: false,
    });
  }

  // ── 6. Current / terminal status (always the last entry) ──────────
  entries.push(buildCurrentEntry(task, attemptCount, maxAttempts));

  return entries;
}

// ── Private helpers ─────────────────────────────────────────────────────────────

/**
 * Build the final timeline entry that represents the task's current (or
 * terminal) state.  This entry always has isCurrent: true.
 *
 * Terminal entries (completed, failed, cancelled, denied) carry the
 * updated_at timestamp so operators know when the outcome was reached.
 * Active entries do not carry a timestamp — updated_at on an in-progress
 * task reflects the last state change, which can be misleading.
 */
function buildCurrentEntry(
  task: Task,
  attemptCount: number,
  maxAttempts: number,
): TimelineEntry {
  const status = task.status;
  const updatedAt = task.updated_at as string | undefined;

  switch (status) {
    case "completed":
      return {
        label:
          attemptCount > 1
            ? `Completed successfully on attempt ${attemptCount}`
            : "Completed successfully",
        timestamp: updatedAt,
        kind: "success",
        isCurrent: true,
      };

    case "failed":
      if (task.last_failure_class === "terminal") {
        // The terminal failure entry lives here (with updated_at timestamp).
        // Any prior transient runs were shown in step 3.
        return {
          label: `Attempt ${attemptCount} failed (terminal)`,
          detail:
            task.error?.code
              ? `${task.error.code}${
                  task.error.message
                    ? ": " + truncateTimeline(task.error.message, 80)
                    : ""
                }`
              : undefined,
          timestamp: updatedAt,
          kind: "error",
          isCurrent: true,
        };
      }
      // Transient failure — either retry exhausted (max_attempts > 1) or
      // single attempt configured with no retries.
      if (maxAttempts > 1) {
        return {
          label: `All ${maxAttempts} attempts exhausted`,
          detail: "Retry limit reached — no further automatic retries scheduled",
          timestamp: updatedAt,
          kind: "error",
          isCurrent: true,
        };
      }
      return {
        label: "Failed",
        timestamp: updatedAt,
        kind: "error",
        isCurrent: true,
      };

    case "cancelled":
      return {
        label: "Cancelled",
        timestamp: updatedAt,
        kind: "muted",
        isCurrent: true,
      };

    case "denied":
      return {
        label: "Denied by policy",
        detail: task.policy_decision?.deny_code
          ? `Code: ${task.policy_decision.deny_code}`
          : undefined,
        timestamp: updatedAt,
        kind: "error",
        isCurrent: true,
      };

    case "cancel_requested":
      return {
        label: "Cancellation in progress",
        detail: "Waiting for the node to cooperatively stop execution",
        kind: "active",
        isCurrent: true,
      };

    case "executing":
      return {
        label:
          attemptCount > 1
            ? `Executing — attempt ${attemptCount} of ${maxAttempts}`
            : "Executing",
        detail: "Agent is currently processing this task",
        kind: "active",
        isCurrent: true,
      };

    case "pending": {
      if (task.retry_origin === "automatic") {
        const detail = task.retry_after
          ? `Eligible ${formatRetryEligibility(task.retry_after as string)}`
          : `Next attempt will be ${attemptCount + 1} of ${maxAttempts}`;
        return {
          label: "Awaiting automatic retry",
          detail,
          kind: "active",
          isCurrent: true,
        };
      }
      if (task.retry_origin === "manual") {
        return {
          label: `Queued for execution (attempt ${attemptCount + 1} of ${maxAttempts})`,
          kind: "active",
          isCurrent: true,
        };
      }
      return {
        label: "Queued — awaiting execution",
        kind: "active",
        isCurrent: true,
      };
    }

    case "routing":
      return {
        label: "Routing to agent",
        kind: "active",
        isCurrent: true,
      };

    case "approved":
      return {
        label: "Approved — awaiting execution",
        kind: "active",
        isCurrent: true,
      };

    case "pending_approval":
      return {
        label: "Awaiting operator approval",
        kind: "active",
        isCurrent: true,
      };

    case "streaming":
      return {
        label: "Streaming results",
        detail: "Agent is streaming output — task will complete shortly",
        kind: "active",
        isCurrent: true,
      };

    default:
      return {
        label: String(status),
        kind: "muted",
        isCurrent: true,
      };
  }
}
