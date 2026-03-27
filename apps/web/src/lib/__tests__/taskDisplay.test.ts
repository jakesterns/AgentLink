/**
 * apps/web — taskDisplay utility tests (M20)
 *
 * Tests the pure display-state derivation and filter-matching logic in
 * src/lib/taskDisplay.ts without requiring any browser/DOM environment.
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  getDisplayState,
  matchesFilter,
  countByFilter,
  hasRetryContext,
  type FilterCategory,
} from "../taskDisplay";
import type { Task } from "@agentlink/protocol";

// ── Minimal task factory ────────────────────────────────────────────────────

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    task_id: "test-task-id",
    task_type: "research",
    requester_node_id: "node-1",
    requester_user_id: "anonymous",
    payload: { instruction: "test" },
    privacy_class: "internal" as Task["privacy_class"],
    priority: 5,
    status: "pending" as Task["status"],
    artifacts: [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    attempt_count: 0,
    max_attempts: 1,
    last_failure_class: undefined,
    retry_after: undefined,
    ...overrides,
  };
}

// ── getDisplayState ───────────────────────────────────────────────────────────

describe("getDisplayState", () => {
  it("fresh pending task → 'pending'", () => {
    const task = makeTask({ status: "pending", attempt_count: 0 });
    expect(getDisplayState(task)).toBe("pending");
  });

  it("pending with no attempt_count field → 'pending'", () => {
    const task = makeTask({ status: "pending" });
    // attempt_count defaults to 0 in factory, explicit undefined path
    const taskNoCount = { ...task, attempt_count: undefined };
    expect(getDisplayState(taskNoCount)).toBe("pending");
  });

  it("pending after one transient failure → 'awaiting_retry'", () => {
    const task = makeTask({ status: "pending", attempt_count: 1, last_failure_class: "transient" });
    expect(getDisplayState(task)).toBe("awaiting_retry");
  });

  it("pending after multiple failures → 'awaiting_retry'", () => {
    const task = makeTask({ status: "pending", attempt_count: 3, last_failure_class: "transient" });
    expect(getDisplayState(task)).toBe("awaiting_retry");
  });

  it("failed with transient failure class → 'retry_exhausted'", () => {
    const task = makeTask({ status: "failed", last_failure_class: "transient" });
    expect(getDisplayState(task)).toBe("retry_exhausted");
  });

  it("failed with terminal failure class → 'failed'", () => {
    const task = makeTask({ status: "failed", last_failure_class: "terminal" });
    expect(getDisplayState(task)).toBe("failed");
  });

  it("failed with no failure class → 'failed'", () => {
    const task = makeTask({ status: "failed", last_failure_class: undefined });
    expect(getDisplayState(task)).toBe("failed");
  });

  it("executing → 'executing'", () => {
    expect(getDisplayState(makeTask({ status: "executing" }))).toBe("executing");
  });

  it("completed → 'completed'", () => {
    expect(getDisplayState(makeTask({ status: "completed" }))).toBe("completed");
  });

  it("cancelled → 'cancelled'", () => {
    expect(getDisplayState(makeTask({ status: "cancelled" }))).toBe("cancelled");
  });

  it("denied → 'denied'", () => {
    expect(getDisplayState(makeTask({ status: "denied" }))).toBe("denied");
  });

  it("pending_approval → 'pending_approval'", () => {
    expect(getDisplayState(makeTask({ status: "pending_approval" }))).toBe("pending_approval");
  });

  it("cancel_requested → 'cancel_requested'", () => {
    expect(getDisplayState(makeTask({ status: "cancel_requested" }))).toBe("cancel_requested");
  });
});

// ── matchesFilter ─────────────────────────────────────────────────────────────

describe("matchesFilter", () => {
  it("'all' filter matches every task", () => {
    const statuses = ["pending", "executing", "completed", "failed", "cancelled", "denied"] as const;
    for (const status of statuses) {
      expect(matchesFilter(makeTask({ status }), "all")).toBe(true);
    }
  });

  it("'active' filter includes pending, awaiting_retry, executing, cancel_requested, pending_approval", () => {
    expect(matchesFilter(makeTask({ status: "pending", attempt_count: 0 }), "active")).toBe(true);
    expect(matchesFilter(makeTask({ status: "pending", attempt_count: 1 }), "active")).toBe(true);
    expect(matchesFilter(makeTask({ status: "executing" }), "active")).toBe(true);
    expect(matchesFilter(makeTask({ status: "cancel_requested" }), "active")).toBe(true);
    expect(matchesFilter(makeTask({ status: "pending_approval" }), "active")).toBe(true);
  });

  it("'active' filter excludes terminal states", () => {
    expect(matchesFilter(makeTask({ status: "completed" }), "active")).toBe(false);
    expect(matchesFilter(makeTask({ status: "failed" }), "active")).toBe(false);
    expect(matchesFilter(makeTask({ status: "cancelled" }), "active")).toBe(false);
    expect(matchesFilter(makeTask({ status: "denied" }), "active")).toBe(false);
  });

  it("'awaiting_retry' filter only matches pending tasks with attempt_count > 0", () => {
    expect(matchesFilter(makeTask({ status: "pending", attempt_count: 1 }), "awaiting_retry")).toBe(true);
    expect(matchesFilter(makeTask({ status: "pending", attempt_count: 0 }), "awaiting_retry")).toBe(false);
    expect(matchesFilter(makeTask({ status: "executing" }), "awaiting_retry")).toBe(false);
    expect(matchesFilter(makeTask({ status: "failed", last_failure_class: "transient" }), "awaiting_retry")).toBe(false);
  });

  it("'completed' filter only matches completed tasks", () => {
    expect(matchesFilter(makeTask({ status: "completed" }), "completed")).toBe(true);
    expect(matchesFilter(makeTask({ status: "failed" }), "completed")).toBe(false);
    expect(matchesFilter(makeTask({ status: "pending" }), "completed")).toBe(false);
  });

  it("'failed' filter matches both terminal-failed and retry_exhausted", () => {
    expect(matchesFilter(makeTask({ status: "failed", last_failure_class: "terminal" }), "failed")).toBe(true);
    expect(matchesFilter(makeTask({ status: "failed", last_failure_class: "transient" }), "failed")).toBe(true);
    expect(matchesFilter(makeTask({ status: "failed", last_failure_class: undefined }), "failed")).toBe(true);
    expect(matchesFilter(makeTask({ status: "completed" }), "failed")).toBe(false);
  });

  it("'cancelled' filter matches both cancelled and denied", () => {
    expect(matchesFilter(makeTask({ status: "cancelled" }), "cancelled")).toBe(true);
    expect(matchesFilter(makeTask({ status: "denied" }), "cancelled")).toBe(true);
    expect(matchesFilter(makeTask({ status: "failed" }), "cancelled")).toBe(false);
  });
});

// ── countByFilter ─────────────────────────────────────────────────────────────

describe("countByFilter", () => {
  it("returns zero counts for empty list", () => {
    const counts = countByFilter([]);
    expect(counts.all).toBe(0);
    expect(counts.active).toBe(0);
    expect(counts.awaiting_retry).toBe(0);
    expect(counts.completed).toBe(0);
    expect(counts.failed).toBe(0);
    expect(counts.cancelled).toBe(0);
  });

  it("counts tasks correctly across categories", () => {
    const tasks: Task[] = [
      makeTask({ status: "pending", attempt_count: 0 }),             // active
      makeTask({ status: "pending", attempt_count: 2 }),             // active + awaiting_retry
      makeTask({ status: "executing" }),                             // active
      makeTask({ status: "completed" }),                             // completed
      makeTask({ status: "failed", last_failure_class: "terminal" }), // failed
      makeTask({ status: "failed", last_failure_class: "transient" }), // failed (retry_exhausted)
      makeTask({ status: "cancelled" }),                             // cancelled
      makeTask({ status: "denied" }),                                // cancelled
    ];
    const counts = countByFilter(tasks);
    expect(counts.all).toBe(8);
    expect(counts.active).toBe(3);       // pending(0) + pending(2) + executing
    expect(counts.awaiting_retry).toBe(1); // only pending(2)
    expect(counts.completed).toBe(1);
    expect(counts.failed).toBe(2);       // terminal + retry_exhausted
    expect(counts.cancelled).toBe(2);    // cancelled + denied
  });

  it("awaiting_retry count is a subset of active count", () => {
    const tasks: Task[] = [
      makeTask({ status: "pending", attempt_count: 0 }),
      makeTask({ status: "pending", attempt_count: 1 }),
      makeTask({ status: "pending", attempt_count: 3 }),
    ];
    const counts = countByFilter(tasks);
    expect(counts.awaiting_retry).toBeLessThanOrEqual(counts.active);
    expect(counts.awaiting_retry).toBe(2);
    expect(counts.active).toBe(3);
  });
});

// ── hasRetryContext ───────────────────────────────────────────────────────────

describe("hasRetryContext", () => {
  it("returns false for default single-attempt task", () => {
    expect(hasRetryContext(makeTask({ max_attempts: 1, attempt_count: 0 }))).toBe(false);
  });

  it("returns true when max_attempts > 1", () => {
    expect(hasRetryContext(makeTask({ max_attempts: 3, attempt_count: 0 }))).toBe(true);
  });

  it("returns true when attempt_count > 0", () => {
    expect(hasRetryContext(makeTask({ max_attempts: 1, attempt_count: 1 }))).toBe(true);
  });

  it("returns true when both max_attempts > 1 and attempt_count > 0", () => {
    expect(hasRetryContext(makeTask({ max_attempts: 3, attempt_count: 2 }))).toBe(true);
  });

  it("handles missing fields gracefully", () => {
    const task = { ...makeTask(), max_attempts: undefined, attempt_count: undefined };
    expect(hasRetryContext(task)).toBe(false);
  });
});
