"use client";

/**
 * AgentLink Dashboard — isolated node activity section (M52/M53/M54/M55/M56/M57/M58/M59/M60/M61/M62/M63/M64/M65)
 *
 * Renders Queue Health and Recent Task snapshots for a single node and
 * independently polls for fresh activity data on a configurable interval.
 * The rest of the node detail page (node info, capabilities, agents) is a
 * server component that renders once and is never touched by the polling
 * cycle.
 *
 * Polling (M52):
 *  - Fetches /api/nodes/{id}/activity via the Next.js proxy route
 *    instead of calling router.refresh() on the whole page
 *  - Gated by shouldAutoRefreshNodeActivity (M51): settled nodes skip polls
 *
 * Staleness and failure signaling (M53/M54):
 *  - Tracks lastPollErrorKind to distinguish transient failure from 404/removed (M54)
 *  - Escalates to "Activity stale" when an active node's data is older than
 *    STALE_THRESHOLD_MS (30 s = 3 missed polls)
 *  - Keeps last-known-good activity data visible in all error states
 *  - Display states: refreshing | live | settled | failed | stale | removed
 *
 * Change visibility (M59/M60/M61):
 *  - After each successful refresh, diffNodeActivity() compares the previous
 *    and new NodeActivity snapshots
 *  - Changed Queue Health bucket counts receive a brief outline ring and an
 *    inline delta label (+N / -N); total delta is shown next to the total count
 *  - Changed Recent Task rows are differentiated by kind (M60):
 *      added         → green background (rgba(34,197,94,0.09))
 *      status_changed → indigo background (rgba(99,102,241,0.09))
 *  - Non-color text markers appear inline in the Status cell (M61):
 *      added         → "new"     badge (green text on green tint)
 *      status_changed → "updated" badge (indigo text on indigo tint)
 *  - A compact inline legend (■ new  ■ updated) appears next to the
 *    "Task Activity" heading while the highlight cycle is active (M60/M61)
 *  - Bounded-window removals (tasks displaced by newer activity) get a compact
 *    section-level cue in the snapshot footer (M62):
 *      1 task  → "1 older task left the visible window"
 *      N tasks → "N older tasks left the visible window"
 *  - Removal cue is temporary and scoped per direction (targeted/requested);
 *    disappears when the highlight timer clears activeDiff (M62)
 *  - No phantom rows are rendered for removed tasks
 *  - All highlights clear automatically after HIGHLIGHT_DURATION_MS (3 s)
 *  - Highlight timer is cancelled on unmount and replaced on each new refresh
 *
 * Accessibility and concurrency (M56/M57/M58/M63):
 *  - Refresh button has aria-label scoped to "node activity" (getRefreshButtonAriaLabel)
 *  - Activity-state live region announces only meaningful state transitions (M57):
 *    settled→refreshing→settled and live→refreshing→live are suppressed
 *  - Live region text is cleared after LIVE_ANNOUNCEMENT_CLEAR_MS to prevent
 *    stale text from being re-read on subsequent focus (M58)
 *  - prevStableStateRef is null-initialised for hydration safety: first render
 *    always suppresses announcements, baseline is set on first client effect (M58)
 *  - Snapshot-change announcements are coordinated with activity-state announcements
 *    via a single live region using an explicit priority model (M63/M64):
 *      HIGH priority (failed/stale/removed): activity-state text always wins
 *      Snapshot beats routine low-priority transitions (live/settled)
 *      Activity-state text used as fallback when no snapshot text
 *      Both empty → silence
 *    Snapshot text is computed synchronously in performRefreshRef and stored in
 *    pendingSnapshotTextRef; the useEffect([refreshState]) reads and clears it,
 *    applies getCoordinatedAnnouncement, and emits the single result.
 *  - isFetchingRef provides a synchronous in-flight guard so interval ticks and
 *    manual button presses cannot issue overlapping requests even programmatically
 *
 * Props:
 *  nodeId          — node identifier, used to build the activity URL
 *  snapshotLimit   — rows per direction (default SNAPSHOT_LIMIT = 5)
 *  initialActivity — pre-fetched activity from the RSC pass; used as the
 *                    initial state to avoid a loading flash on first render
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { NodeActivity, NodeActivityRecentTask } from "@agentlink/protocol";
import {
  SNAPSHOT_LIMIT,
  buildSnapshotRows,
  type SnapshotRow,
} from "../../../lib/nodeTaskSnapshot";
import {
  type QueueHealthBucket,
  HEALTH_BUCKETS,
  BUCKET_LABEL,
  BUCKET_COLOR,
  buildHealthChipUrl,
} from "../../../lib/nodeQueueHealth";
import {
  REFRESH_INTERVAL_MS,
  LIVE_ANNOUNCEMENT_CLEAR_MS,
  formatRefreshedAge,
  shouldAutoRefreshNodeActivity,
  getActivityRefreshState,
  formatActivityStatusLabel,
  getActivityRefreshDotColor,
  getRefreshButtonLabel,
  getRefreshButtonAriaLabel,
  getTransitionAnnouncementText,
  getCoordinatedAnnouncement,
  type ActivityRefreshState,
} from "../../../lib/nodeActivityFreshness";
import { fetchNodeActivityClient, ActivityFetchError } from "../../../lib/nodeActivityClient";
import {
  HIGHLIGHT_DURATION_MS,
  diffNodeActivityRefresh,
  formatDelta,
  getRowChangeMarker,
  getRemovalCueText,
  type NodeActivityRefreshDiff,
  type HealthDirectionDiff,
  type SnapshotChangeKind,
} from "../../../lib/nodeActivityDiff";

// ── QueueHealthRow ────────────────────────────────────────────────────────────

/**
 * A single row in the Queue Health section.
 *
 * Shows per-bucket chips (active / awaiting_retry / failed / completed /
 * cancelled) for one node relationship direction.  Non-zero chips link to the
 * filtered /tasks view; zero chips are muted and unlinked.
 */
function QueueHealthRow({
  title,
  counts,
  total,
  nodeParam,
  countDiff,
}: {
  title: string;
  counts: Record<QueueHealthBucket, number>;
  total: number;
  nodeParam: { targetNodeId?: string; requesterNodeId?: string };
  /** Optional per-bucket signed deltas; present during a highlight cycle (M59). */
  countDiff?: HealthDirectionDiff;
}) {
  const totalDelta = countDiff ? countDiff.total : 0;
  const totalDeltaText = formatDelta(totalDelta);

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.75rem",
        flexWrap: "wrap",
        padding: "0.625rem 0",
        borderBottom: "1px solid var(--border)",
        fontSize: "0.8125rem",
      }}
    >
      <span
        style={{
          minWidth: "130px",
          fontWeight: 600,
          color: "var(--foreground)",
          flexShrink: 0,
        }}
      >
        {title}
      </span>

      <span style={{ color: "var(--muted)", fontSize: "0.75rem", marginRight: "0.25rem" }}>
        {total} total
        {totalDeltaText && (
          <span
            style={{
              marginLeft: "0.25rem",
              fontSize: "0.6875rem",
              color: totalDelta > 0 ? "#f59e0b" : "#6b7280",
              fontStyle: "italic",
            }}
          >
            {totalDeltaText}
          </span>
        )}
      </span>

      {HEALTH_BUCKETS.map((bucket) => {
        const count = counts[bucket];
        const color = BUCKET_COLOR[bucket];
        const hasCount = count > 0;
        // M59: per-bucket delta from the most recent refresh diff
        const delta = countDiff ? countDiff[bucket as keyof HealthDirectionDiff] : 0;
        const deltaText = formatDelta(delta);

        const chipStyle: React.CSSProperties = {
          display: "inline-flex",
          alignItems: "center",
          gap: "0.3rem",
          fontSize: "0.75rem",
          padding: "0.2rem 0.55rem",
          borderRadius: "999px",
          border: `1px solid ${hasCount ? color : "var(--border)"}`,
          color: hasCount ? color : "var(--muted)",
          background: hasCount ? `${color}18` : "transparent",
          textDecoration: "none",
          whiteSpace: "nowrap",
          // Subtle outline ring when this bucket's count changed in the last refresh
          outline: delta !== 0 ? `2px solid ${color}55` : undefined,
          outlineOffset: delta !== 0 ? "1px" : undefined,
        };

        const deltaSpan = deltaText ? (
          <span
            style={{
              fontSize: "0.65rem",
              opacity: 0.75,
              marginLeft: "0.1rem",
              fontStyle: "italic",
            }}
          >
            {deltaText}
          </span>
        ) : null;

        if (hasCount) {
          return (
            <Link key={bucket} href={buildHealthChipUrl(bucket, nodeParam)} style={chipStyle}>
              <span style={{ fontWeight: 700 }}>{count}</span>
              {BUCKET_LABEL[bucket]}
              {deltaSpan}
            </Link>
          );
        }
        return (
          <span key={bucket} style={chipStyle}>
            <span>0</span>
            {BUCKET_LABEL[bucket]}
            {deltaSpan}
          </span>
        );
      })}
    </div>
  );
}

// ── TaskSnapshotSection ───────────────────────────────────────────────────────

/**
 * Compact bounded list of recent tasks for one node relationship direction.
 *
 * contextColumn controls the third column:
 *  - "requester" → shows requester_user_id (used on the "targeting" section)
 *  - "target"    → shows target_node_id    (used on the "requested by" section)
 */
function TaskSnapshotSection({
  title,
  rows,
  total,
  viewAllHref,
  viewAllLabel,
  contextColumn,
  emptyText,
  rowChangeMap,
  removalCount = 0,
}: {
  title: string;
  rows: SnapshotRow[];
  total: number;
  viewAllHref: string;
  viewAllLabel: string;
  contextColumn: "requester" | "target";
  emptyText: string;
  /**
   * Map from task ID → SnapshotChangeKind for tasks that changed in the most
   * recent refresh.  Only contains "added" and "status_changed" entries —
   * unchanged tasks are absent.  Drives differentiated row highlights (M60).
   */
  rowChangeMap?: Map<string, SnapshotChangeKind>;
  /**
   * Number of tasks that left the bounded snapshot window during the most
   * recent refresh — i.e. tasks displaced by newer activity (M62).
   * When > 0, a compact temporary cue is shown in the section footer.
   * Only present and non-zero during an active highlight cycle.
   */
  removalCount?: number;
}) {
  const colHeader = contextColumn === "requester" ? "Requester" : "Target Node";

  function contextValue(row: SnapshotRow): string {
    if (contextColumn === "requester") {
      const id = row.requesterUserId;
      return id.length > 14 ? `${id.slice(0, 14)}…` : id;
    }
    const id = row.targetNodeId;
    if (!id) return "—";
    return `${id.slice(0, 8)}…`;
  }

  const thStyle: React.CSSProperties = { padding: "0.5rem 0.875rem", textAlign: "left", fontWeight: 600 };
  const tdStyle: React.CSSProperties = { padding: "0.5rem 0.875rem", fontSize: "0.8125rem" };

  return (
    <div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "0.75rem",
        }}
      >
        <h3
          style={{
            fontSize: "0.9375rem",
            fontWeight: 600,
            margin: 0,
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
          }}
        >
          {title}
          {total > 0 && (
            <span
              style={{
                fontSize: "0.75rem",
                padding: "0.1rem 0.5rem",
                background: "var(--border)",
                borderRadius: "999px",
                color: "var(--muted)",
              }}
            >
              {total}
            </span>
          )}
        </h3>
        <Link href={viewAllHref} style={{ fontSize: "0.8125rem", color: "#3b82f6", textDecoration: "none" }}>
          {viewAllLabel} →
        </Link>
      </div>

      {rows.length === 0 ? (
        <>
          <div
            style={{
              padding: "1.25rem",
              textAlign: "center",
              border: "1px dashed var(--border)",
              borderRadius: "8px",
              color: "var(--muted)",
              fontSize: "0.8125rem",
            }}
          >
            {emptyText}
          </div>
          {/* M62: removal cue visible even when snapshot is now empty */}
          {removalCount > 0 && (
            <div
              style={{
                marginTop: "0.4rem",
                fontSize: "0.75rem",
                color: "var(--muted)",
                display: "flex",
                alignItems: "center",
                gap: "0.35rem",
                opacity: 0.75,
              }}
            >
              <span
                style={{
                  display: "inline-block",
                  width: "5px",
                  height: "5px",
                  borderRadius: "50%",
                  background: "var(--muted)",
                  opacity: 0.5,
                  flexShrink: 0,
                }}
              />
              {getRemovalCueText(removalCount)}
            </div>
          )}
        </>
      ) : (
        <div style={{ border: "1px solid var(--border)", borderRadius: "8px", overflow: "hidden" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr
                style={{
                  background: "var(--table-header-bg, #f9fafb)",
                  fontSize: "0.6875rem",
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                  color: "var(--muted)",
                }}
              >
                <th style={thStyle}>Task</th>
                <th style={thStyle}>Status</th>
                <th style={thStyle}>{colHeader}</th>
                <th style={thStyle}>Created</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                // M60: differentiated row highlight — added (green) vs status-changed (indigo)
                <tr
                  key={row.taskId}
                  style={{
                    borderTop: "1px solid var(--border)",
                    fontSize: "0.875rem",
                    background:
                      rowChangeMap?.get(row.taskId) === "added"
                        ? "rgba(34, 197, 94, 0.09)"     // green — new task entered snapshot
                        : rowChangeMap?.get(row.taskId) === "status_changed"
                        ? "rgba(99, 102, 241, 0.09)"    // indigo — task status transitioned
                        : undefined,
                  }}
                >
                  <td style={tdStyle}>
                    <Link href={`/tasks/${row.taskId}`} style={{ fontWeight: 600, color: "var(--foreground)", textDecoration: "none" }}>
                      {row.taskType}
                    </Link>
                    <div style={{ fontSize: "0.6875rem", color: "var(--muted)", fontFamily: "monospace", marginTop: "0.1rem" }}>
                      {row.taskId.slice(0, 8)}…
                    </div>
                  </td>
                  <td style={tdStyle}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem", color: row.statusColor, fontSize: "0.8125rem" }}>
                      <span style={{ display: "inline-block", width: "6px", height: "6px", borderRadius: "50%", backgroundColor: row.statusColor, flexShrink: 0 }} />
                      {row.statusLabel}
                    </span>
                    {/* M61: non-color text marker — "new" or "updated" — secondary accessible cue */}
                    {(() => {
                      const marker = getRowChangeMarker(rowChangeMap?.get(row.taskId));
                      if (!marker) return null;
                      return (
                        <span
                          style={{
                            display: "inline-block",
                            marginLeft: "0.35rem",
                            fontSize: "0.6rem",
                            fontWeight: 700,
                            letterSpacing: "0.04em",
                            textTransform: "uppercase",
                            padding: "0.1rem 0.35rem",
                            borderRadius: "3px",
                            background:
                              marker === "new"
                                ? "rgba(34, 197, 94, 0.18)"
                                : "rgba(99, 102, 241, 0.18)",
                            color:
                              marker === "new" ? "#16a34a" : "#4f46e5",
                            lineHeight: 1.4,
                          }}
                        >
                          {marker}
                        </span>
                      );
                    })()}
                  </td>
                  <td style={{ ...tdStyle, color: "var(--muted)", fontFamily: "monospace" }}>
                    {contextValue(row)}
                  </td>
                  <td style={{ ...tdStyle, color: "var(--muted)" }}>{row.timeAgo}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {total > rows.length && (
            <div
              style={{
                padding: "0.5rem 0.875rem",
                borderTop: "1px solid var(--border)",
                fontSize: "0.75rem",
                color: "var(--muted)",
                background: "var(--table-header-bg, #f9fafb)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <span>Showing {rows.length} of {total} total</span>
              <Link href={viewAllHref} style={{ color: "#3b82f6", textDecoration: "none" }}>
                {viewAllLabel} →
              </Link>
            </div>
          )}
          {/* M62: bounded-window removal cue — temporary, only present during active diff cycle */}
          {removalCount > 0 && (
            <div
              style={{
                padding: "0.4rem 0.875rem",
                borderTop: "1px solid var(--border)",
                fontSize: "0.75rem",
                color: "var(--muted)",
                background: "var(--table-header-bg, #f9fafb)",
                display: "flex",
                alignItems: "center",
                gap: "0.35rem",
              }}
            >
              <span
                style={{
                  display: "inline-block",
                  width: "5px",
                  height: "5px",
                  borderRadius: "50%",
                  background: "var(--muted)",
                  opacity: 0.5,
                  flexShrink: 0,
                }}
              />
              <span style={{ opacity: 0.75 }}>
                {getRemovalCueText(removalCount)}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── NodeActivitySection ───────────────────────────────────────────────────────

const ZERO_COUNTS: Record<QueueHealthBucket, number> = {
  active: 0, awaiting_retry: 0, failed: 0, completed: 0, cancelled: 0,
};

interface NodeActivitySectionProps {
  nodeId: string;
  snapshotLimit?: number;
  initialActivity: NodeActivity | null;
}

export default function NodeActivitySection({
  nodeId,
  snapshotLimit = SNAPSHOT_LIMIT,
  initialActivity,
}: NodeActivitySectionProps) {
  const [activity, setActivity] = useState<NodeActivity | null>(initialActivity);
  const [isFetching, setIsFetching] = useState(false);
  const [lastPollErrorKind, setLastPollErrorKind] = useState<"not_found" | "error" | null>(null);
  const [lastRefreshed, setLastRefreshed] = useState<number>(() => Date.now());
  const [age, setAge] = useState<string>("just now");
  // M59/M65: coalesced refresh-diff outcome; null when no recent refresh has
  // occurred or after the highlight timeout clears.  All visual cues (chip
  // rings, row highlights, markers, removal cues) and the M64 announcement
  // channel derive from this single object per highlight cycle.
  const [activeDiff, setActiveDiff] = useState<NodeActivityRefreshDiff | null>(null);

  // Stable ref so the interval callback always reads the latest activity
  // without needing to re-register on every state update.
  const activityRef = useRef(activity);
  useEffect(() => { activityRef.current = activity; }, [activity]);

  // ── Shared fetch core (M55/M56) ─────────────────────────────────────────────
  //
  // Assigned on every render so the closure always captures the latest nodeId
  // and snapshotLimit without requiring the interval to re-register.  Both the
  // auto-poll interval and the manual refresh button call this ref.
  //
  // isFetchingRef provides a *synchronous* in-flight guard (M56).  React state
  // updates are batched/deferred, so isFetching (state) cannot reliably prevent
  // a second call from entering before the first render completes.  The ref
  // update is immediate, ensuring at most one request is in flight at any time —
  // whether triggered by the interval, the button, or a programmatic caller.
  const isFetchingRef = useRef(false);
  const performRefreshRef = useRef<() => Promise<void>>(async () => {});
  performRefreshRef.current = async () => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    setIsFetching(true);
    try {
      const fresh = await fetchNodeActivityClient(nodeId, snapshotLimit);
      // Capture the prev activity before state updates so diffNodeActivity
      // compares what was displayed against what was just fetched.
      const prevActivity = activityRef.current;
      setActivity(fresh);
      setLastRefreshed(Date.now());
      setLastPollErrorKind(null);
      // M59/M65: compute a coalesced refresh-diff and drive all downstream
      // concerns from one object.  Only triggers when a prior successful
      // snapshot exists (first-fetch has no baseline to diff).
      if (prevActivity !== null) {
        const diff = diffNodeActivityRefresh(prevActivity, fresh);
        if (diff.hasAnyChange) {
          if (highlightTimerRef.current !== null) {
            clearTimeout(highlightTimerRef.current);
          }
          setActiveDiff(diff);
          highlightTimerRef.current = setTimeout(() => {
            setActiveDiff(null);
            highlightTimerRef.current = null;
          }, HIGHLIGHT_DURATION_MS);
        }
        // M64/M65: snapshot announcement text is prebuilt in the diff object;
        // store it for consumption by useEffect([refreshState]) which will
        // coordinate with the activity-state text via getCoordinatedAnnouncement.
        pendingSnapshotTextRef.current = diff.snapshotAnnouncementText;
      }
    } catch (err) {
      // Keep showing the last-known-good snapshot; surface the failure via
      // lastPollErrorKind so the freshness indicator can signal the issue.
      setLastPollErrorKind(err instanceof ActivityFetchError ? err.kind : "error");
    } finally {
      isFetchingRef.current = false;
      setIsFetching(false);
    }
  };

  // ── Polling interval ────────────────────────────────────────────────────────

  useEffect(() => {
    const id = setInterval(async () => {
      const current = activityRef.current;
      // Gate: skip fetch when health is known and the node is settled.
      if (current !== null && !shouldAutoRefreshNodeActivity(current.health)) {
        return;
      }
      await performRefreshRef.current();
    }, REFRESH_INTERVAL_MS);

    return () => clearInterval(id);
  }, [nodeId, snapshotLimit]);

  // ── Age display tick ────────────────────────────────────────────────────────

  useEffect(() => {
    const id = setInterval(() => {
      setAge(formatRefreshedAge(lastRefreshed));
    }, 1_000);
    return () => clearInterval(id);
  }, [lastRefreshed]);

  // ── Derive display state (M53) ──────────────────────────────────────────────

  // isActive: true when health is unknown (null) OR node has live/retrying work.
  // Re-evaluated every render; the 1 s age tick keeps re-renders coming.
  const isActive = activity === null || shouldAutoRefreshNodeActivity(activity.health);

  const refreshState = getActivityRefreshState({
    isFetching,
    isActive,
    lastSuccessAt: lastRefreshed,
    lastPollErrorKind,
    // `now` defaults to Date.now() — re-evaluated on every render so the stale
    // threshold is detected within ~1 s of being crossed (driven by the age tick).
  });
  const dotColor = getActivityRefreshDotColor(refreshState);
  const label    = formatActivityStatusLabel(refreshState, age, activity !== null);

  // ── Announcement debounce + live-region reset (M57/M58) ─────────────────────
  //
  // prevStableStateRef tracks the last non-"refreshing" stable state.  By
  // skipping updates during in-flight renders, we prevent settled→refreshing→
  // settled and live→refreshing→live from appearing as genuine state changes.
  //
  // Null initialisation (M58): using null instead of seeding with `refreshState`
  // avoids capturing an SSR-derived value as the stable baseline.  On the first
  // client-side effect run, prevStableStateRef is null, so we pass refreshState
  // as both prev and next — shouldAnnounceActivityTransition(X, X) returns false
  // and no announcement fires on mount.
  //
  // announcementTimerRef holds the pending clear-timer ID.  When a new
  // announcement fires we cancel the previous timer before scheduling a fresh
  // one, ensuring only the latest announcement drives the clear delay.  The
  // unmount effect below cancels any pending timer on component teardown.
  //
  // liveAnnouncement is a separate string state (not directly derived from
  // refreshState) so the live region only changes on meaningful transitions —
  // not on every 1-second age tick.
  const prevStableStateRef = useRef<ActivityRefreshState | null>(null);
  const announcementTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // M59: timer that clears the active diff after HIGHLIGHT_DURATION_MS
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // M63/M64: snapshot announcement text is stored synchronously by performRefreshRef
  // and consumed by useEffect([refreshState]) for coordinated single-channel emission.
  const pendingSnapshotTextRef = useRef<string>("");
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  useEffect(() => {
    // Skip while in-flight: "refreshing" must never become the stable prev,
    // and we must not cancel the pending clear-timer for the prior announcement.
    if (refreshState === "refreshing") return;
    const activityText = getTransitionAnnouncementText(
      prevStableStateRef.current ?? refreshState,
      refreshState,
    );
    prevStableStateRef.current = refreshState;

    // M64: read and clear the pending snapshot text, then coordinate with the
    // activity-state text via the priority model before emitting to the single
    // shared live region.  pendingSnapshotTextRef is written synchronously by
    // performRefreshRef.current before the React state updates that trigger this
    // effect, so by the time this effect runs the value is stable.
    const snapshotText = pendingSnapshotTextRef.current;
    pendingSnapshotTextRef.current = "";
    const coordinated = getCoordinatedAnnouncement(activityText, snapshotText, refreshState);
    if (!coordinated) return;

    // Cancel the existing clear-timer before posting the new announcement so
    // the old timer cannot blank out the new text shortly after it appears.
    if (announcementTimerRef.current !== null) {
      clearTimeout(announcementTimerRef.current);
    }
    setLiveAnnouncement(coordinated);
    announcementTimerRef.current = setTimeout(() => {
      setLiveAnnouncement("");
      announcementTimerRef.current = null;
    }, LIVE_ANNOUNCEMENT_CLEAR_MS);
  }, [refreshState]);

  // Cancel any pending timers when the component unmounts.
  useEffect(() => {
    return () => {
      if (announcementTimerRef.current !== null) {
        clearTimeout(announcementTimerRef.current);
      }
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  // ── Derive counts and task arrays ───────────────────────────────────────────

  let targetedHealth: Record<QueueHealthBucket, number> = { ...ZERO_COUNTS };
  let requestedHealth: Record<QueueHealthBucket, number> = { ...ZERO_COUNTS };
  let targetedTasks: NodeActivityRecentTask[] = [];
  let requestedTasks: NodeActivityRecentTask[] = [];

  if (activity) {
    const { targeted, requested } = activity.health;
    targetedHealth  = { active: targeted.active,  awaiting_retry: targeted.awaiting_retry,  failed: targeted.failed,  completed: targeted.completed,  cancelled: targeted.cancelled  };
    requestedHealth = { active: requested.active, awaiting_retry: requested.awaiting_retry, failed: requested.failed, completed: requested.completed, cancelled: requested.cancelled };
    targetedTasks  = activity.recent.targeted;
    requestedTasks = activity.recent.requested;
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  // ── Removed + no cached data: compact unavailable message (M54/M55) ─────────
  //
  // Uses lastPollErrorKind directly (not refreshState) so this view persists
  // while a manual re-check is in flight — isFetching would otherwise flip
  // refreshState to "refreshing" and skip this early return.
  if (lastPollErrorKind === "not_found" && activity === null) {
    return (
      <div
        style={{
          padding: "1.5rem",
          border: "1px dashed var(--border)",
          borderRadius: "8px",
          fontSize: "0.875rem",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "0.5rem" }}>
          <span
            style={{
              display: "inline-block",
              width: "8px",
              height: "8px",
              borderRadius: "50%",
              backgroundColor: "#ef4444",
              flexShrink: 0,
            }}
          />
          <span style={{ color: "#ef4444" }}>Node unavailable</span>
          <button
            onClick={() => { void performRefreshRef.current(); }}
            disabled={isFetching}
            aria-label="Retry node activity refresh"
            style={{
              background: "none",
              border: "none",
              padding: "0",
              cursor: isFetching ? "default" : "pointer",
              fontSize: "0.75rem",
              color: isFetching ? "var(--muted)" : "#3b82f6",
              opacity: isFetching ? 0.5 : 1,
              textDecoration: "underline",
              userSelect: "none",
            }}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Queue Health (M46/M48/M49) */}
      <div style={{ marginBottom: "2rem" }}>
        {/* Freshness indicator + manual refresh button (M50/M51/M52/M53/M54/M55) */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.35rem",
            fontSize: "0.75rem",
            color: (refreshState === "stale" || refreshState === "removed") ? "#ef4444" : "var(--muted)",
            marginBottom: "0.75rem",
            userSelect: "none",
          }}
        >
          <span
            style={{
              display: "inline-block",
              width: "6px",
              height: "6px",
              borderRadius: "50%",
              backgroundColor: dotColor,
              flexShrink: 0,
            }}
          />
          <span style={{ flex: 1 }}>{label}</span>
          {/* Polite live region (M56/M57/M64): single coordinated channel —
               activity-state transitions and snapshot-change announcements are
               priority-merged by getCoordinatedAnnouncement before emission */}
          <span
            role="status"
            aria-live="polite"
            style={{
              position: "absolute",
              width: "1px",
              height: "1px",
              padding: 0,
              margin: "-1px",
              overflow: "hidden",
              clip: "rect(0,0,0,0)",
              whiteSpace: "nowrap",
              border: 0,
            }}
          >
            {liveAnnouncement}
          </span>
          <button
            onClick={() => { void performRefreshRef.current(); }}
            disabled={isFetching}
            aria-label={getRefreshButtonAriaLabel(refreshState)}
            style={{
              background: "none",
              border: "none",
              padding: "0",
              cursor: isFetching ? "default" : "pointer",
              fontSize: "0.75rem",
              color: isFetching ? "var(--muted)" : "#3b82f6",
              opacity: isFetching ? 0.5 : 1,
              textDecoration: "underline",
              userSelect: "none",
              flexShrink: 0,
            }}
          >
            {getRefreshButtonLabel(refreshState)}
          </button>
        </div>

        <h2
          style={{
            fontSize: "1rem",
            fontWeight: 600,
            marginBottom: "0.75rem",
          }}
        >
          Queue Health
        </h2>
        <div style={{ border: "1px solid var(--border)", borderRadius: "8px", padding: "0 1rem" }}>
          <QueueHealthRow
            title="Targeted Work"
            counts={targetedHealth}
            total={activity?.health.targeted.total ?? 0}
            nodeParam={{ targetNodeId: nodeId }}
            countDiff={activeDiff?.targetedHealth}
          />
          <QueueHealthRow
            title="Requested Work"
            counts={requestedHealth}
            total={activity?.health.requested.total ?? 0}
            nodeParam={{ requesterNodeId: nodeId }}
            countDiff={activeDiff?.requestedHealth}
          />
        </div>
      </div>

      {/* Task Activity (M45/M49) */}
      <div style={{ marginBottom: "2rem" }}>
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            gap: "1rem",
            marginBottom: "0.75rem",
            flexWrap: "wrap",
          }}
        >
          <h2 style={{ fontSize: "1rem", fontWeight: 600, margin: 0 }}>
            Task Activity
          </h2>
          {/* M60/M61: minimal change-type legend — only visible during an active highlight cycle */}
          {(activeDiff?.targetedSnapshot.hasChanges || activeDiff?.requestedSnapshot.hasChanges) && (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.625rem",
                fontSize: "0.6875rem",
                color: "var(--muted)",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
                <span
                  style={{
                    display: "inline-block",
                    width: "8px",
                    height: "8px",
                    borderRadius: "2px",
                    background: "rgba(34, 197, 94, 0.7)",
                    flexShrink: 0,
                  }}
                />
                new
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
                <span
                  style={{
                    display: "inline-block",
                    width: "8px",
                    height: "8px",
                    borderRadius: "2px",
                    background: "rgba(99, 102, 241, 0.7)",
                    flexShrink: 0,
                  }}
                />
                updated
              </span>
            </span>
          )}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
          <TaskSnapshotSection
            title="Recent Targeted Tasks"
            rows={buildSnapshotRows(targetedTasks)}
            total={activity?.health.targeted.total ?? 0}
            viewAllHref={`/tasks?target_node_id=${nodeId}`}
            viewAllLabel="View all tasks targeting this node"
            contextColumn="requester"
            emptyText="No recent tasks targeted to this node."
            rowChangeMap={activeDiff?.targetedSnapshot.rowChangeMap}
            removalCount={activeDiff?.targetedSnapshot.removalCount}
          />
          <TaskSnapshotSection
            title="Recent Requested Tasks"
            rows={buildSnapshotRows(requestedTasks)}
            total={activity?.health.requested.total ?? 0}
            viewAllHref={`/tasks?requester_node_id=${nodeId}`}
            viewAllLabel="View all tasks requested by this node"
            contextColumn="target"
            emptyText="No recent tasks requested by this node."
            rowChangeMap={activeDiff?.requestedSnapshot.rowChangeMap}
            removalCount={activeDiff?.requestedSnapshot.removalCount}
          />
        </div>
      </div>
    </>
  );
}
