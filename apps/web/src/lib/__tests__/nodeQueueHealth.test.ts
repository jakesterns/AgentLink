/**
 * apps/web — nodeQueueHealth utility tests (M46/M47)
 *
 * Tests the pure helpers in src/lib/nodeQueueHealth.ts without requiring
 * any browser/DOM environment.
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  HEALTH_LIMIT,
  HEALTH_BUCKETS,
  BUCKET_LABEL,
  BUCKET_COLOR,
  BUCKET_SLICE,
  taskToBucket,
  buildHealthCounts,
  buildHealthChipUrl,
  deriveBucketCounts,
  type QueueHealthBucket,
  type BucketRawCounts,
} from "../nodeQueueHealth";
import type { Task } from "@agentlink/protocol";

// ── Fixtures ──────────────────────────────────────────────────────────────────

/** Minimal Task factory — only fields read by nodeQueueHealth helpers. */
function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    task_id:           "task-uuid-0001",
    task_type:         "research",
    status:            "pending" as Task["status"],
    requester_node_id: "requester-node-id",
    requester_user_id: "alice",
    created_at:        new Date(0).toISOString(),
    priority:          5,
    payload:           { instruction: "test", context: {} },
    artifacts:         [],
    attempt_count:     0,
    max_attempts:      3,
    ...overrides,
  } as Task;
}

// ── HEALTH_LIMIT ──────────────────────────────────────────────────────────────

describe("HEALTH_LIMIT", () => {
  it("is a positive integer", () => {
    expect(HEALTH_LIMIT).toBeGreaterThan(0);
    expect(Number.isInteger(HEALTH_LIMIT)).toBe(true);
  });

  it("is greater than SNAPSHOT_LIMIT (5) — provides wider health coverage", () => {
    expect(HEALTH_LIMIT).toBeGreaterThan(5);
  });

  it("is bounded (≤ 200) — prevents excessively large fetches", () => {
    expect(HEALTH_LIMIT).toBeLessThanOrEqual(200);
  });
});

// ── HEALTH_BUCKETS ────────────────────────────────────────────────────────────

describe("HEALTH_BUCKETS", () => {
  it("contains exactly 5 buckets", () => {
    expect(HEALTH_BUCKETS).toHaveLength(5);
  });

  it("starts with active (highest operator priority)", () => {
    expect(HEALTH_BUCKETS[0]).toBe("active");
  });

  it("contains all expected bucket names", () => {
    const expected: QueueHealthBucket[] = [
      "active", "awaiting_retry", "failed", "completed", "cancelled",
    ];
    expect([...HEALTH_BUCKETS]).toEqual(expected);
  });
});

// ── BUCKET_LABEL / BUCKET_COLOR / BUCKET_SLICE ────────────────────────────────

describe("BUCKET_LABEL", () => {
  it("every bucket has a non-empty label", () => {
    for (const bucket of HEALTH_BUCKETS) {
      expect(BUCKET_LABEL[bucket]).toBeTruthy();
    }
  });

  it("active → 'Active'", () => {
    expect(BUCKET_LABEL["active"]).toBe("Active");
  });

  it("awaiting_retry → 'Awaiting Retry'", () => {
    expect(BUCKET_LABEL["awaiting_retry"]).toBe("Awaiting Retry");
  });

  it("failed → 'Failed'", () => {
    expect(BUCKET_LABEL["failed"]).toBe("Failed");
  });
});

describe("BUCKET_COLOR", () => {
  it("every bucket has a CSS hex color", () => {
    for (const bucket of HEALTH_BUCKETS) {
      expect(BUCKET_COLOR[bucket]).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it("failed is red (high attention)", () => {
    expect(BUCKET_COLOR["failed"]).toBe("#ef4444");
  });

  it("completed is green", () => {
    expect(BUCKET_COLOR["completed"]).toBe("#22c55e");
  });

  it("active and awaiting_retry are different colors", () => {
    expect(BUCKET_COLOR["active"]).not.toBe(BUCKET_COLOR["awaiting_retry"]);
  });
});

describe("BUCKET_SLICE", () => {
  it("every bucket maps to a non-empty slice string", () => {
    for (const bucket of HEALTH_BUCKETS) {
      expect(BUCKET_SLICE[bucket]).toBeTruthy();
    }
  });

  it("slice names match bucket names (1:1 for all 5)", () => {
    for (const bucket of HEALTH_BUCKETS) {
      expect(BUCKET_SLICE[bucket]).toBe(bucket);
    }
  });
});

// ── taskToBucket ──────────────────────────────────────────────────────────────

describe("taskToBucket — active bucket", () => {
  it("pending with no retry context → active", () => {
    expect(taskToBucket(makeTask({ status: "pending" as Task["status"], attempt_count: 0 }))).toBe("active");
  });

  it("executing → active", () => {
    expect(taskToBucket(makeTask({ status: "executing" as Task["status"] }))).toBe("active");
  });

  it("streaming → active", () => {
    expect(taskToBucket(makeTask({ status: "streaming" as Task["status"] }))).toBe("active");
  });

  it("cancel_requested → active", () => {
    expect(taskToBucket(makeTask({ status: "cancel_requested" as Task["status"] }))).toBe("active");
  });

  it("routing → active", () => {
    expect(taskToBucket(makeTask({ status: "routing" as Task["status"] }))).toBe("active");
  });

  it("approved → active", () => {
    expect(taskToBucket(makeTask({ status: "approved" as Task["status"] }))).toBe("active");
  });

  it("pending_approval → active", () => {
    expect(taskToBucket(makeTask({ status: "pending_approval" as Task["status"] }))).toBe("active");
  });

  it("unknown status → active (conservative fallback)", () => {
    expect(taskToBucket(makeTask({ status: "mystery_status" as Task["status"] }))).toBe("active");
  });

  it("pending with attempt_count=0 explicitly → active", () => {
    expect(taskToBucket(makeTask({ status: "pending" as Task["status"], attempt_count: 0, retry_origin: undefined }))).toBe("active");
  });
});

describe("taskToBucket — awaiting_retry bucket", () => {
  it("pending + attempt_count=1 → awaiting_retry (pre-M25 heuristic)", () => {
    expect(taskToBucket(makeTask({ status: "pending" as Task["status"], attempt_count: 1 }))).toBe("awaiting_retry");
  });

  it("pending + attempt_count=3 → awaiting_retry", () => {
    expect(taskToBucket(makeTask({ status: "pending" as Task["status"], attempt_count: 3 }))).toBe("awaiting_retry");
  });

  it("pending + retry_origin='automatic' → awaiting_retry (M25)", () => {
    expect(taskToBucket(makeTask({
      status: "pending" as Task["status"],
      attempt_count: 1,
      retry_origin: "automatic",
    }))).toBe("awaiting_retry");
  });

  it("pending + retry_origin='manual' → awaiting_retry (M25)", () => {
    expect(taskToBucket(makeTask({
      status: "pending" as Task["status"],
      attempt_count: 1,
      retry_origin: "manual",
    }))).toBe("awaiting_retry");
  });

  it("pending + retry_origin='automatic' + attempt_count=0 → awaiting_retry (M25 explicit takes precedence)", () => {
    // retry_origin is the M25 explicit signal; attempt_count=0 is irrelevant when retry_origin is set
    expect(taskToBucket(makeTask({
      status: "pending" as Task["status"],
      attempt_count: 0,
      retry_origin: "automatic",
    }))).toBe("awaiting_retry");
  });

  it("non-pending status with attempt_count > 0 is NOT awaiting_retry (executing state)", () => {
    // Only pending tasks can be awaiting_retry; executing with attempt_count > 0 is still active
    expect(taskToBucket(makeTask({
      status: "executing" as Task["status"],
      attempt_count: 2,
    }))).toBe("active");
  });
});

describe("taskToBucket — failed bucket", () => {
  it("failed → failed", () => {
    expect(taskToBucket(makeTask({ status: "failed" as Task["status"] }))).toBe("failed");
  });

  it("denied → failed (policy failure grouped with terminal failures)", () => {
    expect(taskToBucket(makeTask({ status: "denied" as Task["status"] }))).toBe("failed");
  });

  it("failed + last_failure_class='transient' still → failed (not awaiting_retry, already terminal)", () => {
    expect(taskToBucket(makeTask({
      status: "failed" as Task["status"],
      last_failure_class: "transient",
    }))).toBe("failed");
  });
});

describe("taskToBucket — completed bucket", () => {
  it("completed → completed", () => {
    expect(taskToBucket(makeTask({ status: "completed" as Task["status"] }))).toBe("completed");
  });
});

describe("taskToBucket — cancelled bucket", () => {
  it("cancelled → cancelled", () => {
    expect(taskToBucket(makeTask({ status: "cancelled" as Task["status"] }))).toBe("cancelled");
  });
});

// ── buildHealthCounts ─────────────────────────────────────────────────────────

describe("buildHealthCounts", () => {
  it("returns all-zero counts for an empty task list", () => {
    const counts = buildHealthCounts([]);
    expect(counts.active).toBe(0);
    expect(counts.awaiting_retry).toBe(0);
    expect(counts.failed).toBe(0);
    expect(counts.completed).toBe(0);
    expect(counts.cancelled).toBe(0);
  });

  it("counts a single active task", () => {
    const counts = buildHealthCounts([makeTask({ status: "executing" as Task["status"] })]);
    expect(counts.active).toBe(1);
    expect(counts.failed).toBe(0);
  });

  it("counts a single failed task", () => {
    const counts = buildHealthCounts([makeTask({ status: "failed" as Task["status"] })]);
    expect(counts.failed).toBe(1);
    expect(counts.active).toBe(0);
  });

  it("counts a single awaiting_retry task", () => {
    const counts = buildHealthCounts([
      makeTask({ status: "pending" as Task["status"], attempt_count: 1 }),
    ]);
    expect(counts.awaiting_retry).toBe(1);
    expect(counts.active).toBe(0);
  });

  it("counts one task per bucket correctly", () => {
    const tasks = [
      makeTask({ status: "executing" as Task["status"] }),
      makeTask({ status: "pending" as Task["status"], attempt_count: 1 }),
      makeTask({ status: "failed" as Task["status"] }),
      makeTask({ status: "completed" as Task["status"] }),
      makeTask({ status: "cancelled" as Task["status"] }),
    ];
    const counts = buildHealthCounts(tasks);
    expect(counts.active).toBe(1);
    expect(counts.awaiting_retry).toBe(1);
    expect(counts.failed).toBe(1);
    expect(counts.completed).toBe(1);
    expect(counts.cancelled).toBe(1);
  });

  it("accumulates multiple tasks in the same bucket", () => {
    const tasks = [
      makeTask({ status: "failed" as Task["status"] }),
      makeTask({ status: "denied" as Task["status"] }),
      makeTask({ status: "failed" as Task["status"] }),
    ];
    const counts = buildHealthCounts(tasks);
    expect(counts.failed).toBe(3); // failed + denied + failed
  });

  it("sums correctly across all statuses in active bucket", () => {
    const tasks = [
      makeTask({ status: "pending" as Task["status"], attempt_count: 0 }),
      makeTask({ status: "executing" as Task["status"] }),
      makeTask({ status: "routing" as Task["status"] }),
      makeTask({ status: "cancel_requested" as Task["status"] }),
    ];
    const counts = buildHealthCounts(tasks);
    expect(counts.active).toBe(4);
    expect(counts.awaiting_retry).toBe(0);
  });

  it("total tasks = sum of all bucket counts", () => {
    const tasks = [
      makeTask({ status: "executing" as Task["status"] }),
      makeTask({ status: "pending" as Task["status"], attempt_count: 1 }),
      makeTask({ status: "failed" as Task["status"] }),
      makeTask({ status: "completed" as Task["status"] }),
      makeTask({ status: "cancelled" as Task["status"] }),
      makeTask({ status: "denied" as Task["status"] }),
    ];
    const counts = buildHealthCounts(tasks);
    const total = Object.values(counts).reduce((s, n) => s + n, 0);
    expect(total).toBe(tasks.length);
  });

  it("awaiting_retry does not double-count with active", () => {
    // A pending-with-retry task must go to exactly ONE bucket.
    const tasks = [
      makeTask({ status: "pending" as Task["status"], attempt_count: 2, retry_origin: "automatic" }),
      makeTask({ status: "pending" as Task["status"], attempt_count: 0 }), // first-attempt
    ];
    const counts = buildHealthCounts(tasks);
    expect(counts.awaiting_retry).toBe(1);
    expect(counts.active).toBe(1);
    expect(counts.active + counts.awaiting_retry).toBe(2);
  });
});

// ── buildHealthChipUrl ────────────────────────────────────────────────────────

describe("buildHealthChipUrl", () => {
  it("active bucket + targetNodeId → /tasks?slice=active&target_node_id=...", () => {
    const url = buildHealthChipUrl("active", { targetNodeId: "node-abc" });
    expect(url).toContain("slice=active");
    expect(url).toContain("target_node_id=node-abc");
    expect(url).not.toContain("requester_node_id");
  });

  it("failed bucket + targetNodeId → /tasks?slice=failed&target_node_id=...", () => {
    const url = buildHealthChipUrl("failed", { targetNodeId: "node-xyz" });
    expect(url).toContain("slice=failed");
    expect(url).toContain("target_node_id=node-xyz");
  });

  it("awaiting_retry bucket + targetNodeId → correct slice", () => {
    const url = buildHealthChipUrl("awaiting_retry", { targetNodeId: "node-123" });
    expect(url).toContain("slice=awaiting_retry");
    expect(url).toContain("target_node_id=node-123");
  });

  it("active bucket + requesterNodeId → /tasks?slice=active&requester_node_id=...", () => {
    const url = buildHealthChipUrl("active", { requesterNodeId: "req-node-001" });
    expect(url).toContain("slice=active");
    expect(url).toContain("requester_node_id=req-node-001");
    expect(url).not.toContain("target_node_id");
  });

  it("failed bucket + requesterNodeId → correct URL", () => {
    const url = buildHealthChipUrl("failed", { requesterNodeId: "req-node-001" });
    expect(url).toContain("slice=failed");
    expect(url).toContain("requester_node_id=req-node-001");
  });

  it("completed bucket → /tasks?slice=completed&target_node_id=...", () => {
    const url = buildHealthChipUrl("completed", { targetNodeId: "node-abc" });
    expect(url).toContain("slice=completed");
    expect(url).toContain("target_node_id=node-abc");
  });

  it("cancelled bucket → /tasks?slice=cancelled&target_node_id=...", () => {
    const url = buildHealthChipUrl("cancelled", { targetNodeId: "node-abc" });
    expect(url).toContain("slice=cancelled");
  });

  it("no node filters → just /tasks?slice=...", () => {
    const url = buildHealthChipUrl("active", {});
    expect(url).toBe("/tasks?slice=active");
    expect(url).not.toContain("node_id");
  });

  it("returns a string starting with /tasks", () => {
    for (const bucket of ["active", "awaiting_retry", "failed", "completed", "cancelled"] as QueueHealthBucket[]) {
      expect(buildHealthChipUrl(bucket, { targetNodeId: "n" })).toMatch(/^\/tasks/);
    }
  });

  it("both targetNodeId and requesterNodeId can coexist in URL", () => {
    const url = buildHealthChipUrl("failed", {
      targetNodeId: "target-001",
      requesterNodeId: "requester-001",
    });
    expect(url).toContain("target_node_id=target-001");
    expect(url).toContain("requester_node_id=requester-001");
    expect(url).toContain("slice=failed");
  });
});

// ── deriveBucketCounts (M47 server-backed counts) ─────────────────────────────

/** Helper: build a BucketRawCounts object with all-zero defaults. */
function makeRaw(overrides: Partial<BucketRawCounts> = {}): BucketRawCounts {
  return {
    total:                 0,
    awaiting_retry_auto:   0,
    awaiting_retry_manual: 0,
    failed:                0,
    denied:                0,
    completed:             0,
    cancelled:             0,
    ...overrides,
  };
}

describe("deriveBucketCounts", () => {
  it("all-zero raw input → all-zero bucket counts", () => {
    const counts = deriveBucketCounts(makeRaw());
    expect(counts.active).toBe(0);
    expect(counts.awaiting_retry).toBe(0);
    expect(counts.failed).toBe(0);
    expect(counts.completed).toBe(0);
    expect(counts.cancelled).toBe(0);
  });

  it("active is derived by subtraction: total − others", () => {
    // total=10, awaiting_retry=(2+1)=3, failed=(2+1)=3, completed=2, cancelled=1
    // active = 10 - 3 - 3 - 2 - 1 = 1
    const counts = deriveBucketCounts(makeRaw({
      total: 10,
      awaiting_retry_auto: 2,
      awaiting_retry_manual: 1,
      failed: 2,
      denied: 1,
      completed: 2,
      cancelled: 1,
    }));
    expect(counts.active).toBe(1);
    expect(counts.awaiting_retry).toBe(3);
    expect(counts.failed).toBe(3);
    expect(counts.completed).toBe(2);
    expect(counts.cancelled).toBe(1);
  });

  it("awaiting_retry = auto + manual (summed)", () => {
    const counts = deriveBucketCounts(makeRaw({
      total: 7,
      awaiting_retry_auto: 3,
      awaiting_retry_manual: 4,
    }));
    expect(counts.awaiting_retry).toBe(7);
    expect(counts.active).toBe(0); // 7 - 7 = 0
  });

  it("denied is grouped into the failed bucket", () => {
    const counts = deriveBucketCounts(makeRaw({
      total: 5,
      failed: 2,
      denied: 3,
    }));
    expect(counts.failed).toBe(5); // 2 + 3
  });

  it("only completed tasks → completed=N, all others=0", () => {
    const counts = deriveBucketCounts(makeRaw({ total: 42, completed: 42 }));
    expect(counts.completed).toBe(42);
    expect(counts.active).toBe(0);
    expect(counts.awaiting_retry).toBe(0);
    expect(counts.failed).toBe(0);
    expect(counts.cancelled).toBe(0);
  });

  it("active never goes negative (Math.max guard)", () => {
    // Simulates transient inconsistency where component counts exceed total.
    const counts = deriveBucketCounts(makeRaw({
      total: 2,
      failed: 3,   // more than total — pathological case
      completed: 1,
    }));
    expect(counts.active).toBe(0); // Math.max(0, 2 - 0 - 3 - 1 - 0) = Math.max(0, -2)
  });

  it("sum of all bucket counts ≤ total (active is exact when counts are consistent)", () => {
    const raw = makeRaw({
      total: 20,
      awaiting_retry_auto: 3,
      awaiting_retry_manual: 2,
      failed: 4,
      denied: 1,
      completed: 6,
      cancelled: 2,
    });
    const counts = deriveBucketCounts(raw);
    const sum = counts.active + counts.awaiting_retry + counts.failed + counts.completed + counts.cancelled;
    expect(sum).toBe(raw.total); // 2 + 5 + 5 + 6 + 2 = 20
  });

  it("all active — no terminal/retry tasks → active=total", () => {
    const counts = deriveBucketCounts(makeRaw({ total: 8 }));
    expect(counts.active).toBe(8);
    expect(counts.awaiting_retry).toBe(0);
    expect(counts.failed).toBe(0);
  });

  it("total=0 → all zeros regardless of component values", () => {
    // total=0 with spurious non-zero components: active clamped to 0.
    const counts = deriveBucketCounts(makeRaw({
      total: 0,
      completed: 0,
      cancelled: 0,
    }));
    expect(counts.active).toBe(0);
  });

  it("only cancelled tasks", () => {
    const counts = deriveBucketCounts(makeRaw({ total: 15, cancelled: 15 }));
    expect(counts.cancelled).toBe(15);
    expect(counts.active).toBe(0);
  });

  it("returns an object with exactly the five bucket keys", () => {
    const counts = deriveBucketCounts(makeRaw({ total: 1, completed: 1 }));
    expect(Object.keys(counts).sort()).toEqual(
      ["active", "awaiting_retry", "cancelled", "completed", "failed"],
    );
  });
});
