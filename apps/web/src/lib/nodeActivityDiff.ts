/**
 * AgentLink — node activity snapshot diff helpers (M59/M61/M63/M65/M66/M67)
 *
 * Pure functions for computing lightweight diffs between consecutive
 * NodeActivity snapshots.  No I/O, no React — fully unit-testable.
 *
 * ── Structural types ────────────────────────────────────────────────────────
 * HIGHLIGHT_DURATION_MS           — duration before visual change highlights are cleared
 * HealthBuckets                   — minimal structural subset of NodeQueueBuckets
 * HealthDirectionDiff             — per-bucket deltas (signed integers) for one queue direction
 * SnapshotChangeKind              — classification of a task row relative to the previous snapshot
 * SnapshotRowDiff                 — (taskId, kind) pair for a single row present in the new snapshot
 * SnapshotDiff                    — full diff for one recent-task snapshot direction
 * NodeActivityDiff                — combined diff across both health directions and both snapshots
 * NodeActivityRefreshDiff         — NodeActivityDiff + prebuilt snapshotAnnouncementText (M65)
 * DiffableTask                    — structural subset of Task required for diffing
 * DiffableNodeActivity            — structural subset of NodeActivity required for diffing
 *
 * ── Equality guards (M67) ───────────────────────────────────────────────────
 * areHealthBucketsEqual()         — true if all six bucket counts are identical
 * areSnapshotRowsEquivalent()     — true if task arrays match by task_id, status, and order
 *
 * ── Base diff helpers ───────────────────────────────────────────────────────
 * diffHealthDirection()           — compute per-bucket deltas between two HealthBuckets
 * isHealthDirectionChanged()      — predicate: true if any bucket delta is non-zero
 * diffSnapshot()                  — classify each row in the new snapshot relative to the old one (M60: rowChangeMap)
 * diffNodeActivity()              — structural diff primitive with M67 equality guards
 *
 * ── UI refresh-outcome helper ───────────────────────────────────────────────
 * diffNodeActivityRefresh()       — coalesced refresh-diff entry point with no-change fast path (M65/M66);
 *                                   returns health + snapshot diffs + prebuilt snapshotAnnouncementText;
 *                                   use this in NodeActivitySection instead of diffNodeActivity()
 *
 * ── Section-level presentation helpers ─────────────────────────────────────
 * formatDelta()                   — "+N" / "−N" / "" human-readable string for a signed integer delta
 * getRowChangeMarker()            — non-color text marker for a changed row ("new" | "updated" | "") (M61)
 * getRemovalCueText()             — section-level cue text for bounded-window removals (M62)
 * getSnapshotAnnouncementText()   — accessible announcement for meaningful snapshot changes (M63)
 */

// ── Constants ─────────────────────────────────────────────────────────────────

/**
 * Duration (ms) before visual change highlights are automatically cleared.
 *
 * 3 s is long enough for the operator's eye to catch the highlighted change
 * after a refresh but short enough that highlights do not linger past the
 * next automatic poll cycle (REFRESH_INTERVAL_MS = 10 s).
 */
export const HIGHLIGHT_DURATION_MS = 3_000;

// ── Structural types ──────────────────────────────────────────────────────────

/**
 * Minimal structural subset of NodeQueueBuckets sufficient for diffing.
 *
 * Structurally compatible with NodeQueueBuckets from @agentlink/protocol —
 * keeps this module free of protocol package imports.
 */
export interface HealthBuckets {
  total: number;
  active: number;
  awaiting_retry: number;
  failed: number;
  completed: number;
  cancelled: number;
}

/**
 * Per-bucket signed deltas for one queue direction (targeted or requested).
 *
 * Positive value = count increased; negative = decreased; zero = unchanged.
 * Mirrors the shape of HealthBuckets exactly so callers can index it with
 * any HealthBuckets key.
 */
export interface HealthDirectionDiff {
  total: number;
  active: number;
  awaiting_retry: number;
  failed: number;
  completed: number;
  cancelled: number;
}

/**
 * Classification of a task row in the new snapshot relative to the old one.
 *
 *  added           — taskId not present in the previous snapshot
 *  status_changed  — taskId present in both; status differs
 *  unchanged       — taskId present in both; status identical
 */
export type SnapshotChangeKind = "added" | "status_changed" | "unchanged";

/** Classification of a single task row present in the new snapshot. */
export interface SnapshotRowDiff {
  taskId: string;
  kind: SnapshotChangeKind;
}

/**
 * Full diff for one recent-task snapshot direction.
 *
 * rows          — one entry per task in the *new* snapshot, in order
 * rowChangeMap  — Map from task ID → SnapshotChangeKind for tasks whose kind
 *                 is NOT "unchanged"; excludes unchanged tasks (M60).
 *                 Enables O(1) kind lookup without scanning rows[].
 *                 Use rowChangeMap.has(id) to test "did this row change?"
 *                 Use rowChangeMap.get(id) to obtain the specific change kind.
 * removalCount  — number of tasks present in prevTasks that are absent from
 *                 nextTasks; i.e. tasks that left the bounded snapshot window
 *                 due to newer activity displacing them (M62).
 *                 These tasks are no longer rendered — removalCount > 0
 *                 enables a section-level cue without inventing phantom rows.
 * hasChanges    — true when any row changed OR removalCount > 0
 */
export interface SnapshotDiff {
  rows: SnapshotRowDiff[];
  rowChangeMap: Map<string, SnapshotChangeKind>;
  removalCount: number;
  hasChanges: boolean;
}

/** Combined diff across both health directions and both snapshots. */
export interface NodeActivityDiff {
  targetedHealth: HealthDirectionDiff;
  requestedHealth: HealthDirectionDiff;
  targetedSnapshot: SnapshotDiff;
  requestedSnapshot: SnapshotDiff;
  hasAnyChange: boolean;
}

/**
 * Coalesced refresh-diff outcome for one successful node activity poll (M65).
 *
 * Extends NodeActivityDiff with a prebuilt `snapshotAnnouncementText` field so
 * that all three consumer concerns — Queue Health chip rings/deltas, snapshot
 * row highlights/markers/cues, and M64 coordinated accessibility announcements —
 * are derived from a single diff object rather than from parallel ad-hoc passes.
 *
 * snapshotAnnouncementText  — combined accessible announcement string for both
 *   snapshot sections (targeted + requested), joined with ". " when both are
 *   non-empty.  Empty string when no snapshot-layer changes occurred.
 *   Suitable for passing directly to getCoordinatedAnnouncement() as the
 *   snapshotText argument.
 */
export interface NodeActivityRefreshDiff extends NodeActivityDiff {
  snapshotAnnouncementText: string;
}

/**
 * Minimal structural subset of Task required for snapshot diffing.
 *
 * Structurally compatible with Task from @agentlink/protocol.
 */
export interface DiffableTask {
  task_id: string;
  status: string;
}

/**
 * Minimal structural subset of NodeActivity required for top-level diffing.
 *
 * Structurally compatible with NodeActivity from @agentlink/protocol.
 */
export interface DiffableNodeActivity {
  health: {
    targeted: HealthBuckets;
    requested: HealthBuckets;
  };
  recent: {
    targeted: DiffableTask[];
    requested: DiffableTask[];
  };
}

// ── Equality guards (M67) ─────────────────────────────────────────────────────

/**
 * Return true when every bucket count in `a` is identical to the corresponding
 * count in `b`.
 *
 * Used as a pre-check inside diffNodeActivity to skip diffHealthDirection() for
 * a section when health is provably unchanged.  Guards on all six fields so that
 * any single-bucket mutation is correctly detected.
 */
export function areHealthBucketsEqual(a: HealthBuckets, b: HealthBuckets): boolean {
  return (
    a.total          === b.total          &&
    a.active         === b.active         &&
    a.awaiting_retry === b.awaiting_retry &&
    a.failed         === b.failed         &&
    a.completed      === b.completed      &&
    a.cancelled      === b.cancelled
  );
}

/**
 * Return true when `prev` and `next` represent the same bounded task snapshot:
 * same length, same task IDs, same statuses, in the same order.
 *
 * Used as a pre-check inside diffNodeActivity to skip diffSnapshot() for a
 * section when the snapshot is provably unchanged.  Equality is order-sensitive
 * because the bounded snapshot is newest-first and a change in relative order
 * indicates that at least one task entered or left the window.
 *
 * Compares only `task_id` and `status` — the two fields that drive all current
 * diff semantics (SnapshotChangeKind, rowChangeMap, removalCount).
 */
export function areSnapshotRowsEquivalent(
  prev: DiffableTask[],
  next: DiffableTask[],
): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (prev[i].task_id !== next[i].task_id || prev[i].status !== next[i].status) return false;
  }
  return true;
}

// ── Health diff ───────────────────────────────────────────────────────────────

/**
 * Compute signed per-bucket deltas between two consecutive HealthBuckets.
 *
 * Each field in the result is `next[field] - prev[field]`.  A result of
 * `{ active: 2, failed: -1, ... }` means two new active tasks and one fewer
 * failed task since the previous snapshot.
 *
 * @param prev  Health buckets from the previous activity fetch
 * @param next  Health buckets from the current activity fetch
 */
export function diffHealthDirection(
  prev: HealthBuckets,
  next: HealthBuckets,
): HealthDirectionDiff {
  return {
    total:          next.total          - prev.total,
    active:         next.active         - prev.active,
    awaiting_retry: next.awaiting_retry - prev.awaiting_retry,
    failed:         next.failed         - prev.failed,
    completed:      next.completed      - prev.completed,
    cancelled:      next.cancelled      - prev.cancelled,
  };
}

/**
 * Return true when at least one bucket delta is non-zero.
 *
 * Used by NodeActivityDiff to set the top-level `hasAnyChange` flag and
 * by NodeActivitySection to decide whether to trigger a highlight cycle.
 */
export function isHealthDirectionChanged(diff: HealthDirectionDiff): boolean {
  return (
    diff.total          !== 0 ||
    diff.active         !== 0 ||
    diff.awaiting_retry !== 0 ||
    diff.failed         !== 0 ||
    diff.completed      !== 0 ||
    diff.cancelled      !== 0
  );
}

// ── Snapshot diff ─────────────────────────────────────────────────────────────

/**
 * Classify each task in the new snapshot relative to the previous snapshot.
 *
 * Row classification rules:
 *  - task_id in next but not in prev → "added"
 *  - task_id in both, status differs → "status_changed"
 *  - task_id in both, status same    → "unchanged"
 *  - task_id in prev but not in next → not a row entry (task left the bounded
 *    window); contributes only to hasChanges
 *
 * rows.length === nextTasks.length (one entry per task in the current snapshot).
 *
 * @param prevTasks  Tasks from the previous activity fetch (ordered, bounded)
 * @param nextTasks  Tasks from the current activity fetch (ordered, bounded)
 */
export function diffSnapshot(
  prevTasks: DiffableTask[],
  nextTasks: DiffableTask[],
): SnapshotDiff {
  // Index previous tasks by id for O(1) lookup
  const prevStatusById = new Map<string, string>(
    prevTasks.map((t) => [t.task_id, t.status]),
  );

  const rows: SnapshotRowDiff[] = [];
  // rowChangeMap: only contains tasks whose kind !== "unchanged" (M60)
  const rowChangeMap = new Map<string, SnapshotChangeKind>();

  for (const task of nextTasks) {
    const prevStatus = prevStatusById.get(task.task_id);
    if (prevStatus === undefined) {
      rows.push({ taskId: task.task_id, kind: "added" });
      rowChangeMap.set(task.task_id, "added");
    } else if (prevStatus !== task.status) {
      rows.push({ taskId: task.task_id, kind: "status_changed" });
      rowChangeMap.set(task.task_id, "status_changed");
    } else {
      rows.push({ taskId: task.task_id, kind: "unchanged" });
    }
  }

  // Count tasks that left the bounded snapshot window (present in prev, absent in next).
  // They cannot be highlighted (no longer rendered) but their count drives a section-level
  // removal cue and marks the snapshot as changed (M62).
  const nextIds = new Set(nextTasks.map((t) => t.task_id));
  const removalCount = prevTasks.filter((t) => !nextIds.has(t.task_id)).length;

  const hasChanges = rowChangeMap.size > 0 || removalCount > 0;
  return { rows, rowChangeMap, removalCount, hasChanges };
}

// ── Internal no-change shapes ─────────────────────────────────────────────────
//
// These private helpers return the deterministically correct no-change result
// for a section without executing the deeper diff logic.  They are used by
// diffNodeActivity when an equality guard confirms a section is unchanged.

/** All-zero HealthDirectionDiff for a section confirmed unchanged by the guard. */
function zeroHealthDiff(): HealthDirectionDiff {
  return { total: 0, active: 0, awaiting_retry: 0, failed: 0, completed: 0, cancelled: 0 };
}

/**
 * No-change SnapshotDiff for a section confirmed equivalent by the guard.
 *
 * Produces the same structure diffSnapshot() would return for identical inputs:
 * one "unchanged" row per task, empty rowChangeMap, removalCount=0, hasChanges=false.
 * Building rows is O(n) but avoids the two additional Map constructions that
 * diffSnapshot() needs for prev-index lookup and change-map population.
 */
function noChangeSnapshotDiff(nextTasks: DiffableTask[]): SnapshotDiff {
  return {
    rows: nextTasks.map((t) => ({ taskId: t.task_id, kind: "unchanged" as const })),
    rowChangeMap: new Map(),
    removalCount: 0,
    hasChanges: false,
  };
}

// ── Top-level diff ────────────────────────────────────────────────────────────

/**
 * Compute a full diff between two consecutive NodeActivity snapshots (M67).
 *
 * Combines health direction diffs (targeted + requested) and snapshot diffs
 * (targeted + requested) into a single NodeActivityDiff.  hasAnyChange is
 * true when any sub-diff reports a change.
 *
 * M67 equality guards:
 *   Before the deeper per-bucket and per-row diff work, lightweight equality
 *   guards (areHealthBucketsEqual / areSnapshotRowsEquivalent) are run for
 *   each section.  When a section is provably unchanged the corresponding
 *   sub-diff is built from the cheap no-change shapes (zeroHealthDiff /
 *   noChangeSnapshotDiff) rather than from the full diff logic.
 *
 *   Guard semantics are exact: a guard returning true implies that the deeper
 *   logic would have produced the same no-change result.  The returned diff
 *   shape is identical to what would have been produced without guards.
 *
 * @param prev  NodeActivity from the previous successful fetch
 * @param next  NodeActivity from the current successful fetch
 */
export function diffNodeActivity(
  prev: DiffableNodeActivity,
  next: DiffableNodeActivity,
): NodeActivityDiff {
  // M67: run lightweight equality guards first.
  const tHealthEqual  = areHealthBucketsEqual(prev.health.targeted,  next.health.targeted);
  const rHealthEqual  = areHealthBucketsEqual(prev.health.requested, next.health.requested);
  const tSnapEqual    = areSnapshotRowsEquivalent(prev.recent.targeted,  next.recent.targeted);
  const rSnapEqual    = areSnapshotRowsEquivalent(prev.recent.requested, next.recent.requested);

  // Full early exit: nothing changed at all.
  if (tHealthEqual && rHealthEqual && tSnapEqual && rSnapEqual) {
    return {
      targetedHealth:   zeroHealthDiff(),
      requestedHealth:  zeroHealthDiff(),
      targetedSnapshot:  noChangeSnapshotDiff(next.recent.targeted),
      requestedSnapshot: noChangeSnapshotDiff(next.recent.requested),
      hasAnyChange: false,
    };
  }

  // Per-section: skip deeper work for sections the guard confirmed unchanged.
  const targetedHealth  = tHealthEqual ? zeroHealthDiff() : diffHealthDirection(prev.health.targeted,  next.health.targeted);
  const requestedHealth = rHealthEqual ? zeroHealthDiff() : diffHealthDirection(prev.health.requested, next.health.requested);
  const targetedSnapshot  = tSnapEqual ? noChangeSnapshotDiff(next.recent.targeted)  : diffSnapshot(prev.recent.targeted,  next.recent.targeted);
  const requestedSnapshot = rSnapEqual ? noChangeSnapshotDiff(next.recent.requested) : diffSnapshot(prev.recent.requested, next.recent.requested);

  const hasAnyChange =
    isHealthDirectionChanged(targetedHealth)  ||
    isHealthDirectionChanged(requestedHealth) ||
    targetedSnapshot.hasChanges              ||
    requestedSnapshot.hasChanges;

  return {
    targetedHealth,
    requestedHealth,
    targetedSnapshot,
    requestedSnapshot,
    hasAnyChange,
  };
}

/**
 * Coalesced refresh-diff entry point for one successful node activity poll (M65/M66).
 *
 * Computes the full NodeActivityDiff (health + snapshot) and appends a prebuilt
 * `snapshotAnnouncementText` so all three downstream consumer concerns —
 * Queue Health chip rings/deltas, snapshot row highlights/markers/cues, and
 * M64 coordinated accessibility announcements — are driven from one call.
 *
 * No-change fast path (M66):
 *   When `base.hasAnyChange` is false, snapshot announcement assembly is skipped
 *   entirely and `snapshotAnnouncementText` is returned as "" without calling
 *   getSnapshotAnnouncementText().  No-change refreshes remain silent and produce
 *   no highlight cycle, so the announcement text would always be "" anyway.
 *
 * Changed-refresh path:
 *   getSnapshotAnnouncementText() is called for each direction; non-empty results
 *   are joined with ". ".  When only health changed (no snapshot-layer change)
 *   the result is still "" because both section texts will be empty.
 *
 * Use this function instead of diffNodeActivity() when the caller will store
 * the result as the component's `activeDiff` and use it to drive both the
 * visual highlight cycle and the M64 announcement channel.
 *
 * @param prev  NodeActivity from the previous successful fetch
 * @param next  NodeActivity from the current successful fetch
 */
export function diffNodeActivityRefresh(
  prev: DiffableNodeActivity,
  next: DiffableNodeActivity,
): NodeActivityRefreshDiff {
  const base = diffNodeActivity(prev, next);

  // M66: fast path — skip announcement assembly entirely on no-change refreshes.
  if (!base.hasAnyChange) {
    return { ...base, snapshotAnnouncementText: "" };
  }

  const targetedText  = getSnapshotAnnouncementText("targeted tasks",  base.targetedSnapshot);
  const requestedText = getSnapshotAnnouncementText("requested tasks", base.requestedSnapshot);
  const snapshotAnnouncementText = [targetedText, requestedText].filter(Boolean).join(". ");

  return { ...base, snapshotAnnouncementText };
}

// ── Formatting ────────────────────────────────────────────────────────────────

/**
 * Format a signed integer delta as a compact human-readable string.
 *
 *   0  → ""      (no change — caller should omit the element entirely)
 *   3  → "+3"
 *  -2  → "-2"
 *
 * @param delta  Signed integer delta (result of next - prev)
 */
export function formatDelta(delta: number): string {
  if (delta === 0) return "";
  return delta > 0 ? `+${delta}` : `${delta}`;
}

/**
 * Return a compact non-color text marker for a snapshot row change kind (M61).
 *
 * Used alongside the M60 color tinting as an accessible secondary cue so that
 * operators can distinguish added vs status-changed rows without relying on
 * color alone.
 *
 *  undefined        → ""         (no active diff, or task absent from rowChangeMap)
 *  "unchanged"      → ""         (no visible change — marker should be omitted)
 *  "added"          → "new"      (task newly entered the bounded snapshot window)
 *  "status_changed" → "updated"  (task present in both snapshots; status differs)
 *
 * @param kind  SnapshotChangeKind from rowChangeMap.get(taskId), or undefined
 */
export function getRowChangeMarker(kind: SnapshotChangeKind | undefined): string {
  if (kind === "added") return "new";
  if (kind === "status_changed") return "updated";
  return "";
}

/**
 * Return a compact section-level cue string for bounded-window task removals (M62).
 *
 * Used in the Recent Tasks snapshot sections to briefly explain why the visible
 * snapshot changed when tasks have been displaced by newer activity — without
 * rendering phantom rows for the removed tasks.
 *
 *  0  → ""                                     (no removals — caller omits the cue)
 *  1  → "1 older task left the visible window"
 *  N  → "N older tasks left the visible window"
 *
 * The cue is temporary: it is only rendered while activeDiff is set, which is
 * automatically cleared after HIGHLIGHT_DURATION_MS by the highlight timer.
 *
 * @param count  Number of tasks that left the bounded snapshot window (removalCount)
 */
export function getRemovalCueText(count: number): string {
  if (count <= 0) return "";
  return count === 1
    ? "1 older task left the visible window"
    : `${count} older tasks left the visible window`;
}

/**
 * Generate a compact accessible announcement string for one snapshot section (M63).
 *
 * Intended for emission into a polite aria-live region after a successful
 * refresh that produced visible snapshot changes.  Returns an empty string
 * when there is nothing meaningful to announce (no-change refresh).
 *
 * Format: `"Recent {sectionLabel} updated: {part1}, {part2}, ..."`
 *
 * Change parts (only non-zero counts are included):
 *  addedCount        → "1 new task"  / "N new tasks"
 *  statusChangedCount → "1 task updated" / "N tasks updated"
 *  diff.removalCount  → uses getRemovalCueText() wording for consistency with M62 visual cue
 *
 * Examples:
 *  "Recent targeted tasks updated: 1 new task"
 *  "Recent requested tasks updated: 2 tasks updated"
 *  "Recent targeted tasks updated: 1 new task, 1 task updated, 2 older tasks left the visible window"
 *
 * @param sectionLabel  Human-readable section name, e.g. "targeted tasks" or "requested tasks"
 * @param diff          SnapshotDiff from diffSnapshot() for the corresponding direction
 */
export function getSnapshotAnnouncementText(
  sectionLabel: string,
  diff: SnapshotDiff,
): string {
  let addedCount = 0;
  let statusChangedCount = 0;
  for (const kind of diff.rowChangeMap.values()) {
    if (kind === "added") addedCount++;
    else if (kind === "status_changed") statusChangedCount++;
  }

  const parts: string[] = [];

  if (addedCount === 1) parts.push("1 new task");
  else if (addedCount > 1) parts.push(`${addedCount} new tasks`);

  if (statusChangedCount === 1) parts.push("1 task updated");
  else if (statusChangedCount > 1) parts.push(`${statusChangedCount} tasks updated`);

  const removalText = getRemovalCueText(diff.removalCount);
  if (removalText) parts.push(removalText);

  if (parts.length === 0) return "";
  return `Recent ${sectionLabel} updated: ${parts.join(", ")}`;
}
