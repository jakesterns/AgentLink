/**
 * Unit tests for nodeActivityDiff.ts (M59/M65/M66/M67)
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  HIGHLIGHT_DURATION_MS,
  areHealthBucketsEqual,
  areSnapshotRowsEquivalent,
  diffHealthDirection,
  isHealthDirectionChanged,
  diffSnapshot,
  diffNodeActivity,
  diffNodeActivityRefresh,
  formatDelta,
  getRowChangeMarker,
  getRemovalCueText,
  getSnapshotAnnouncementText,
  type HealthBuckets,
  type HealthDirectionDiff,
  type DiffableTask,
  type DiffableNodeActivity,
  type NodeActivityRefreshDiff,
} from "../nodeActivityDiff";

// ── HIGHLIGHT_DURATION_MS ─────────────────────────────────────────────────────

describe("HIGHLIGHT_DURATION_MS", () => {
  it("is a positive integer", () => {
    expect(typeof HIGHLIGHT_DURATION_MS).toBe("number");
    expect(Number.isInteger(HIGHLIGHT_DURATION_MS)).toBe(true);
    expect(HIGHLIGHT_DURATION_MS).toBeGreaterThan(0);
  });

  it("is at least 1 000 ms (long enough for visual perception)", () => {
    expect(HIGHLIGHT_DURATION_MS).toBeGreaterThanOrEqual(1_000);
  });

  it("is less than 10 000 ms (clears well before the next auto-poll cycle)", () => {
    // REFRESH_INTERVAL_MS = 10 000; highlights should not overlap the next poll
    expect(HIGHLIGHT_DURATION_MS).toBeLessThan(10_000);
  });

  it("equals 3 000 ms", () => {
    expect(HIGHLIGHT_DURATION_MS).toBe(3_000);
  });
});

// ── Test fixtures ─────────────────────────────────────────────────────────────

function makeHealth(overrides: Partial<HealthBuckets> = {}): HealthBuckets {
  return {
    total: 0,
    active: 0,
    awaiting_retry: 0,
    failed: 0,
    completed: 0,
    cancelled: 0,
    ...overrides,
  };
}

function makeTask(task_id: string, status = "pending"): DiffableTask {
  return { task_id, status };
}

function makeActivity(
  targeted: DiffableTask[] = [],
  requested: DiffableTask[] = [],
  targetedHealth: Partial<HealthBuckets> = {},
  requestedHealth: Partial<HealthBuckets> = {},
): DiffableNodeActivity {
  return {
    health: {
      targeted: makeHealth(targetedHealth),
      requested: makeHealth(requestedHealth),
    },
    recent: { targeted, requested },
  };
}

// ── areHealthBucketsEqual ─────────────────────────────────────────────────────

describe("areHealthBucketsEqual", () => {
  it("returns true for two empty (all-zero) health buckets", () => {
    expect(areHealthBucketsEqual(makeHealth(), makeHealth())).toBe(true);
  });

  it("returns true for two identical non-zero health buckets", () => {
    const h = makeHealth({ total: 5, active: 2, failed: 1, completed: 2, cancelled: 0, awaiting_retry: 0 });
    expect(areHealthBucketsEqual(h, h)).toBe(true);
  });

  it("returns true for structurally equal but distinct objects", () => {
    const a = makeHealth({ total: 3, active: 1, completed: 2 });
    const b = makeHealth({ total: 3, active: 1, completed: 2 });
    expect(areHealthBucketsEqual(a, b)).toBe(true);
  });

  it("returns false when total differs", () => {
    expect(areHealthBucketsEqual(makeHealth({ total: 3 }), makeHealth({ total: 4 }))).toBe(false);
  });

  it("returns false when active differs", () => {
    expect(areHealthBucketsEqual(makeHealth({ active: 1 }), makeHealth({ active: 2 }))).toBe(false);
  });

  it("returns false when awaiting_retry differs", () => {
    expect(areHealthBucketsEqual(makeHealth({ awaiting_retry: 0 }), makeHealth({ awaiting_retry: 1 }))).toBe(false);
  });

  it("returns false when failed differs", () => {
    expect(areHealthBucketsEqual(makeHealth({ failed: 0 }), makeHealth({ failed: 1 }))).toBe(false);
  });

  it("returns false when completed differs", () => {
    expect(areHealthBucketsEqual(makeHealth({ completed: 5 }), makeHealth({ completed: 6 }))).toBe(false);
  });

  it("returns false when cancelled differs", () => {
    expect(areHealthBucketsEqual(makeHealth({ cancelled: 0 }), makeHealth({ cancelled: 1 }))).toBe(false);
  });

  it("returns false when multiple buckets differ", () => {
    const a = makeHealth({ total: 5, active: 2, completed: 3 });
    const b = makeHealth({ total: 6, active: 3, completed: 3 });
    expect(areHealthBucketsEqual(a, b)).toBe(false);
  });

  it("returns a boolean for any input", () => {
    expect(typeof areHealthBucketsEqual(makeHealth(), makeHealth())).toBe("boolean");
  });
});

// ── areSnapshotRowsEquivalent ─────────────────────────────────────────────────

describe("areSnapshotRowsEquivalent", () => {
  it("returns true for two empty arrays", () => {
    expect(areSnapshotRowsEquivalent([], [])).toBe(true);
  });

  it("returns true for single-task arrays with same id and status", () => {
    expect(areSnapshotRowsEquivalent([makeTask("a", "pending")], [makeTask("a", "pending")])).toBe(true);
  });

  it("returns true for multi-task arrays with same id, status, and order", () => {
    const tasks = [makeTask("a", "pending"), makeTask("b", "executing"), makeTask("c", "completed")];
    expect(areSnapshotRowsEquivalent(tasks, [...tasks])).toBe(true);
  });

  it("returns false when lengths differ", () => {
    expect(areSnapshotRowsEquivalent([makeTask("a")], [makeTask("a"), makeTask("b")])).toBe(false);
    expect(areSnapshotRowsEquivalent([makeTask("a"), makeTask("b")], [makeTask("a")])).toBe(false);
  });

  it("returns false when task IDs differ at the same position", () => {
    expect(areSnapshotRowsEquivalent([makeTask("a")], [makeTask("b")])).toBe(false);
  });

  it("returns false when statuses differ", () => {
    expect(areSnapshotRowsEquivalent([makeTask("a", "pending")], [makeTask("a", "executing")])).toBe(false);
  });

  it("returns false when order differs (order-sensitive check)", () => {
    const prev = [makeTask("a", "pending"), makeTask("b", "executing")];
    const next = [makeTask("b", "executing"), makeTask("a", "pending")];
    expect(areSnapshotRowsEquivalent(prev, next)).toBe(false);
  });

  it("returns false when one task differs mid-array", () => {
    const prev = [makeTask("a"), makeTask("b", "pending"), makeTask("c")];
    const next = [makeTask("a"), makeTask("b", "executing"), makeTask("c")];
    expect(areSnapshotRowsEquivalent(prev, next)).toBe(false);
  });

  it("returns true when the same array reference is passed for both", () => {
    const tasks = [makeTask("a"), makeTask("b")];
    expect(areSnapshotRowsEquivalent(tasks, tasks)).toBe(true);
  });

  it("is consistent: equal arrays both ways", () => {
    const a = [makeTask("x", "completed")];
    const b = [makeTask("x", "completed")];
    expect(areSnapshotRowsEquivalent(a, b)).toBe(true);
    expect(areSnapshotRowsEquivalent(b, a)).toBe(true);
  });

  it("returns a boolean for any input", () => {
    expect(typeof areSnapshotRowsEquivalent([], [])).toBe("boolean");
  });
});

// ── diffHealthDirection ───────────────────────────────────────────────────────

describe("diffHealthDirection", () => {
  it("returns all zeros when prev and next are identical", () => {
    const h = makeHealth({ total: 5, active: 3, completed: 2 });
    const diff = diffHealthDirection(h, h);
    expect(diff.total).toBe(0);
    expect(diff.active).toBe(0);
    expect(diff.awaiting_retry).toBe(0);
    expect(diff.failed).toBe(0);
    expect(diff.completed).toBe(0);
    expect(diff.cancelled).toBe(0);
  });

  it("returns all zeros for two empty health objects", () => {
    const diff = diffHealthDirection(makeHealth(), makeHealth());
    const keys: (keyof HealthDirectionDiff)[] = ["total", "active", "awaiting_retry", "failed", "completed", "cancelled"];
    for (const k of keys) expect(diff[k]).toBe(0);
  });

  it("detects a total increase", () => {
    const prev = makeHealth({ total: 3 });
    const next = makeHealth({ total: 5 });
    expect(diffHealthDirection(prev, next).total).toBe(2);
  });

  it("detects a total decrease", () => {
    const prev = makeHealth({ total: 8 });
    const next = makeHealth({ total: 5 });
    expect(diffHealthDirection(prev, next).total).toBe(-3);
  });

  it("detects active bucket change", () => {
    expect(diffHealthDirection(makeHealth({ active: 0 }), makeHealth({ active: 4 })).active).toBe(4);
    expect(diffHealthDirection(makeHealth({ active: 4 }), makeHealth({ active: 1 })).active).toBe(-3);
  });

  it("detects awaiting_retry bucket change", () => {
    expect(diffHealthDirection(makeHealth({ awaiting_retry: 1 }), makeHealth({ awaiting_retry: 3 })).awaiting_retry).toBe(2);
  });

  it("detects failed bucket change", () => {
    expect(diffHealthDirection(makeHealth({ failed: 2 }), makeHealth({ failed: 3 })).failed).toBe(1);
  });

  it("detects completed bucket change", () => {
    expect(diffHealthDirection(makeHealth({ completed: 10 }), makeHealth({ completed: 12 })).completed).toBe(2);
  });

  it("detects cancelled bucket change", () => {
    expect(diffHealthDirection(makeHealth({ cancelled: 0 }), makeHealth({ cancelled: 1 })).cancelled).toBe(1);
  });

  it("handles multiple buckets changing simultaneously", () => {
    const prev = makeHealth({ total: 5, active: 2, completed: 3 });
    const next = makeHealth({ total: 6, active: 1, failed: 1, completed: 4 });
    const diff = diffHealthDirection(prev, next);
    expect(diff.total).toBe(1);
    expect(diff.active).toBe(-1);
    expect(diff.failed).toBe(1);
    expect(diff.completed).toBe(1);
    expect(diff.awaiting_retry).toBe(0);
    expect(diff.cancelled).toBe(0);
  });

  it("handles large counts without overflow", () => {
    const prev = makeHealth({ total: 10_000, completed: 9_000 });
    const next = makeHealth({ total: 10_001, completed: 9_001 });
    const diff = diffHealthDirection(prev, next);
    expect(diff.total).toBe(1);
    expect(diff.completed).toBe(1);
  });

  it("returns an object with exactly the six expected keys", () => {
    const diff = diffHealthDirection(makeHealth(), makeHealth());
    expect(Object.keys(diff).sort()).toEqual(["active", "awaiting_retry", "cancelled", "completed", "failed", "total"]);
  });
});

// ── isHealthDirectionChanged ──────────────────────────────────────────────────

describe("isHealthDirectionChanged", () => {
  it("returns false when all deltas are zero", () => {
    const diff = diffHealthDirection(makeHealth(), makeHealth());
    expect(isHealthDirectionChanged(diff)).toBe(false);
  });

  it("returns false for identical non-zero health objects", () => {
    const h = makeHealth({ total: 5, active: 2, completed: 3 });
    expect(isHealthDirectionChanged(diffHealthDirection(h, h))).toBe(false);
  });

  it("returns true when total delta is non-zero", () => {
    const diff = diffHealthDirection(makeHealth({ total: 0 }), makeHealth({ total: 1 }));
    expect(isHealthDirectionChanged(diff)).toBe(true);
  });

  it("returns true when active delta is non-zero", () => {
    const diff = diffHealthDirection(makeHealth({ active: 1 }), makeHealth({ active: 0 }));
    expect(isHealthDirectionChanged(diff)).toBe(true);
  });

  it("returns true when awaiting_retry delta is non-zero", () => {
    const diff = diffHealthDirection(makeHealth({ awaiting_retry: 0 }), makeHealth({ awaiting_retry: 2 }));
    expect(isHealthDirectionChanged(diff)).toBe(true);
  });

  it("returns true when failed delta is non-zero", () => {
    const diff = diffHealthDirection(makeHealth({ failed: 2 }), makeHealth({ failed: 3 }));
    expect(isHealthDirectionChanged(diff)).toBe(true);
  });

  it("returns true when completed delta is non-zero", () => {
    const diff = diffHealthDirection(makeHealth({ completed: 5 }), makeHealth({ completed: 6 }));
    expect(isHealthDirectionChanged(diff)).toBe(true);
  });

  it("returns true when cancelled delta is non-zero", () => {
    const diff = diffHealthDirection(makeHealth({ cancelled: 0 }), makeHealth({ cancelled: 1 }));
    expect(isHealthDirectionChanged(diff)).toBe(true);
  });

  it("returns true when multiple deltas are non-zero", () => {
    const prev = makeHealth({ total: 3, active: 2 });
    const next = makeHealth({ total: 5, active: 3, completed: 2 });
    expect(isHealthDirectionChanged(diffHealthDirection(prev, next))).toBe(true);
  });
});

// ── diffSnapshot ──────────────────────────────────────────────────────────────

describe("diffSnapshot", () => {
  it("returns empty rows and no changes for two empty task lists", () => {
    const diff = diffSnapshot([], []);
    expect(diff.rows).toHaveLength(0);
    expect(diff.rowChangeMap.size).toBe(0);
    expect(diff.removalCount).toBe(0);
    expect(diff.hasChanges).toBe(false);
  });

  it("returns all unchanged for identical task lists", () => {
    const tasks = [makeTask("a"), makeTask("b", "executing")];
    const diff = diffSnapshot(tasks, tasks);
    expect(diff.rows).toHaveLength(2);
    expect(diff.rows.every((r) => r.kind === "unchanged")).toBe(true);
    expect(diff.hasChanges).toBe(false);
    expect(diff.rowChangeMap.size).toBe(0);
  });

  it('classifies a task present in next but not in prev as "added"', () => {
    const prev = [makeTask("a")];
    const next = [makeTask("a"), makeTask("b")];
    const diff = diffSnapshot(prev, next);
    const bRow = diff.rows.find((r) => r.taskId === "b");
    expect(bRow?.kind).toBe("added");
    expect(diff.rowChangeMap.has("b")).toBe(true);
    expect(diff.hasChanges).toBe(true);
  });

  it('classifies an entirely new snapshot (prev empty) as all "added"', () => {
    const diff = diffSnapshot([], [makeTask("x"), makeTask("y")]);
    expect(diff.rows).toHaveLength(2);
    expect(diff.rows.every((r) => r.kind === "added")).toBe(true);
    expect(diff.rowChangeMap.size).toBe(2);
    expect(diff.hasChanges).toBe(true);
  });

  it('classifies a task with a changed status as "status_changed"', () => {
    const prev = [makeTask("a", "pending")];
    const next = [makeTask("a", "executing")];
    const diff = diffSnapshot(prev, next);
    expect(diff.rows[0].kind).toBe("status_changed");
    expect(diff.rowChangeMap.has("a")).toBe(true);
    expect(diff.hasChanges).toBe(true);
  });

  it("detects status change from executing to completed", () => {
    const prev = [makeTask("t1", "executing")];
    const next = [makeTask("t1", "completed")];
    expect(diffSnapshot(prev, next).rows[0].kind).toBe("status_changed");
  });

  it("does NOT classify a task as changed when status is identical", () => {
    const prev = [makeTask("a", "failed")];
    const next = [makeTask("a", "failed")];
    const diff = diffSnapshot(prev, next);
    expect(diff.rows[0].kind).toBe("unchanged");
    expect(diff.rowChangeMap.has("a")).toBe(false);
    expect(diff.hasChanges).toBe(false);
  });

  it("sets hasChanges=true when a task was removed from the bounded snapshot", () => {
    // Task "b" present in prev but not in next — it left the window
    const prev = [makeTask("a"), makeTask("b")];
    const next = [makeTask("a")];
    const diff = diffSnapshot(prev, next);
    // "b" is not in rows (it's not in the new snapshot)
    expect(diff.rows.every((r) => r.taskId !== "b")).toBe(true);
    // but the removal still marks hasChanges and contributes to removalCount
    expect(diff.hasChanges).toBe(true);
    expect(diff.removalCount).toBe(1);
  });

  it("rows.length equals nextTasks.length (removed tasks don't get row entries)", () => {
    const prev = [makeTask("a"), makeTask("b"), makeTask("c")];
    const next = [makeTask("a"), makeTask("d")]; // b+c removed, d added
    const diff = diffSnapshot(prev, next);
    expect(diff.rows).toHaveLength(2); // only "a" and "d"
  });

  it("rowChangeMap contains only changed task IDs, not unchanged ones", () => {
    const prev = [makeTask("a", "pending"), makeTask("b", "executing")];
    const next = [makeTask("a", "executing"), makeTask("b", "executing")];
    const diff = diffSnapshot(prev, next);
    expect(diff.rowChangeMap.has("a")).toBe(true);
    expect(diff.rowChangeMap.has("b")).toBe(false);
  });

  it("preserves nextTasks order in rows", () => {
    const prev = [makeTask("a"), makeTask("c")];
    const next = [makeTask("d"), makeTask("a"), makeTask("c")]; // d inserted at front
    const diff = diffSnapshot(prev, next);
    expect(diff.rows.map((r) => r.taskId)).toEqual(["d", "a", "c"]);
  });

  it("handles mixed changes (added + status_changed + unchanged) in one snapshot", () => {
    const prev = [makeTask("keep", "pending"), makeTask("change", "pending")];
    const next = [
      makeTask("new", "pending"),      // added
      makeTask("keep", "pending"),     // unchanged
      makeTask("change", "executing"), // status_changed
    ];
    const diff = diffSnapshot(prev, next);
    expect(diff.rows.find((r) => r.taskId === "new")?.kind).toBe("added");
    expect(diff.rows.find((r) => r.taskId === "keep")?.kind).toBe("unchanged");
    expect(diff.rows.find((r) => r.taskId === "change")?.kind).toBe("status_changed");
    expect(diff.rowChangeMap.size).toBe(2);
    expect(diff.rowChangeMap.has("new")).toBe(true);
    expect(diff.rowChangeMap.has("change")).toBe(true);
    expect(diff.rowChangeMap.has("keep")).toBe(false);
  });

  it("is order-independent for prev lookup (same ids, different order)", () => {
    const prev = [makeTask("b"), makeTask("a")];
    const next = [makeTask("a"), makeTask("b")];
    const diff = diffSnapshot(prev, next);
    expect(diff.rows.every((r) => r.kind === "unchanged")).toBe(true);
    expect(diff.hasChanges).toBe(false);
  });

  // ── M60: rowChangeMap kind differentiation ────────────────────────────────

  it('rowChangeMap.get(id) returns "added" for a new task', () => {
    const diff = diffSnapshot([], [makeTask("new-task", "pending")]);
    expect(diff.rowChangeMap.get("new-task")).toBe("added");
  });

  it('rowChangeMap.get(id) returns "status_changed" for a status transition', () => {
    const diff = diffSnapshot(
      [makeTask("t1", "pending")],
      [makeTask("t1", "executing")],
    );
    expect(diff.rowChangeMap.get("t1")).toBe("status_changed");
  });

  it("rowChangeMap.get(id) returns undefined for an unchanged task", () => {
    const diff = diffSnapshot([makeTask("t1", "pending")], [makeTask("t1", "pending")]);
    expect(diff.rowChangeMap.get("t1")).toBeUndefined();
  });

  it("rowChangeMap correctly differentiates added and status_changed in the same snapshot", () => {
    const prev = [makeTask("old", "pending")];
    const next = [makeTask("brand-new", "pending"), makeTask("old", "executing")];
    const diff = diffSnapshot(prev, next);
    expect(diff.rowChangeMap.get("brand-new")).toBe("added");
    expect(diff.rowChangeMap.get("old")).toBe("status_changed");
    expect(diff.rowChangeMap.size).toBe(2);
  });

  it("rowChangeMap is a Map instance", () => {
    expect(diffSnapshot([], []).rowChangeMap instanceof Map).toBe(true);
  });

  it("row reordering alone (no status change) produces no rowChangeMap entries", () => {
    // Both tasks exist in prev and next with identical statuses — only order differs
    const prev = [makeTask("first", "executing"), makeTask("second", "pending")];
    const next = [makeTask("second", "pending"), makeTask("first", "executing")];
    const diff = diffSnapshot(prev, next);
    expect(diff.rowChangeMap.size).toBe(0);
    expect(diff.hasChanges).toBe(false);
    expect(diff.rows.every((r) => r.kind === "unchanged")).toBe(true);
  });

  it("row reordering with one status change: only the status-changed row is in rowChangeMap", () => {
    const prev = [makeTask("a", "pending"), makeTask("b", "pending")];
    // "b" moved to front AND changed status; "a" just reordered
    const next = [makeTask("b", "executing"), makeTask("a", "pending")];
    const diff = diffSnapshot(prev, next);
    expect(diff.rowChangeMap.get("b")).toBe("status_changed");
    expect(diff.rowChangeMap.has("a")).toBe(false);
    expect(diff.rowChangeMap.size).toBe(1);
  });

  it("removal with no visible row change: rowChangeMap is empty but hasChanges is true", () => {
    // All next tasks are unchanged; only a prev task was removed from the window
    const prev = [makeTask("a", "pending"), makeTask("b", "completed")];
    const next = [makeTask("a", "pending")]; // "b" removed
    const diff = diffSnapshot(prev, next);
    expect(diff.rowChangeMap.size).toBe(0); // no visible rows changed
    expect(diff.removalCount).toBe(1);
    expect(diff.hasChanges).toBe(true);      // but removal marks it changed
  });
});

// ── diffNodeActivity ──────────────────────────────────────────────────────────

describe("diffNodeActivity", () => {
  it("returns hasAnyChange=false when prev and next are identical (empty)", () => {
    const empty = makeActivity();
    expect(diffNodeActivity(empty, empty).hasAnyChange).toBe(false);
  });

  it("returns hasAnyChange=false when snapshots and health are unchanged", () => {
    const tasks = [makeTask("t1", "executing")];
    const health = { total: 3, active: 1, awaiting_retry: 0, failed: 0, completed: 2, cancelled: 0 };
    const prev = makeActivity(tasks, [], health);
    const next = makeActivity([...tasks], [], { ...health });
    expect(diffNodeActivity(prev, next).hasAnyChange).toBe(false);
  });

  it("returns hasAnyChange=true when targeted health total changes", () => {
    const prev = makeActivity([], [], { total: 3 });
    const next = makeActivity([], [], { total: 4 });
    expect(diffNodeActivity(prev, next).hasAnyChange).toBe(true);
  });

  it("returns hasAnyChange=true when requested health changes", () => {
    const prev = makeActivity([], [], {}, { failed: 0 });
    const next = makeActivity([], [], {}, { failed: 1 });
    expect(diffNodeActivity(prev, next).hasAnyChange).toBe(true);
  });

  it("returns hasAnyChange=true when targeted snapshot changes", () => {
    const prev = makeActivity([makeTask("t1", "pending")]);
    const next = makeActivity([makeTask("t1", "executing")]);
    expect(diffNodeActivity(prev, next).hasAnyChange).toBe(true);
  });

  it("returns hasAnyChange=true when requested snapshot changes", () => {
    const prev = makeActivity([], [makeTask("t2", "pending")]);
    const next = makeActivity([], [makeTask("t2", "completed")]);
    expect(diffNodeActivity(prev, next).hasAnyChange).toBe(true);
  });

  it("populates targetedHealth and requestedHealth independently", () => {
    const prev = makeActivity([], [], { failed: 1 }, { active: 2 });
    const next = makeActivity([], [], { failed: 2 }, { active: 1 });
    const diff = diffNodeActivity(prev, next);
    expect(diff.targetedHealth.failed).toBe(1);
    expect(diff.requestedHealth.active).toBe(-1);
  });

  it("populates targetedSnapshot and requestedSnapshot independently", () => {
    const prevT = [makeTask("t1", "pending")];
    const nextT = [makeTask("t1", "executing")];
    const prevR = [makeTask("r1", "completed")];
    const nextR = [makeTask("r1", "completed")]; // unchanged
    const diff = diffNodeActivity(
      makeActivity(prevT, prevR),
      makeActivity(nextT, nextR),
    );
    expect(diff.targetedSnapshot.rowChangeMap.has("t1")).toBe(true);
    expect(diff.requestedSnapshot.hasChanges).toBe(false);
  });

  it("returns the correct structure shape", () => {
    const diff = diffNodeActivity(makeActivity(), makeActivity());
    expect(typeof diff.hasAnyChange).toBe("boolean");
    expect(typeof diff.targetedHealth.total).toBe("number");
    expect(typeof diff.requestedHealth.total).toBe("number");
    expect(Array.isArray(diff.targetedSnapshot.rows)).toBe(true);
    expect(Array.isArray(diff.requestedSnapshot.rows)).toBe(true);
    expect(diff.targetedSnapshot.rowChangeMap instanceof Map).toBe(true);
    expect(diff.requestedSnapshot.rowChangeMap instanceof Map).toBe(true);
  });

  // ── M67 equality guard behavior ───────────────────────────────────────────

  it("no-change: returns hasAnyChange=false with all-zero health diffs and empty snapshot diffs", () => {
    const activity = makeActivity(
      [makeTask("t1", "executing")],
      [makeTask("r1", "pending")],
      { total: 2, active: 1, completed: 1 },
      { total: 1, active: 1 },
    );
    const diff = diffNodeActivity(activity, activity);
    expect(diff.hasAnyChange).toBe(false);
    expect(diff.targetedHealth.total).toBe(0);
    expect(diff.targetedHealth.active).toBe(0);
    expect(diff.requestedHealth.total).toBe(0);
    expect(diff.targetedSnapshot.hasChanges).toBe(false);
    expect(diff.targetedSnapshot.rowChangeMap.size).toBe(0);
    expect(diff.requestedSnapshot.hasChanges).toBe(false);
    expect(diff.requestedSnapshot.rowChangeMap.size).toBe(0);
  });

  it("no-change: snapshot rows are all 'unchanged'", () => {
    const tasks = [makeTask("a", "pending"), makeTask("b", "executing")];
    const diff = diffNodeActivity(makeActivity(tasks, []), makeActivity([...tasks], []));
    expect(diff.targetedSnapshot.rows).toHaveLength(2);
    expect(diff.targetedSnapshot.rows.every((r) => r.kind === "unchanged")).toBe(true);
  });

  it("health-only change: snapshot sections returned with no-change shape", () => {
    const tasks = [makeTask("t1", "pending")];
    const prev = makeActivity(tasks, tasks, { total: 3, active: 2 }, { total: 1 });
    const next = makeActivity([...tasks], [...tasks], { total: 4, active: 3 }, { total: 1 });
    const diff = diffNodeActivity(prev, next);
    expect(diff.hasAnyChange).toBe(true);
    expect(diff.targetedHealth.total).toBe(1);
    // Snapshot guard fires — returned diff must still be correct no-change shape
    expect(diff.targetedSnapshot.hasChanges).toBe(false);
    expect(diff.targetedSnapshot.rowChangeMap.size).toBe(0);
    expect(diff.targetedSnapshot.removalCount).toBe(0);
    expect(diff.requestedSnapshot.hasChanges).toBe(false);
  });

  it("one snapshot changed, other unchanged: unchanged section uses no-change shape", () => {
    const prevT = [makeTask("t1", "pending")];
    const nextT = [makeTask("t1", "executing")];         // changed
    const rTasks = [makeTask("r1", "completed")];        // unchanged

    const prev = makeActivity(prevT, rTasks);
    const next = makeActivity(nextT, [...rTasks]);
    const diff = diffNodeActivity(prev, next);

    expect(diff.hasAnyChange).toBe(true);
    // Changed section: full diff
    expect(diff.targetedSnapshot.rowChangeMap.get("t1")).toBe("status_changed");
    expect(diff.targetedSnapshot.hasChanges).toBe(true);
    // Unchanged section: guard short-circuits, correct no-change result
    expect(diff.requestedSnapshot.hasChanges).toBe(false);
    expect(diff.requestedSnapshot.rowChangeMap.size).toBe(0);
    expect(diff.requestedSnapshot.removalCount).toBe(0);
    expect(diff.requestedSnapshot.rows.every((r) => r.kind === "unchanged")).toBe(true);
  });

  it("one health direction changed, other unchanged: unchanged health yields zero diff", () => {
    const prev = makeActivity([], [], { total: 2, active: 1 }, { total: 3, completed: 3 });
    const next = makeActivity([], [], { total: 3, active: 2 }, { total: 3, completed: 3 });
    const diff = diffNodeActivity(prev, next);
    expect(diff.hasAnyChange).toBe(true);
    expect(diff.targetedHealth.total).toBe(1);
    expect(diff.targetedHealth.active).toBe(1);
    // Requested health guard fires — must be all-zero
    expect(diff.requestedHealth.total).toBe(0);
    expect(diff.requestedHealth.active).toBe(0);
    expect(diff.requestedHealth.completed).toBe(0);
  });

  it("guard outputs match what full diff would have produced for unchanged sections", () => {
    // Verify that the no-change shapes from guards are identical to running
    // the full diff logic on identical inputs (regression guard)
    const tasks = [makeTask("t1", "pending"), makeTask("t2", "executing")];
    const health = makeHealth({ total: 4, active: 2, completed: 2 });

    // Full diff on identical activity (no-change path taken)
    const activity = makeActivity(tasks, tasks, health, health);
    const guardedDiff = diffNodeActivity(activity, activity);

    // What the full diff would have produced on unchanged snapshot
    const fullSnapshotDiff = diffSnapshot(tasks, [...tasks]);
    const fullHealthDiff   = diffHealthDirection(health, health);

    expect(guardedDiff.targetedHealth).toEqual(fullHealthDiff);
    expect(guardedDiff.requestedHealth).toEqual(fullHealthDiff);
    expect(guardedDiff.targetedSnapshot.hasChanges).toBe(fullSnapshotDiff.hasChanges);
    expect(guardedDiff.targetedSnapshot.rowChangeMap.size).toBe(fullSnapshotDiff.rowChangeMap.size);
    expect(guardedDiff.targetedSnapshot.removalCount).toBe(fullSnapshotDiff.removalCount);
    expect(guardedDiff.targetedSnapshot.rows).toHaveLength(fullSnapshotDiff.rows.length);
    expect(guardedDiff.targetedSnapshot.rows.every((r) => r.kind === "unchanged")).toBe(true);
  });
});

// ── formatDelta ───────────────────────────────────────────────────────────────

describe("formatDelta", () => {
  it('returns empty string for 0', () => {
    expect(formatDelta(0)).toBe("");
  });

  it('returns "+1" for positive 1', () => {
    expect(formatDelta(1)).toBe("+1");
  });

  it('returns "+5" for positive 5', () => {
    expect(formatDelta(5)).toBe("+5");
  });

  it('returns "+100" for large positive value', () => {
    expect(formatDelta(100)).toBe("+100");
  });

  it('returns "-1" for negative 1', () => {
    expect(formatDelta(-1)).toBe("-1");
  });

  it('returns "-3" for negative 3', () => {
    expect(formatDelta(-3)).toBe("-3");
  });

  it('returns "-50" for large negative value', () => {
    expect(formatDelta(-50)).toBe("-50");
  });

  it("positive result always starts with '+'", () => {
    expect(formatDelta(7).startsWith("+")).toBe(true);
    expect(formatDelta(42).startsWith("+")).toBe(true);
  });

  it("negative result always starts with '-'", () => {
    expect(formatDelta(-2).startsWith("-")).toBe(true);
  });

  it("non-zero result is never empty", () => {
    for (const n of [-10, -1, 1, 10, 99]) {
      expect(formatDelta(n).length).toBeGreaterThan(0);
    }
  });

  it("zero result is always empty string", () => {
    expect(formatDelta(0)).toBe("");
    expect(formatDelta(-0)).toBe("");
  });
});

// ── getRowChangeMarker ────────────────────────────────────────────────────────

describe("getRowChangeMarker", () => {
  it('returns "new" for "added"', () => {
    expect(getRowChangeMarker("added")).toBe("new");
  });

  it('returns "updated" for "status_changed"', () => {
    expect(getRowChangeMarker("status_changed")).toBe("updated");
  });

  it('returns "" for "unchanged"', () => {
    expect(getRowChangeMarker("unchanged")).toBe("");
  });

  it('returns "" for undefined', () => {
    expect(getRowChangeMarker(undefined)).toBe("");
  });

  it("returns a string for every input", () => {
    const kinds = ["added", "status_changed", "unchanged", undefined] as const;
    for (const k of kinds) {
      expect(typeof getRowChangeMarker(k)).toBe("string");
    }
  });

  it("returns non-empty string only for changed kinds", () => {
    expect(getRowChangeMarker("added").length).toBeGreaterThan(0);
    expect(getRowChangeMarker("status_changed").length).toBeGreaterThan(0);
  });

  it("returns empty string for non-changed kinds", () => {
    expect(getRowChangeMarker("unchanged")).toBe("");
    expect(getRowChangeMarker(undefined)).toBe("");
  });

  it('"added" and "status_changed" produce distinct markers', () => {
    expect(getRowChangeMarker("added")).not.toBe(getRowChangeMarker("status_changed"));
  });

  it("markers do not contain leading or trailing whitespace", () => {
    expect(getRowChangeMarker("added")).toBe(getRowChangeMarker("added").trim());
    expect(getRowChangeMarker("status_changed")).toBe(getRowChangeMarker("status_changed").trim());
  });
});

// ── getRemovalCueText ─────────────────────────────────────────────────────────

describe("getRemovalCueText", () => {
  it("returns empty string for 0", () => {
    expect(getRemovalCueText(0)).toBe("");
  });

  it("returns empty string for negative values", () => {
    expect(getRemovalCueText(-1)).toBe("");
    expect(getRemovalCueText(-100)).toBe("");
  });

  it("returns singular form for 1", () => {
    expect(getRemovalCueText(1)).toBe("1 older task left the visible window");
  });

  it("returns plural form for 2", () => {
    expect(getRemovalCueText(2)).toBe("2 older tasks left the visible window");
  });

  it("returns plural form for large counts", () => {
    expect(getRemovalCueText(10)).toBe("10 older tasks left the visible window");
    expect(getRemovalCueText(100)).toBe("100 older tasks left the visible window");
  });

  it("plural form includes the count as a number prefix", () => {
    const text = getRemovalCueText(3);
    expect(text.startsWith("3 ")).toBe(true);
  });

  it("singular form includes '1' as a number prefix", () => {
    expect(getRemovalCueText(1).startsWith("1 ")).toBe(true);
  });

  it("returns a string for all inputs", () => {
    for (const n of [-1, 0, 1, 2, 5]) {
      expect(typeof getRemovalCueText(n)).toBe("string");
    }
  });

  it("non-zero result is never empty", () => {
    expect(getRemovalCueText(1).length).toBeGreaterThan(0);
    expect(getRemovalCueText(5).length).toBeGreaterThan(0);
  });

  it("singular and plural forms are distinct", () => {
    expect(getRemovalCueText(1)).not.toBe(getRemovalCueText(2));
  });

  // ── M62: diffSnapshot removalCount integration ────────────────────────────

  it("removalCount is 0 when no tasks were removed", () => {
    const tasks = [makeTask("a", "pending"), makeTask("b", "executing")];
    expect(diffSnapshot(tasks, tasks).removalCount).toBe(0);
  });

  it("removalCount equals the number of tasks that left the window", () => {
    const prev = [makeTask("a"), makeTask("b"), makeTask("c")];
    const next = [makeTask("a")]; // b and c left the window
    expect(diffSnapshot(prev, next).removalCount).toBe(2);
  });

  it("removalCount is 0 when prev is empty (no tasks to remove)", () => {
    expect(diffSnapshot([], [makeTask("x")]).removalCount).toBe(0);
  });

  it("removalCount is independent of rowChangeMap (tasks that left produce no row entries)", () => {
    const prev = [makeTask("a", "pending"), makeTask("gone", "pending")];
    const next = [makeTask("a", "pending")]; // "gone" left the window, "a" unchanged
    const diff = diffSnapshot(prev, next);
    expect(diff.removalCount).toBe(1);
    expect(diff.rowChangeMap.size).toBe(0); // "gone" is not in rows — no row entry
    expect(diff.hasChanges).toBe(true);
  });

  it("getRemovalCueText and diffSnapshot.removalCount are consistent for a single removal", () => {
    const diff = diffSnapshot([makeTask("a"), makeTask("b")], [makeTask("a")]);
    expect(getRemovalCueText(diff.removalCount)).toBe("1 older task left the visible window");
  });

  it("getRemovalCueText and diffSnapshot.removalCount are consistent for multiple removals", () => {
    const prev = [makeTask("a"), makeTask("b"), makeTask("c")];
    const diff = diffSnapshot(prev, [makeTask("a")]);
    expect(getRemovalCueText(diff.removalCount)).toBe("2 older tasks left the visible window");
  });
});

// ── getSnapshotAnnouncementText ───────────────────────────────────────────────

describe("getSnapshotAnnouncementText", () => {
  it("returns empty string for a no-change snapshot (both empty)", () => {
    const diff = diffSnapshot([], []);
    expect(getSnapshotAnnouncementText("targeted tasks", diff)).toBe("");
  });

  it("returns empty string when task lists are identical", () => {
    const tasks = [makeTask("a", "pending"), makeTask("b", "executing")];
    const diff = diffSnapshot(tasks, tasks);
    expect(getSnapshotAnnouncementText("targeted tasks", diff)).toBe("");
  });

  it("returns singular added announcement", () => {
    const diff = diffSnapshot([], [makeTask("new-task")]);
    expect(getSnapshotAnnouncementText("targeted tasks", diff))
      .toBe("Recent targeted tasks updated: 1 new task");
  });

  it("returns plural added announcement", () => {
    const diff = diffSnapshot([], [makeTask("a"), makeTask("b")]);
    expect(getSnapshotAnnouncementText("targeted tasks", diff))
      .toBe("Recent targeted tasks updated: 2 new tasks");
  });

  it("returns singular status-changed announcement", () => {
    const diff = diffSnapshot([makeTask("a", "pending")], [makeTask("a", "executing")]);
    expect(getSnapshotAnnouncementText("targeted tasks", diff))
      .toBe("Recent targeted tasks updated: 1 task updated");
  });

  it("returns plural status-changed announcement", () => {
    const diff = diffSnapshot(
      [makeTask("a", "pending"), makeTask("b", "pending")],
      [makeTask("a", "executing"), makeTask("b", "completed")],
    );
    expect(getSnapshotAnnouncementText("targeted tasks", diff))
      .toBe("Recent targeted tasks updated: 2 tasks updated");
  });

  it("returns singular removal announcement", () => {
    const diff = diffSnapshot([makeTask("a"), makeTask("b")], [makeTask("a")]);
    expect(getSnapshotAnnouncementText("targeted tasks", diff))
      .toBe("Recent targeted tasks updated: 1 older task left the visible window");
  });

  it("returns plural removal announcement", () => {
    const prev = [makeTask("a"), makeTask("b"), makeTask("c")];
    const diff = diffSnapshot(prev, [makeTask("a")]);
    expect(getSnapshotAnnouncementText("targeted tasks", diff))
      .toBe("Recent targeted tasks updated: 2 older tasks left the visible window");
  });

  it("combines added and status-changed", () => {
    const prev = [makeTask("existing", "pending")];
    const next = [makeTask("brand-new", "pending"), makeTask("existing", "executing")];
    const diff = diffSnapshot(prev, next);
    expect(getSnapshotAnnouncementText("targeted tasks", diff))
      .toBe("Recent targeted tasks updated: 1 new task, 1 task updated");
  });

  it("combines all three kinds in order: new, updated, removal", () => {
    const prev = [makeTask("existing", "pending"), makeTask("removed", "completed")];
    const next = [makeTask("brand-new", "pending"), makeTask("existing", "executing")];
    const diff = diffSnapshot(prev, next);
    expect(getSnapshotAnnouncementText("targeted tasks", diff))
      .toBe("Recent targeted tasks updated: 1 new task, 1 task updated, 1 older task left the visible window");
  });

  it("uses the provided section label in the output", () => {
    const diff = diffSnapshot([], [makeTask("x")]);
    expect(getSnapshotAnnouncementText("requested tasks", diff))
      .toBe("Recent requested tasks updated: 1 new task");
    expect(getSnapshotAnnouncementText("targeted tasks", diff))
      .toBe("Recent targeted tasks updated: 1 new task");
  });

  it("returns a string for any input", () => {
    const diff = diffSnapshot([], []);
    expect(typeof getSnapshotAnnouncementText("targeted tasks", diff)).toBe("string");
  });

  it("removal-only diff produces a non-empty announcement", () => {
    const diff = diffSnapshot([makeTask("a"), makeTask("b")], [makeTask("a")]);
    expect(getSnapshotAnnouncementText("targeted tasks", diff).length).toBeGreaterThan(0);
  });

  it("multiple added tasks uses plural form", () => {
    const diff = diffSnapshot([], [makeTask("a"), makeTask("b"), makeTask("c")]);
    const text = getSnapshotAnnouncementText("targeted tasks", diff);
    expect(text).toContain("3 new tasks");
  });

  it("multiple status-changed tasks uses plural form", () => {
    const prev = [makeTask("a", "pending"), makeTask("b", "pending"), makeTask("c", "pending")];
    const next = [makeTask("a", "executing"), makeTask("b", "completed"), makeTask("c", "failed")];
    const diff = diffSnapshot(prev, next);
    const text = getSnapshotAnnouncementText("targeted tasks", diff);
    expect(text).toContain("3 tasks updated");
  });

  it("does not include parts for zero-count change kinds", () => {
    // Only status_changed — no added, no removals
    const diff = diffSnapshot([makeTask("a", "pending")], [makeTask("a", "executing")]);
    const text = getSnapshotAnnouncementText("targeted tasks", diff);
    expect(text).not.toContain("new task");
    expect(text).not.toContain("left the visible window");
    expect(text).toContain("1 task updated");
  });
});

// ── diffNodeActivityRefresh ───────────────────────────────────────────────────

describe("diffNodeActivityRefresh", () => {
  // ── Structure ─────────────────────────────────────────────────────────────

  it("returns an object with all NodeActivityDiff fields plus snapshotAnnouncementText", () => {
    const diff: NodeActivityRefreshDiff = diffNodeActivityRefresh(makeActivity(), makeActivity());
    expect(typeof diff.hasAnyChange).toBe("boolean");
    expect(typeof diff.targetedHealth.total).toBe("number");
    expect(typeof diff.requestedHealth.total).toBe("number");
    expect(Array.isArray(diff.targetedSnapshot.rows)).toBe(true);
    expect(Array.isArray(diff.requestedSnapshot.rows)).toBe(true);
    expect(diff.targetedSnapshot.rowChangeMap instanceof Map).toBe(true);
    expect(diff.requestedSnapshot.rowChangeMap instanceof Map).toBe(true);
    expect(typeof diff.snapshotAnnouncementText).toBe("string");
  });

  // ── No-change behavior / M66 fast path ───────────────────────────────────

  it("returns hasAnyChange=false and snapshotAnnouncementText='' for identical empty activities", () => {
    const empty = makeActivity();
    const diff = diffNodeActivityRefresh(empty, empty);
    expect(diff.hasAnyChange).toBe(false);
    expect(diff.snapshotAnnouncementText).toBe("");
  });

  it("returns hasAnyChange=false and snapshotAnnouncementText='' when all data is unchanged", () => {
    const tasks = [makeTask("t1", "executing"), makeTask("t2", "pending")];
    const health = { total: 4, active: 2, awaiting_retry: 0, failed: 0, completed: 2, cancelled: 0 };
    const prev = makeActivity(tasks, tasks, health, health);
    const next = makeActivity([...tasks], [...tasks], { ...health }, { ...health });
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.hasAnyChange).toBe(false);
    expect(diff.snapshotAnnouncementText).toBe("");
  });

  it("fast path: snapshotAnnouncementText is '' whenever hasAnyChange is false", () => {
    // Exhaustive check: any no-change input must yield empty announcement text
    const activity = makeActivity(
      [makeTask("t1", "pending"), makeTask("t2", "executing")],
      [makeTask("r1", "completed")],
      { total: 5, active: 2, failed: 1, completed: 2, cancelled: 0, awaiting_retry: 0 },
      { total: 3, completed: 3, active: 0, failed: 0, cancelled: 0, awaiting_retry: 0 },
    );
    const diff = diffNodeActivityRefresh(activity, activity);
    expect(diff.hasAnyChange).toBe(false);
    expect(diff.snapshotAnnouncementText).toBe("");
  });

  it("fast path: only-health-changed diff still yields snapshotAnnouncementText=''", () => {
    // Health changed but snapshot unchanged — fast path not taken (hasAnyChange=true)
    // but getSnapshotAnnouncementText returns "" so the result should still be ""
    const prevH = { total: 3, active: 2, failed: 0, completed: 1, cancelled: 0, awaiting_retry: 0 };
    const nextH = { total: 4, active: 3, failed: 0, completed: 1, cancelled: 0, awaiting_retry: 0 };
    const tasks = [makeTask("t1", "pending")];
    const prev = makeActivity(tasks, tasks, prevH, {});
    const next = makeActivity([...tasks], [...tasks], nextH, {});
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.hasAnyChange).toBe(true);        // health changed
    expect(diff.targetedHealth.total).toBe(1);   // confirmed health delta
    expect(diff.snapshotAnnouncementText).toBe(""); // no snapshot change → still ""
  });

  it("no-change diff produces the same result as diffNodeActivity for all shared fields", () => {
    const activity = makeActivity(
      [makeTask("t1", "pending")],
      [makeTask("r1", "completed")],
      { total: 3, active: 1 },
      { total: 2, completed: 1 },
    );
    const base = diffNodeActivity(activity, activity);
    const refresh = diffNodeActivityRefresh(activity, activity);
    expect(refresh.hasAnyChange).toBe(base.hasAnyChange);
    expect(refresh.targetedHealth).toEqual(base.targetedHealth);
    expect(refresh.requestedHealth).toEqual(base.requestedHealth);
    expect(refresh.targetedSnapshot.hasChanges).toBe(base.targetedSnapshot.hasChanges);
    expect(refresh.requestedSnapshot.hasChanges).toBe(base.requestedSnapshot.hasChanges);
  });

  it("fast path result still contains all NodeActivityDiff fields", () => {
    const activity = makeActivity([makeTask("t1", "pending")], [], { total: 2, active: 1 }, {});
    const diff = diffNodeActivityRefresh(activity, activity);
    // Fast path triggered (hasAnyChange=false)
    expect(diff.hasAnyChange).toBe(false);
    // All structural fields still present and valid
    expect(typeof diff.targetedHealth.total).toBe("number");
    expect(typeof diff.requestedHealth.total).toBe("number");
    expect(diff.targetedSnapshot.rowChangeMap instanceof Map).toBe(true);
    expect(diff.requestedSnapshot.rowChangeMap instanceof Map).toBe(true);
    expect(Array.isArray(diff.targetedSnapshot.rows)).toBe(true);
    expect(typeof diff.snapshotAnnouncementText).toBe("string");
  });

  // ── Health-only change ────────────────────────────────────────────────────

  it("health-only change: hasAnyChange=true, snapshotAnnouncementText=''", () => {
    const prev = makeActivity([], [], { total: 3, active: 2 }, {});
    const next = makeActivity([], [], { total: 4, active: 3 }, {});
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.hasAnyChange).toBe(true);
    expect(diff.targetedHealth.total).toBe(1);
    expect(diff.targetedHealth.active).toBe(1);
    // No snapshot changes — announcement should be empty
    expect(diff.snapshotAnnouncementText).toBe("");
  });

  it("requested health-only change: snapshotAnnouncementText=''", () => {
    const prev = makeActivity([], [], {}, { failed: 1 });
    const next = makeActivity([], [], {}, { failed: 2 });
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.hasAnyChange).toBe(true);
    expect(diff.requestedHealth.failed).toBe(1);
    expect(diff.snapshotAnnouncementText).toBe("");
  });

  // ── Snapshot-only change ──────────────────────────────────────────────────

  it("targeted snapshot add: snapshotAnnouncementText includes targeted section", () => {
    const prev = makeActivity([], []);
    const next = makeActivity([makeTask("new-t", "pending")], []);
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.hasAnyChange).toBe(true);
    expect(diff.snapshotAnnouncementText).toBe("Recent targeted tasks updated: 1 new task");
  });

  it("requested snapshot status change: snapshotAnnouncementText includes requested section", () => {
    const prev = makeActivity([], [makeTask("r1", "pending")]);
    const next = makeActivity([], [makeTask("r1", "executing")]);
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.hasAnyChange).toBe(true);
    expect(diff.snapshotAnnouncementText).toBe("Recent requested tasks updated: 1 task updated");
  });

  it("targeted removal: snapshotAnnouncementText reflects bounded-window removal", () => {
    const prev = makeActivity([makeTask("a"), makeTask("b")], []);
    const next = makeActivity([makeTask("a")], []);
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.snapshotAnnouncementText).toBe("Recent targeted tasks updated: 1 older task left the visible window");
  });

  // ── Both sections have changes ────────────────────────────────────────────

  it("both sections changed: snapshotAnnouncementText joins them with '. '", () => {
    const prev = makeActivity([makeTask("t1", "pending")], [makeTask("r1", "pending")]);
    const next = makeActivity([makeTask("t1", "executing")], [makeTask("r1", "completed")]);
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.snapshotAnnouncementText).toBe(
      "Recent targeted tasks updated: 1 task updated. Recent requested tasks updated: 1 task updated",
    );
  });

  it("only targeted changed: snapshotAnnouncementText has no '. ' separator", () => {
    const prev = makeActivity([makeTask("t1", "pending")], [makeTask("r1", "pending")]);
    const next = makeActivity([makeTask("t1", "executing")], [makeTask("r1", "pending")]);
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.snapshotAnnouncementText).not.toContain(". ");
    expect(diff.snapshotAnnouncementText).toContain("targeted tasks");
  });

  it("only requested changed: snapshotAnnouncementText has no '. ' separator", () => {
    const prev = makeActivity([makeTask("t1", "pending")], [makeTask("r1", "pending")]);
    const next = makeActivity([makeTask("t1", "pending")], [makeTask("r1", "completed")]);
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.snapshotAnnouncementText).not.toContain(". ");
    expect(diff.snapshotAnnouncementText).toContain("requested tasks");
  });

  // ── Combined health + snapshot change ─────────────────────────────────────

  it("combined: targeted failed+1, one new targeted row, one requested status update", () => {
    const prev = makeActivity(
      [makeTask("existing", "pending")],
      [makeTask("r1", "pending")],
      { total: 3, failed: 0 },
      { total: 2 },
    );
    const next = makeActivity(
      [makeTask("brand-new", "pending"), makeTask("existing", "pending")],
      [makeTask("r1", "executing")],
      { total: 4, failed: 1 },
      { total: 2 },
    );
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.hasAnyChange).toBe(true);
    expect(diff.targetedHealth.failed).toBe(1);
    expect(diff.targetedHealth.total).toBe(1);
    expect(diff.targetedSnapshot.rowChangeMap.get("brand-new")).toBe("added");
    expect(diff.requestedSnapshot.rowChangeMap.get("r1")).toBe("status_changed");
    expect(diff.snapshotAnnouncementText).toContain("Recent targeted tasks updated: 1 new task");
    expect(diff.snapshotAnnouncementText).toContain("Recent requested tasks updated: 1 task updated");
  });

  // ── Section isolation ─────────────────────────────────────────────────────

  it("targeted and requested snapshots remain independently computed", () => {
    const prev = makeActivity([makeTask("t1", "pending")], [makeTask("r1", "completed")]);
    const next = makeActivity([makeTask("t1", "executing")], [makeTask("r1", "completed")]);
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.targetedSnapshot.rowChangeMap.has("t1")).toBe(true);
    expect(diff.requestedSnapshot.rowChangeMap.size).toBe(0);
    expect(diff.requestedSnapshot.hasChanges).toBe(false);
  });

  it("targeted and requested health deltas remain independently computed", () => {
    const prev = makeActivity([], [], { active: 2, failed: 0 }, { active: 0, completed: 5 });
    const next = makeActivity([], [], { active: 3, failed: 1 }, { active: 0, completed: 6 });
    const diff = diffNodeActivityRefresh(prev, next);
    expect(diff.targetedHealth.active).toBe(1);
    expect(diff.targetedHealth.failed).toBe(1);
    expect(diff.requestedHealth.active).toBe(0);
    expect(diff.requestedHealth.completed).toBe(1);
  });

  // ── Announcement parity with getSnapshotAnnouncementText ──────────────────

  it("snapshotAnnouncementText matches what getSnapshotAnnouncementText would produce for targeted", () => {
    const prevT = [makeTask("t1", "pending")];
    const nextT = [makeTask("t1", "executing")];
    const prev = makeActivity(prevT, []);
    const next = makeActivity(nextT, []);
    const diff = diffNodeActivityRefresh(prev, next);
    const expected = getSnapshotAnnouncementText("targeted tasks", diff.targetedSnapshot);
    expect(diff.snapshotAnnouncementText).toBe(expected);
  });

  it("snapshotAnnouncementText matches joined getSnapshotAnnouncementText for both sections", () => {
    const prev = makeActivity([makeTask("t1", "pending")], [makeTask("r1", "pending")]);
    const next = makeActivity([makeTask("t2", "pending")], [makeTask("r1", "executing")]);
    const diff = diffNodeActivityRefresh(prev, next);
    const tText = getSnapshotAnnouncementText("targeted tasks",  diff.targetedSnapshot);
    const rText = getSnapshotAnnouncementText("requested tasks", diff.requestedSnapshot);
    const expected = [tText, rText].filter(Boolean).join(". ");
    expect(diff.snapshotAnnouncementText).toBe(expected);
  });

  // ── diffNodeActivity parity ───────────────────────────────────────────────

  it("base fields match diffNodeActivity output exactly", () => {
    const prev = makeActivity(
      [makeTask("t1", "pending")],
      [makeTask("r1", "completed")],
      { total: 5, active: 2, failed: 1 },
      { total: 3, completed: 3 },
    );
    const next = makeActivity(
      [makeTask("t1", "executing"), makeTask("t2", "pending")],
      [makeTask("r1", "completed")],
      { total: 6, active: 3, failed: 1 },
      { total: 3, completed: 3 },
    );
    const base    = diffNodeActivity(prev, next);
    const refresh = diffNodeActivityRefresh(prev, next);
    expect(refresh.hasAnyChange).toBe(base.hasAnyChange);
    expect(refresh.targetedHealth).toEqual(base.targetedHealth);
    expect(refresh.requestedHealth).toEqual(base.requestedHealth);
    expect(refresh.targetedSnapshot.hasChanges).toBe(base.targetedSnapshot.hasChanges);
    expect(refresh.targetedSnapshot.removalCount).toBe(base.targetedSnapshot.removalCount);
    expect(refresh.requestedSnapshot.hasChanges).toBe(base.requestedSnapshot.hasChanges);
  });
});
