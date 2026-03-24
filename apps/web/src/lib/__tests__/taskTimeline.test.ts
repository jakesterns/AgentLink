/**
 * apps/web — taskTimeline utility tests (M40)
 *
 * Tests the pure timeline derivation helpers in src/lib/taskTimeline.ts
 * without requiring any browser/DOM environment.
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  truncateTimeline,
  formatRetryEligibility,
  getTaskTimeline,
  TIMELINE_KIND_COLOR,
  type TimelineEntry,
} from "../taskTimeline";
import type { Task } from "@agentlink/protocol";

// ── Minimal task factory ────────────────────────────────────────────────────

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    task_id: "t-001",
    task_type: "research",
    requester_node_id: "node-1",
    requester_user_id: "user-1",
    payload: { instruction: "do something" },
    privacy_class: "internal" as Task["privacy_class"],
    priority: 5,
    status: "pending",
    artifacts: [],
    attempt_count: 0,
    max_attempts: 1,
    created_at: "2024-01-01T00:00:00Z" as unknown as Task["created_at"],
    updated_at: "2024-01-01T00:01:00Z" as unknown as Task["updated_at"],
    ...overrides,
  };
}

// ── truncateTimeline ────────────────────────────────────────────────────────

describe("truncateTimeline", () => {
  it("returns the string unchanged when within limit", () => {
    expect(truncateTimeline("hello", 10)).toBe("hello");
  });

  it("returns the string unchanged when exactly at limit", () => {
    expect(truncateTimeline("hello", 5)).toBe("hello");
  });

  it("truncates and appends ellipsis when over limit", () => {
    expect(truncateTimeline("hello world", 8)).toBe("hello w…");
  });

  it("handles limit of 1", () => {
    expect(truncateTimeline("abc", 1)).toBe("…");
  });

  it("handles empty string", () => {
    expect(truncateTimeline("", 5)).toBe("");
  });
});

// ── formatRetryEligibility ───────────────────────────────────────────────────

describe("formatRetryEligibility", () => {
  const NOW = 1_700_000_000_000; // fixed epoch ms

  it("returns 'now (eligible)' when timestamp is in the past", () => {
    const past = new Date(NOW - 1000).toISOString();
    expect(formatRetryEligibility(past, NOW)).toBe("now (eligible)");
  });

  it("returns 'now (eligible)' when timestamp equals now", () => {
    const now = new Date(NOW).toISOString();
    expect(formatRetryEligibility(now, NOW)).toBe("now (eligible)");
  });

  it("returns seconds for < 60s in the future", () => {
    const soon = new Date(NOW + 30_000).toISOString();
    expect(formatRetryEligibility(soon, NOW)).toBe("in 30s");
  });

  it("rounds up partial seconds", () => {
    const soon = new Date(NOW + 30_500).toISOString();
    expect(formatRetryEligibility(soon, NOW)).toBe("in 31s");
  });

  it("returns minutes for >= 60s in the future", () => {
    const later = new Date(NOW + 120_000).toISOString();
    expect(formatRetryEligibility(later, NOW)).toBe("in 2m");
  });

  it("rounds up partial minutes", () => {
    const later = new Date(NOW + 61_000).toISOString();
    expect(formatRetryEligibility(later, NOW)).toBe("in 2m");
  });

  it("returns exactly 1m for 60s", () => {
    const later = new Date(NOW + 60_000).toISOString();
    expect(formatRetryEligibility(later, NOW)).toBe("in 1m");
  });
});

// ── getTaskTimeline — structural helpers ────────────────────────────────────

/** Assert that the last entry has isCurrent: true and all others don't. */
function assertCurrentIsLast(entries: TimelineEntry[]) {
  for (let i = 0; i < entries.length - 1; i++) {
    expect(entries[i].isCurrent).toBe(false);
  }
  expect(entries[entries.length - 1].isCurrent).toBe(true);
}

// ── getTaskTimeline — fresh pending task ────────────────────────────────────

describe("getTaskTimeline — fresh pending task", () => {
  const task = makeTask({ status: "pending", attempt_count: 0 });
  const timeline = getTaskTimeline(task);

  it("has exactly 2 entries (created + queued)", () => {
    expect(timeline).toHaveLength(2);
  });

  it("first entry is created with info kind", () => {
    expect(timeline[0].label).toBe("Task created");
    expect(timeline[0].kind).toBe("info");
  });

  it("last entry is queued/active", () => {
    expect(timeline[1].label).toBe("Queued — awaiting execution");
    expect(timeline[1].kind).toBe("active");
  });

  it("last entry isCurrent", () => assertCurrentIsLast(timeline));
});

// ── getTaskTimeline — completed task (first attempt) ────────────────────────

describe("getTaskTimeline — completed first attempt", () => {
  const task = makeTask({ status: "completed", attempt_count: 1 });
  const timeline = getTaskTimeline(task);

  it("has 2 entries", () => expect(timeline).toHaveLength(2));

  it("current entry is 'Completed successfully'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Completed successfully");
    expect(last.kind).toBe("success");
    expect(last.isCurrent).toBe(true);
  });

  it("carries updated_at timestamp on terminal entry", () => {
    const last = timeline[timeline.length - 1];
    expect(last.timestamp).toBe("2024-01-01T00:01:00Z");
  });
});

// ── getTaskTimeline — completed after retries ───────────────────────────────

describe("getTaskTimeline — completed after multiple attempts", () => {
  const task = makeTask({
    status: "completed",
    attempt_count: 3,
    max_attempts: 3,
    last_failure_class: "transient",
  });
  const timeline = getTaskTimeline(task);

  it("includes a prior failures entry", () => {
    const failureEntry = timeline.find((e) => e.label.includes("transient"));
    expect(failureEntry).toBeDefined();
    expect(failureEntry!.kind).toBe("warning");
  });

  it("current entry mentions attempt number", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Completed successfully on attempt 3");
    expect(last.kind).toBe("success");
  });

  it("current entry isCurrent", () => assertCurrentIsLast(timeline));
});

// ── getTaskTimeline — transient failure, retries exhausted ──────────────────

describe("getTaskTimeline — transient failure exhausted", () => {
  const task = makeTask({
    status: "failed",
    attempt_count: 3,
    max_attempts: 3,
    last_failure_class: "transient",
    updated_at: "2024-01-02T10:00:00Z" as unknown as Task["updated_at"],
  });
  const timeline = getTaskTimeline(task);

  it("includes prior transient failures entry", () => {
    const warn = timeline.find((e) => e.label.includes("transient"));
    expect(warn).toBeDefined();
    expect(warn!.kind).toBe("warning");
    expect(warn!.label).toContain("3");
  });

  it("current entry is 'All N attempts exhausted'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("All 3 attempts exhausted");
    expect(last.kind).toBe("error");
    expect(last.isCurrent).toBe(true);
  });

  it("carries updated_at timestamp", () => {
    const last = timeline[timeline.length - 1];
    expect(last.timestamp).toBe("2024-01-02T10:00:00Z");
  });
});

// ── getTaskTimeline — terminal failure ──────────────────────────────────────

describe("getTaskTimeline — terminal failure", () => {
  const task = makeTask({
    status: "failed",
    attempt_count: 2,
    max_attempts: 3,
    last_failure_class: "terminal",
    error: { code: "FORBIDDEN", message: "Access denied to resource" },
    updated_at: "2024-01-03T08:30:00Z" as unknown as Task["updated_at"],
  });
  const timeline = getTaskTimeline(task);

  it("includes prior transient failures for attempt 1", () => {
    const warn = timeline.find((e) => e.kind === "warning");
    expect(warn).toBeDefined();
    expect(warn!.label).toBe("1 transient failure — retried automatically");
  });

  it("current entry is terminal failure with attempt number", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Attempt 2 failed (terminal)");
    expect(last.kind).toBe("error");
    expect(last.isCurrent).toBe(true);
  });

  it("current entry includes error code in detail", () => {
    const last = timeline[timeline.length - 1];
    expect(last.detail).toContain("FORBIDDEN");
    expect(last.detail).toContain("Access denied to resource");
  });

  it("carries updated_at timestamp", () => {
    const last = timeline[timeline.length - 1];
    expect(last.timestamp).toBe("2024-01-03T08:30:00Z");
  });
});

// ── getTaskTimeline — terminal failure, no prior transients ─────────────────

describe("getTaskTimeline — terminal failure on first attempt", () => {
  const task = makeTask({
    status: "failed",
    attempt_count: 1,
    max_attempts: 1,
    last_failure_class: "terminal",
  });
  const timeline = getTaskTimeline(task);

  it("does not include a prior-failures entry", () => {
    const warn = timeline.find((e) => e.kind === "warning");
    expect(warn).toBeUndefined();
  });

  it("current entry is terminal failure", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Attempt 1 failed (terminal)");
    expect(last.kind).toBe("error");
  });
});

// ── getTaskTimeline — automatic retry pending ───────────────────────────────

describe("getTaskTimeline — pending automatic retry", () => {
  const task = makeTask({
    status: "pending",
    attempt_count: 1,
    max_attempts: 3,
    last_failure_class: "transient",
    retry_origin: "automatic",
    retry_after: "2024-06-01T12:05:00Z" as unknown as Task["retry_after"],
  });
  const timeline = getTaskTimeline(task);

  it("includes prior failure entry", () => {
    const warn = timeline.find((e) => e.kind === "warning");
    expect(warn).toBeDefined();
    expect(warn!.label).toContain("transient");
  });

  it("current entry is 'Awaiting automatic retry'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Awaiting automatic retry");
    expect(last.kind).toBe("active");
    expect(last.isCurrent).toBe(true);
  });

  it("current entry detail mentions retry_after eligibility", () => {
    const last = timeline[timeline.length - 1];
    expect(last.detail).toMatch(/Eligible/);
  });
});

// ── getTaskTimeline — manual requeue ────────────────────────────────────────

describe("getTaskTimeline — manual requeue with operator note", () => {
  const task = makeTask({
    status: "pending",
    attempt_count: 1,
    max_attempts: 2,
    last_failure_class: "terminal",
    retry_origin: "manual",
    operator_note: "Cleared upstream dependency, safe to retry",
  });
  const timeline = getTaskTimeline(task);

  it("includes manual requeue info entry", () => {
    const entry = timeline.find((e) => e.label === "Manually requeued by operator");
    expect(entry).toBeDefined();
    expect(entry!.kind).toBe("info");
  });

  it("manual requeue entry includes the operator note", () => {
    const entry = timeline.find((e) => e.label === "Manually requeued by operator");
    expect(entry!.detail).toContain("Cleared upstream dependency");
  });

  it("current entry is 'Queued for execution'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toContain("Queued for execution");
    expect(last.kind).toBe("active");
  });

  it("does not include a duplicate cancellation note", () => {
    const cancNote = timeline.find((e) => e.label === "Cancellation note");
    expect(cancNote).toBeUndefined();
  });
});

// ── getTaskTimeline — manual requeue note truncated ─────────────────────────

describe("getTaskTimeline — manual requeue long operator note", () => {
  const longNote = "A".repeat(100);
  const task = makeTask({
    status: "pending",
    attempt_count: 1,
    max_attempts: 2,
    last_failure_class: "transient",
    retry_origin: "manual",
    operator_note: longNote,
  });
  const timeline = getTaskTimeline(task);

  it("truncates operator note in detail to ≤80 chars + ellipsis overhead", () => {
    const entry = timeline.find((e) => e.label === "Manually requeued by operator");
    expect(entry!.detail!.length).toBeLessThanOrEqual(90); // quoted + label overhead
    expect(entry!.detail).toContain("…");
  });
});

// ── getTaskTimeline — cancelled with operator note ───────────────────────────

describe("getTaskTimeline — cancelled with operator note", () => {
  const task = makeTask({
    status: "cancelled",
    attempt_count: 0,
    operator_note: "Not needed anymore",
    updated_at: "2024-02-10T09:00:00Z" as unknown as Task["updated_at"],
  });
  const timeline = getTaskTimeline(task);

  it("includes cancellation note entry", () => {
    const note = timeline.find((e) => e.label === "Cancellation note");
    expect(note).toBeDefined();
    expect(note!.kind).toBe("muted");
    expect(note!.detail).toContain("Not needed anymore");
  });

  it("current entry is 'Cancelled'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Cancelled");
    expect(last.kind).toBe("muted");
    expect(last.isCurrent).toBe(true);
  });

  it("carries updated_at timestamp on Cancelled entry", () => {
    const last = timeline[timeline.length - 1];
    expect(last.timestamp).toBe("2024-02-10T09:00:00Z");
  });
});

// ── getTaskTimeline — denied by policy ──────────────────────────────────────

describe("getTaskTimeline — denied by policy", () => {
  const task = makeTask({
    status: "denied",
    attempt_count: 0,
    policy_decision: {
      policy_id: "pol-1",
      effect: "deny",
      deny_code: "HIGH_RISK_TOOL",
      reason: "Tool use not permitted",
    },
    updated_at: "2024-03-01T15:00:00Z" as unknown as Task["updated_at"],
  });
  const timeline = getTaskTimeline(task);

  it("current entry is 'Denied by policy'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Denied by policy");
    expect(last.kind).toBe("error");
    expect(last.isCurrent).toBe(true);
  });

  it("detail includes deny_code", () => {
    const last = timeline[timeline.length - 1];
    expect(last.detail).toContain("HIGH_RISK_TOOL");
  });
});

// ── getTaskTimeline — executing ──────────────────────────────────────────────

describe("getTaskTimeline — executing", () => {
  const task = makeTask({ status: "executing", attempt_count: 1, max_attempts: 1 });
  const timeline = getTaskTimeline(task);

  it("current entry is 'Executing'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Executing");
    expect(last.kind).toBe("active");
    expect(last.isCurrent).toBe(true);
  });

  it("does not carry a timestamp (in-progress)", () => {
    const last = timeline[timeline.length - 1];
    expect(last.timestamp).toBeUndefined();
  });
});

// ── getTaskTimeline — executing second attempt ───────────────────────────────

describe("getTaskTimeline — executing second attempt", () => {
  const task = makeTask({
    status: "executing",
    attempt_count: 2,
    max_attempts: 3,
    last_failure_class: "transient",
  });
  const timeline = getTaskTimeline(task);

  it("prior failure entry reflects 1 prior failure", () => {
    const warn = timeline.find((e) => e.kind === "warning");
    expect(warn).toBeDefined();
    expect(warn!.label).toContain("1");
  });

  it("current entry mentions attempt 2 of 3", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Executing — attempt 2 of 3");
  });
});

// ── getTaskTimeline — deadline present ──────────────────────────────────────

describe("getTaskTimeline — active task with deadline in the future", () => {
  const futureDeadline = new Date(Date.now() + 3_600_000).toISOString();
  const task = makeTask({
    status: "executing",
    attempt_count: 1,
    deadline: futureDeadline as unknown as Task["deadline"],
  });
  const timeline = getTaskTimeline(task);

  it("includes a deadline entry", () => {
    const dl = timeline.find((e) => e.label === "Deadline");
    expect(dl).toBeDefined();
    expect(dl!.kind).toBe("muted"); // not past yet, but muted on terminal — here active
    expect(dl!.timestamp).toBe(futureDeadline);
  });
});

describe("getTaskTimeline — terminal task with deadline in the past", () => {
  const pastDeadline = new Date(Date.now() - 3_600_000).toISOString();
  const task = makeTask({
    status: "completed",
    attempt_count: 1,
    deadline: pastDeadline as unknown as Task["deadline"],
  });
  const timeline = getTaskTimeline(task);

  it("deadline entry has label 'Deadline passed' and is muted (terminal)", () => {
    const dl = timeline.find((e) => e.label === "Deadline passed");
    expect(dl).toBeDefined();
    expect(dl!.kind).toBe("muted");
  });
});

describe("getTaskTimeline — active task with deadline already past", () => {
  const pastDeadline = new Date(Date.now() - 3_600_000).toISOString();
  const task = makeTask({
    status: "executing",
    attempt_count: 1,
    deadline: pastDeadline as unknown as Task["deadline"],
  });
  const timeline = getTaskTimeline(task);

  it("deadline entry is warning kind when active task is past deadline", () => {
    const dl = timeline.find((e) => e.label === "Deadline passed");
    expect(dl).toBeDefined();
    expect(dl!.kind).toBe("warning");
  });
});

// ── getTaskTimeline — missing optional fields ────────────────────────────────

describe("getTaskTimeline — missing optional fields", () => {
  const minimalTask: Task = {
    task_id: "t-min",
    task_type: "noop",
    requester_node_id: "n-1",
    requester_user_id: "u-1",
    payload: { instruction: "x" },
    privacy_class: "internal" as Task["privacy_class"],
    priority: 1,
    status: "pending",
    artifacts: [],
  };

  it("does not throw when all optional fields are absent", () => {
    expect(() => getTaskTimeline(minimalTask)).not.toThrow();
  });

  it("returns at least the created and current entries", () => {
    const timeline = getTaskTimeline(minimalTask);
    expect(timeline.length).toBeGreaterThanOrEqual(2);
    expect(timeline[0].label).toBe("Task created");
    expect(timeline[timeline.length - 1].isCurrent).toBe(true);
  });

  it("created_at timestamp is undefined when not set", () => {
    const timeline = getTaskTimeline(minimalTask);
    expect(timeline[0].timestamp).toBeUndefined();
  });
});

// ── getTaskTimeline — other active statuses ──────────────────────────────────

describe("getTaskTimeline — pending_approval", () => {
  const task = makeTask({ status: "pending_approval" });
  const timeline = getTaskTimeline(task);

  it("current entry is 'Awaiting operator approval'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Awaiting operator approval");
    expect(last.kind).toBe("active");
  });
});

describe("getTaskTimeline — routing", () => {
  const task = makeTask({ status: "routing" });
  const timeline = getTaskTimeline(task);

  it("current entry is 'Routing to agent'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Routing to agent");
    expect(last.kind).toBe("active");
  });
});

describe("getTaskTimeline — streaming", () => {
  const task = makeTask({ status: "streaming" });
  const timeline = getTaskTimeline(task);

  it("current entry is 'Streaming results'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Streaming results");
    expect(last.kind).toBe("active");
  });
});

describe("getTaskTimeline — cancel_requested", () => {
  const task = makeTask({ status: "cancel_requested" });
  const timeline = getTaskTimeline(task);

  it("current entry is 'Cancellation in progress'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Cancellation in progress");
    expect(last.kind).toBe("active");
  });
});

describe("getTaskTimeline — approved", () => {
  const task = makeTask({ status: "approved" });
  const timeline = getTaskTimeline(task);

  it("current entry is 'Approved — awaiting execution'", () => {
    const last = timeline[timeline.length - 1];
    expect(last.label).toBe("Approved — awaiting execution");
    expect(last.kind).toBe("active");
  });
});

// ── TIMELINE_KIND_COLOR ──────────────────────────────────────────────────────

describe("TIMELINE_KIND_COLOR", () => {
  it("has entries for all expected kinds", () => {
    const expected = ["success", "warning", "error", "info", "muted", "active"] as const;
    for (const kind of expected) {
      expect(TIMELINE_KIND_COLOR[kind]).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});
