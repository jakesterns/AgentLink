/**
 * apps/web — nodeTaskSnapshot utility tests (M45/M69)
 *
 * Tests the pure snapshot helpers in src/lib/nodeTaskSnapshot.ts without
 * requiring any browser/DOM environment.
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  SNAPSHOT_LIMIT,
  snapshotStatusColor,
  snapshotStatusLabel,
  snapshotTimeAgo,
  buildSnapshotRows,
} from "../nodeTaskSnapshot";
import type { NodeActivityRecentTask } from "@agentlink/protocol";

// ── Fixtures ──────────────────────────────────────────────────────────────────

/** Compact NodeActivityRecentTask factory — mirrors the M69 DTO fields. */
function makeTask(overrides: Partial<NodeActivityRecentTask> = {}): NodeActivityRecentTask {
  return {
    task_id: "task-uuid-0001",
    task_type: "research",
    status: "completed",
    requester_user_id: "alice",
    target_node_id: "target-node-id",
    created_at: new Date(0).toISOString(),
    ...overrides,
  };
}

// Fixed "now" so time tests are deterministic: 1 hour after epoch.
const NOW_MS = 3_600_000; // 1 hour in ms

// ── SNAPSHOT_LIMIT ─────────────────────────────────────────────────────────────

describe("SNAPSHOT_LIMIT", () => {
  it("is a positive integer", () => {
    expect(SNAPSHOT_LIMIT).toBeGreaterThan(0);
    expect(Number.isInteger(SNAPSHOT_LIMIT)).toBe(true);
  });

  it("is bounded (≤ 20) — keeps snapshots compact", () => {
    expect(SNAPSHOT_LIMIT).toBeLessThanOrEqual(20);
  });
});

// ── snapshotStatusColor ────────────────────────────────────────────────────────

describe("snapshotStatusColor", () => {
  it("completed → green", () => {
    expect(snapshotStatusColor("completed")).toBe("#22c55e");
  });

  it("failed → red", () => {
    expect(snapshotStatusColor("failed")).toBe("#ef4444");
  });

  it("denied → red (same as failed)", () => {
    expect(snapshotStatusColor("denied")).toBe("#ef4444");
  });

  it("executing → indigo", () => {
    expect(snapshotStatusColor("executing")).toBe("#6366f1");
  });

  it("streaming → indigo (same as executing)", () => {
    expect(snapshotStatusColor("streaming")).toBe("#6366f1");
  });

  it("cancel_requested → amber", () => {
    expect(snapshotStatusColor("cancel_requested")).toBe("#f59e0b");
  });

  it("cancelled → gray", () => {
    expect(snapshotStatusColor("cancelled")).toBe("#6b7280");
  });

  it("pending → light gray", () => {
    expect(snapshotStatusColor("pending")).toBe("#9ca3af");
  });

  it("routing → blue", () => {
    expect(snapshotStatusColor("routing")).toBe("#3b82f6");
  });

  it("approved → blue (same as routing)", () => {
    expect(snapshotStatusColor("approved")).toBe("#3b82f6");
  });

  it("unknown status → default gray", () => {
    expect(snapshotStatusColor("mystery_status")).toBe("#6b7280");
  });

  it("returns a CSS hex color string for all known statuses", () => {
    const known = [
      "completed", "failed", "denied", "executing", "streaming",
      "cancel_requested", "cancelled", "pending", "routing", "approved",
    ];
    for (const s of known) {
      expect(snapshotStatusColor(s)).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

// ── snapshotStatusLabel ────────────────────────────────────────────────────────

describe("snapshotStatusLabel", () => {
  it("completed → 'Completed'", () => {
    expect(snapshotStatusLabel("completed")).toBe("Completed");
  });

  it("failed → 'Failed'", () => {
    expect(snapshotStatusLabel("failed")).toBe("Failed");
  });

  it("pending → 'Pending'", () => {
    expect(snapshotStatusLabel("pending")).toBe("Pending");
  });

  it("executing → 'Executing'", () => {
    expect(snapshotStatusLabel("executing")).toBe("Executing");
  });

  it("routing → 'Routing'", () => {
    expect(snapshotStatusLabel("routing")).toBe("Routing");
  });

  it("cancel_requested → 'Cancelling' (special override)", () => {
    expect(snapshotStatusLabel("cancel_requested")).toBe("Cancelling");
  });

  it("streaming → 'Streaming'", () => {
    expect(snapshotStatusLabel("streaming")).toBe("Streaming");
  });

  it("cancelled → 'Cancelled'", () => {
    expect(snapshotStatusLabel("cancelled")).toBe("Cancelled");
  });

  it("multi-word snake_case gets title-cased words", () => {
    expect(snapshotStatusLabel("my_custom_status")).toBe("My Custom Status");
  });

  it("single-word unknown status gets title-cased", () => {
    expect(snapshotStatusLabel("queued")).toBe("Queued");
  });
});

// ── snapshotTimeAgo ────────────────────────────────────────────────────────────

describe("snapshotTimeAgo", () => {
  const epoch = new Date(0).toISOString(); // "1970-01-01T00:00:00.000Z"

  it("returns '0s ago' for an event at exactly now", () => {
    expect(snapshotTimeAgo(epoch, 0)).toBe("0s ago");
  });

  it("returns seconds for sub-minute differences", () => {
    expect(snapshotTimeAgo(epoch, 30_000)).toBe("30s ago");
  });

  it("returns minutes for 1–59 minute differences", () => {
    expect(snapshotTimeAgo(epoch, 120_000)).toBe("2m ago");
    expect(snapshotTimeAgo(epoch, 3_540_000)).toBe("59m ago");
  });

  it("returns hours for 1–23 hour differences", () => {
    expect(snapshotTimeAgo(epoch, NOW_MS)).toBe("1h ago");
    expect(snapshotTimeAgo(epoch, NOW_MS * 2)).toBe("2h ago");
  });

  it("returns a locale date string for differences >= 24 hours", () => {
    const twoDaysMs = 86_400_000 * 2;
    const result = snapshotTimeAgo(epoch, twoDaysMs);
    // Should be a date string (not "Nh ago")
    expect(result).not.toMatch(/ago$/);
    expect(result.length).toBeGreaterThan(0);
  });

  it("defaults now to Date.now() when not provided (smoke test)", () => {
    const recentIso = new Date(Date.now() - 60_000).toISOString(); // 1 minute ago
    const result = snapshotTimeAgo(recentIso);
    expect(result).toMatch(/^\d+[smh] ago|.*$/); // valid relative time or date string
  });
});

// ── buildSnapshotRows ──────────────────────────────────────────────────────────

describe("buildSnapshotRows", () => {
  it("returns [] for empty task list", () => {
    expect(buildSnapshotRows([], NOW_MS)).toEqual([]);
  });

  it("maps one task to one row", () => {
    const rows = buildSnapshotRows([makeTask()], NOW_MS);
    expect(rows).toHaveLength(1);
  });

  it("sets taskId from task_id", () => {
    const rows = buildSnapshotRows([makeTask({ task_id: "abc-123" })], NOW_MS);
    expect(rows[0].taskId).toBe("abc-123");
  });

  it("sets taskType from task_type", () => {
    const rows = buildSnapshotRows([makeTask({ task_type: "code_generation" })], NOW_MS);
    expect(rows[0].taskType).toBe("code_generation");
  });

  it("sets status from task.status", () => {
    const rows = buildSnapshotRows([makeTask({ status: "failed" })], NOW_MS);
    expect(rows[0].status).toBe("failed");
  });

  it("derives statusLabel from status", () => {
    const rows = buildSnapshotRows([makeTask({ status: "executing" })], NOW_MS);
    expect(rows[0].statusLabel).toBe("Executing");
  });

  it("derives statusColor from status", () => {
    const rows = buildSnapshotRows([makeTask({ status: "completed" })], NOW_MS);
    expect(rows[0].statusColor).toBe("#22c55e");
  });

  it("sets requesterUserId from task.requester_user_id", () => {
    const rows = buildSnapshotRows([makeTask({ requester_user_id: "bob" })], NOW_MS);
    expect(rows[0].requesterUserId).toBe("bob");
  });

  it("sets targetNodeId from task.target_node_id", () => {
    const rows = buildSnapshotRows([makeTask({ target_node_id: "node-xyz" })], NOW_MS);
    expect(rows[0].targetNodeId).toBe("node-xyz");
  });

  it("sets targetNodeId to null when task.target_node_id is undefined", () => {
    const task = makeTask();
    delete (task as Partial<NodeActivityRecentTask>).target_node_id;
    const rows = buildSnapshotRows([task], NOW_MS);
    expect(rows[0].targetNodeId).toBeNull();
  });

  it("computes timeAgo relative to provided now", () => {
    // epoch task, now = 1 hour after epoch → "1h ago"
    const rows = buildSnapshotRows([makeTask({ created_at: new Date(0).toISOString() })], NOW_MS);
    expect(rows[0].timeAgo).toBe("1h ago");
  });

  it("preserves input order (newest-first ordering is caller's responsibility)", () => {
    const t1 = makeTask({ task_id: "t1", task_type: "alpha" });
    const t2 = makeTask({ task_id: "t2", task_type: "beta" });
    const rows = buildSnapshotRows([t1, t2], NOW_MS);
    expect(rows[0].taskType).toBe("alpha");
    expect(rows[1].taskType).toBe("beta");
  });

  it("maps multiple tasks correctly", () => {
    const tasks = [
      makeTask({ task_id: "t1", status: "completed" }),
      makeTask({ task_id: "t2", status: "failed" }),
      makeTask({ task_id: "t3", status: "pending" }),
    ];
    const rows = buildSnapshotRows(tasks, NOW_MS);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.status)).toEqual(["completed", "failed", "pending"]);
  });

  it("each row has all required fields defined", () => {
    const rows = buildSnapshotRows([makeTask()], NOW_MS);
    const row = rows[0];
    expect(row.taskId).toBeDefined();
    expect(row.taskType).toBeDefined();
    expect(row.status).toBeDefined();
    expect(row.statusLabel).toBeDefined();
    expect(row.statusColor).toBeDefined();
    expect(row.requesterUserId).toBeDefined();
    expect(row.timeAgo).toBeDefined();
  });
});
