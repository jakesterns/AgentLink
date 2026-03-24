"use client";

/**
 * AgentLink Dashboard — /audit (M16/M79/M80/M81)
 *
 * Displays the durable audit event log from the control plane.
 * All filtering and pagination is server-side (GET /audit/events).
 *
 * Filters (M16):
 *  - Action (grouped dropdown)
 *  - Actor type (node / operator / user / system)
 *  - Resource type (task / node / agent)
 *  - Date range (from / to, ISO 8601 date inputs)
 *
 * Pagination (M79 — cursor/keyset mode, M78 backend):
 *  - PAGE_SIZE events per page (default 50)
 *  - Previous / Next controls using cursor history stack
 *  - Resets to first page (cursor cleared) on any filter change
 *  - No misleading "Page X of Y" display; shows count + more-available cue
 *
 * URL state persistence (M80/M81):
 *  - Filter state (action, actor_type, resource_type, from_dt, to_dt) is
 *    encoded in the URL query string on every operator-initiated change via
 *    pushState, creating a browser history entry so Back/Forward works.
 *  - Filters are restored from the URL on mount (refresh / shared link) and
 *    on popstate (browser Back/Forward).
 *  - Cursor position intentionally resets to page 1 on every restore:
 *    operators always see the latest events matching their filters on load.
 *    Persisting cursor tokens would produce stale / confusing deep links.
 *  - URL writes are deduplicated: pushState is skipped when the serialised
 *    URL matches the current window.location to avoid duplicate history entries.
 *  - isRestoringFromHistoryRef guards the URL sync effect: when filters are
 *    set from URL (mount or popstate), the URL is already correct so
 *    pushState must be suppressed.
 *
 * Freshness signaling (M80/M81):
 *  - After each first-page load, the most recent event_id is stored as an
 *    anchor.  A background poll (FRESHNESS_POLL_INTERVAL_MS) fetches
 *    limit=1 with the same filters; if the returned event_id differs from
 *    the anchor, a "New events available" banner is shown.
 *  - Clicking "Refresh to latest" resets cursor to page 1 and clears the
 *    banner.  The banner also clears automatically on any first-page reload.
 *  - The poll checks whether freshnessStale would actually change before
 *    calling setFreshnessStale, suppressing redundant React renders.
 *  - Poll errors are silently swallowed (freshness is best-effort).
 *  - The poll interval is torn down and restarted whenever anchorEventId or
 *    filters change, so it always uses the current filter context.
 *
 * Client component — requires operator session JWT (M7).
 */

import { useState, useEffect, useCallback, useRef } from "react";
import type { AuditEvent, AuditEventPage } from "@agentlink/protocol";
import { fetchAuditEvents } from "../../lib/api";
import { useOperatorSession } from "../../hooks/useOperatorSession";
import {
  type AuditPaginationState,
  initialAuditPaginationState,
  auditPaginationNext,
  auditPaginationPrev,
  auditPaginationReset,
  canGoPrev,
  canGoNext,
  auditPageSummaryText,
} from "../../lib/auditPagination";
import {
  type AuditFilters,
  EMPTY_AUDIT_FILTERS,
  hasActiveFilters,
  serializeAuditFilters,
  deserializeAuditFilters,
} from "../../lib/auditUrlState";
import {
  FRESHNESS_POLL_INTERVAL_MS,
  isFreshnessStale,
} from "../../lib/auditFreshness";

const PAGE_SIZE = 50;

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

const ACTION_COLORS: Record<string, string> = {
  // Task lifecycle
  task_created:          "#3b82f6",
  task_claimed:          "#8b5cf6",
  task_completed:        "#22c55e",
  task_failed:           "#ef4444",
  task_cancelled:        "#6b7280",
  task_cancel_requested: "#fb923c",
  // Retry / requeue (M18/M23/M25/M26)
  task_retried:          "#6366f1", // indigo — automatic requeue
  task_manually_retried: "#7c3aed", // violet — operator requeue
  task_retry_exhausted:  "#f97316", // orange — all retries consumed
  // Approvals
  approval_granted:      "#16a34a",
  approval_denied:       "#dc2626",
  approval_requested:    "#a855f7",
  // Policy
  policy_denied:         "#f59e0b",
  // Node lifecycle (M14)
  node_linked:           "#0ea5e9",
  node_connected:        "#06b6d4",
  node_disconnected:     "#94a3b8",
  // Agent inventory (M14)
  agent_exposed:         "#10b981",
  // Artifact (M14)
  artifact_transferred:  "#f97316",
};

const ACTION_GROUPS: { label: string; actions: string[] }[] = [
  {
    label: "Task",
    actions: [
      "task_created", "task_claimed", "task_completed", "task_failed",
      "task_cancelled", "task_cancel_requested",
    ],
  },
  {
    label: "Retry",
    actions: ["task_retried", "task_manually_retried", "task_retry_exhausted"],
  },
  {
    label: "Approval",
    actions: ["approval_requested", "approval_granted", "approval_denied"],
  },
  { label: "Policy", actions: ["policy_denied"] },
  {
    label: "Node",
    actions: ["node_linked", "node_connected", "node_disconnected"],
  },
  { label: "Agent", actions: ["agent_exposed"] },
  { label: "Artifact", actions: ["artifact_transferred"] },
];

function actionColor(action: string): string {
  return ACTION_COLORS[action] ?? "#6b7280";
}

function resourceHref(event: AuditEvent): string | null {
  if (!event.resource_id) return null;
  if (event.resource_type === "task") return `/tasks/${event.resource_id}`;
  if (event.resource_type === "node") return `/nodes/${event.resource_id}`;
  return null;
}

// ── Sub-components ────────────────────────────────────────────────────────────

function AuditRow({ event }: { event: AuditEvent }) {
  const [metaOpen, setMetaOpen] = useState(false);
  const color = actionColor(event.action);
  const href = resourceHref(event);
  const hasMetadata = event.metadata && Object.keys(event.metadata).length > 0;

  return (
    <>
      <tr style={{ borderBottom: hasMetadata && metaOpen ? "none" : "1px solid var(--border)", fontSize: "0.8125rem" }}>
        {/* Time */}
        <td style={{ padding: "0.5rem 0.75rem", color: "var(--muted)", whiteSpace: "nowrap" }}>
          {formatTime(event.occurred_at)}
        </td>

        {/* Action */}
        <td style={{ padding: "0.5rem 0.75rem", whiteSpace: "nowrap" }}>
          <span
            style={{
              display: "inline-block",
              padding: "0.15rem 0.5rem",
              background: `${color}18`,
              color,
              borderRadius: "4px",
              fontWeight: 600,
              fontSize: "0.75rem",
            }}
          >
            {event.action}
          </span>
        </td>

        {/* Actor */}
        <td style={{ padding: "0.5rem 0.75rem" }}>
          <span style={{ fontFamily: "monospace", fontSize: "0.75rem" }}>{event.actor_id}</span>
          <span style={{ color: "var(--muted)", marginLeft: "0.3rem", fontSize: "0.7rem" }}>
            ({event.actor_type})
          </span>
        </td>

        {/* Resource */}
        <td style={{ padding: "0.5rem 0.75rem" }}>
          {event.resource_id ? (
            <>
              {href ? (
                <a
                  href={href}
                  style={{ fontFamily: "monospace", fontSize: "0.75rem", color: "var(--foreground)", textDecoration: "none" }}
                >
                  {event.resource_id.slice(0, 14)}…
                </a>
              ) : (
                <span style={{ fontFamily: "monospace", fontSize: "0.75rem" }}>
                  {event.resource_id.slice(0, 14)}…
                </span>
              )}
              {event.resource_type && (
                <span style={{ color: "var(--muted)", marginLeft: "0.3rem", fontSize: "0.7rem" }}>
                  ({event.resource_type})
                </span>
              )}
            </>
          ) : (
            <span style={{ color: "var(--muted)" }}>—</span>
          )}
        </td>

        {/* Outcome */}
        <td style={{ padding: "0.5rem 0.75rem" }}>
          <span
            style={{
              color:
                event.outcome === "success"
                  ? "#16a34a"
                  : event.outcome === "denied"
                  ? "#f59e0b"
                  : "#ef4444",
              fontWeight: 600,
              fontSize: "0.75rem",
            }}
          >
            {event.outcome}
          </span>
        </td>

        {/* Description + metadata toggle */}
        <td style={{ padding: "0.5rem 0.75rem", color: "var(--muted)", maxWidth: "300px" }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: "0.5rem" }}>
            <span
              style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
              title={event.description ?? ""}
            >
              {event.description ?? "—"}
            </span>
            {/* M26 — inline provenance badge for retry events */}
            {(event.action === "task_retried" || event.action === "task_manually_retried" || event.action === "task_retry_exhausted") &&
              event.metadata?.retry_origin !== undefined && (
              <span
                style={{
                  flexShrink: 0,
                  fontSize: "0.65rem",
                  fontWeight: 600,
                  padding: "0.1rem 0.35rem",
                  borderRadius: "4px",
                  background: event.metadata.retry_origin === "manual" ? "#ede9fe" : event.metadata.retry_origin === "automatic" ? "#e0e7ff" : "#f1f5f9",
                  color: event.metadata.retry_origin === "manual" ? "#7c3aed" : event.metadata.retry_origin === "automatic" ? "#4338ca" : "#6b7280",
                }}
                title={`retry_origin: ${event.metadata.retry_origin ?? "none (terminal)"}`}
              >
                {event.metadata.retry_origin === "manual" ? "↩ manual" : event.metadata.retry_origin === "automatic" ? "↩ auto" : "exhausted"}
              </span>
            )}
            {hasMetadata && (
              <button
                onClick={() => setMetaOpen((o) => !o)}
                style={{
                  flexShrink: 0,
                  padding: "0.1rem 0.35rem",
                  background: "transparent",
                  border: "1px solid var(--border)",
                  borderRadius: "3px",
                  cursor: "pointer",
                  fontSize: "0.65rem",
                  color: "var(--muted)",
                  lineHeight: 1,
                }}
                title={metaOpen ? "Hide metadata" : "Show metadata"}
              >
                {metaOpen ? "▲" : "▼"}
              </button>
            )}
          </div>
        </td>
      </tr>

      {/* Expandable metadata row */}
      {hasMetadata && metaOpen && (
        <tr style={{ borderBottom: "1px solid var(--border)" }}>
          <td colSpan={6} style={{ padding: "0 0.75rem 0.75rem 0.75rem", background: "var(--code-bg, #f9fafb)" }}>
            <pre
              style={{
                margin: 0,
                fontSize: "0.75rem",
                color: "var(--muted)",
                overflowX: "auto",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {JSON.stringify(event.metadata, null, 2)}
            </pre>
          </td>
        </tr>
      )}
    </>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function AuditPage() {
  const { token, operatorId, isLoggedIn, logout } = useOperatorSession();
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ── Filter state (M80: unified object for URL sync) ────────────────────────
  const [filters, setFilters] = useState<AuditFilters>(EMPTY_AUDIT_FILTERS);

  // ── Pagination state (M79 — cursor/keyset mode) ────────────────────────────
  const [pagination, setPagination] = useState<AuditPaginationState>(
    initialAuditPaginationState,
  );
  // next_cursor from the last response; drives "Next" availability
  const [nextCursor, setNextCursor] = useState<string | null>(null);

  // ── Freshness state (M80) ──────────────────────────────────────────────────
  // event_id of the most recent event seen on the last first-page load
  const [anchorEventId, setAnchorEventId] = useState<string | null>(null);
  // true when a freshness poll has detected newer events above the current view
  const [freshnessStale, setFreshnessStale] = useState(false);

  // ── History-restore guard (M81) ────────────────────────────────────────────
  // Set to true by the mount effect and popstate handler immediately before
  // calling setFilters with URL-derived state, so the URL sync effect knows
  // the URL is already correct and must not push a duplicate history entry.
  const isRestoringFromHistoryRef = useRef(false);

  // ── URL state: restore filters from URL on mount (M80/M81) ────────────────
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const restored = deserializeAuditFilters(params);
    if (hasActiveFilters(restored)) {
      // Mark as a history restore so the URL sync effect skips pushState
      isRestoringFromHistoryRef.current = true;
      setFilters(restored);
    }
    // Cursor intentionally NOT restored — always starts from page 1 on mount
  }, []); // mount only

  // ── URL state: handle browser Back/Forward (M81) ───────────────────────────
  // popstate fires when the user navigates the browser history stack.
  // We restore filter state from the new URL and reset cursor so the operator
  // always lands on the first page of the history-restored filter context.
  useEffect(() => {
    const handlePopstate = () => {
      const params = new URLSearchParams(window.location.search);
      const restored = deserializeAuditFilters(params);
      isRestoringFromHistoryRef.current = true;
      setFilters(restored);
      setPagination(auditPaginationReset());
      setNextCursor(null);
      setFreshnessStale(false);
    };
    window.addEventListener("popstate", handlePopstate);
    return () => window.removeEventListener("popstate", handlePopstate);
  }, []); // register once; setPagination et al. are stable setState references

  // ── URL state: persist filters to URL on every operator-initiated change (M81)
  // Uses pushState (not replaceState) so browser Back restores prior filters.
  // Skips the push when the URL is already correct (deduplicate) or when
  // filters were set from the URL (isRestoringFromHistoryRef guard).
  useEffect(() => {
    if (isRestoringFromHistoryRef.current) {
      // URL is already correct after mount-restore or popstate — clear flag and skip.
      isRestoringFromHistoryRef.current = false;
      return;
    }
    const params = serializeAuditFilters(filters);
    const newSearch = params.size > 0 ? `?${params.toString()}` : "";
    const newUrl = window.location.pathname + newSearch;
    const currentUrl = window.location.pathname + window.location.search;
    if (newUrl !== currentUrl) {
      // pushState: adds a history entry so browser Back restores previous filters
      window.history.pushState(null, "", newUrl);
    }
  }, [filters]);

  // ── Fetch ─────────────────────────────────────────────────────────────────

  const load = useCallback(() => {
    if (!isLoggedIn || !token) return;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const page_data: AuditEventPage = await fetchAuditEvents({
          action: filters.action || undefined,
          actorType: filters.actorType || undefined,
          resourceType: filters.resourceType || undefined,
          fromDt: filters.fromDt ? new Date(filters.fromDt).toISOString() : undefined,
          toDt: filters.toDt ? new Date(filters.toDt).toISOString() : undefined,
          limit: PAGE_SIZE,
          // M79: null activeCursor → no cursor param → first page (offset mode)
          //      non-null activeCursor → keyset mode, eliminates insertion drift
          cursor: pagination.activeCursor ?? undefined,
          sessionToken: token,
        });
        setEvents(page_data.events);
        setTotal(page_data.total);
        setNextCursor(page_data.next_cursor ?? null);
        // M80: update freshness anchor whenever we load the first page
        if (pagination.activeCursor === null) {
          const latestId = page_data.events[0]?.event_id ?? null;
          setAnchorEventId(latestId);
          setFreshnessStale(false); // clear stale indicator on any first-page load
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Unknown error");
      } finally {
        setLoading(false);
      }
    })();
  }, [isLoggedIn, token, filters, pagination]);

  // Refetch whenever filter or pagination state changes
  useEffect(() => {
    load();
  }, [load]);

  // ── Freshness poll (M80) ───────────────────────────────────────────────────
  // Polls limit=1 (no cursor) with the same active filters every
  // FRESHNESS_POLL_INTERVAL_MS.  Shows indicator when a newer event is found.
  useEffect(() => {
    if (!isLoggedIn || !token || !anchorEventId) return;
    const id = setInterval(() => {
      void (async () => {
        try {
          const check = await fetchAuditEvents({
            action: filters.action || undefined,
            actorType: filters.actorType || undefined,
            resourceType: filters.resourceType || undefined,
            fromDt: filters.fromDt ? new Date(filters.fromDt).toISOString() : undefined,
            toDt: filters.toDt ? new Date(filters.toDt).toISOString() : undefined,
            limit: 1,
            // No cursor — always check from the top of the filtered result set
            sessionToken: token,
          });
          const polledId = check.events[0]?.event_id ?? null;
          const nextStale = isFreshnessStale(anchorEventId, polledId);
          // M81: suppress redundant state updates — only flip when the value changes
          setFreshnessStale((prev) => (prev === nextStale ? prev : nextStale));
        } catch {
          // Swallow poll errors — freshness is best-effort, never disrupts the view
        }
      })();
    }, FRESHNESS_POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [isLoggedIn, token, anchorEventId, filters]);

  // ── Filter helpers ────────────────────────────────────────────────────────

  // Update a single filter key, reset cursor and freshness indicator
  const applyFilter =
    <K extends keyof AuditFilters>(key: K) =>
    (value: AuditFilters[K]) => {
      setPagination(auditPaginationReset());
      setNextCursor(null);
      setFreshnessStale(false);
      setFilters((prev) => ({ ...prev, [key]: value }));
    };

  const clearFilters = () => {
    setPagination(auditPaginationReset());
    setNextCursor(null);
    setFreshnessStale(false);
    setFilters(EMPTY_AUDIT_FILTERS);
  };

  // ── Freshness helper ──────────────────────────────────────────────────────

  // Reset to the current first page; load will update the anchor and clear stale
  const handleRefreshToLatest = () => {
    setFreshnessStale(false);
    setPagination(auditPaginationReset());
    setNextCursor(null);
  };

  // ── Derived ───────────────────────────────────────────────────────────────

  const activeFilters = hasActiveFilters(filters);

  // ── Not logged in ─────────────────────────────────────────────────────────

  if (!isLoggedIn) {
    return (
      <main style={{ maxWidth: "1100px", margin: "0 auto", padding: "2rem" }}>
        <a href="/" style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
          ← Dashboard
        </a>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700, marginTop: "0.5rem" }}>Audit Log</h1>
        <div
          style={{
            marginTop: "2rem",
            padding: "2rem",
            border: "1px solid var(--border)",
            borderRadius: "8px",
            textAlign: "center",
          }}
        >
          <p style={{ fontSize: "1rem", marginBottom: "1rem", color: "var(--muted)" }}>
            Operator authentication required to view the audit log.
          </p>
          <a
            href="/operator/login?from=/audit"
            style={{
              display: "inline-block",
              padding: "0.5rem 1.25rem",
              background: "#2563eb",
              color: "#fff",
              borderRadius: "6px",
              textDecoration: "none",
              fontSize: "0.875rem",
              fontWeight: 600,
            }}
          >
            Log In as Operator
          </a>
        </div>
      </main>
    );
  }

  // ── Logged in ─────────────────────────────────────────────────────────────

  const selectStyle: React.CSSProperties = {
    padding: "0.3rem 0.5rem",
    fontSize: "0.8125rem",
    border: "1px solid var(--border)",
    borderRadius: "4px",
    background: "var(--background)",
    color: "var(--foreground)",
    cursor: "pointer",
  };

  const inputStyle: React.CSSProperties = {
    ...selectStyle,
    fontFamily: "monospace",
  };

  return (
    <main style={{ maxWidth: "1200px", margin: "0 auto", padding: "2rem" }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: "1.25rem" }}>
        <div>
          <a href="/" style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
            ← Dashboard
          </a>
          <h1 style={{ fontSize: "1.5rem", fontWeight: 700, marginTop: "0.5rem" }}>Audit Log</h1>
          <p style={{ fontSize: "0.875rem", color: "var(--muted)", marginTop: "0.25rem" }}>
            {loading
              ? "Loading…"
              : error
              ? "Unable to load"
              : auditPageSummaryText(events.length, total, canGoNext(nextCursor))}
          </p>
        </div>

        {/* Session indicator */}
        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", fontSize: "0.8125rem" }}>
          <span style={{ color: "var(--muted)" }}>
            <span style={{ color: "#16a34a", fontWeight: 600 }}>✓</span>{" "}
            <span style={{ fontFamily: "monospace" }}>{operatorId}</span>
          </span>
          <button
            onClick={logout}
            style={{
              padding: "0.25rem 0.65rem",
              background: "transparent",
              border: "1px solid var(--border)",
              borderRadius: "4px",
              fontSize: "0.8125rem",
              cursor: "pointer",
              color: "var(--muted)",
            }}
          >
            Log Out
          </button>
        </div>
      </div>

      {/* Freshness indicator (M80) — shown when newer events exist above the view */}
      {freshnessStale && !loading && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.75rem",
            padding: "0.5rem 0.75rem",
            marginBottom: "0.75rem",
            background: "#eff6ff",
            border: "1px solid #bfdbfe",
            borderRadius: "6px",
            fontSize: "0.8125rem",
            color: "#1d4ed8",
          }}
        >
          <span>⟳ New events available above the current view</span>
          <button
            onClick={handleRefreshToLatest}
            style={{
              padding: "0.2rem 0.6rem",
              background: "#2563eb",
              color: "#fff",
              border: "none",
              borderRadius: "4px",
              fontSize: "0.8125rem",
              cursor: "pointer",
              fontWeight: 600,
            }}
          >
            Refresh to latest
          </button>
        </div>
      )}

      {/* Filters */}
      <div style={{ display: "flex", gap: "0.75rem", marginBottom: "0.75rem", flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ fontSize: "0.8125rem", color: "var(--muted)" }}>Filter:</span>

        <select
          value={filters.action}
          onChange={(e) => applyFilter("action")(e.target.value)}
          style={selectStyle}
        >
          <option value="">All actions</option>
          {ACTION_GROUPS.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.actions.map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </optgroup>
          ))}
        </select>

        <select
          value={filters.actorType}
          onChange={(e) => applyFilter("actorType")(e.target.value)}
          style={selectStyle}
        >
          <option value="">All actor types</option>
          <option value="node">node</option>
          <option value="operator">operator</option>
          <option value="user">user</option>
          <option value="system">system</option>
        </select>

        {/* M28: resource_type constrained to emitted values; "agent" removed */}
        <select
          value={filters.resourceType}
          onChange={(e) => applyFilter("resourceType")(e.target.value)}
          style={selectStyle}
        >
          <option value="">All resource types</option>
          <option value="task">task</option>
          <option value="node">node</option>
        </select>

        {activeFilters && (
          <button
            onClick={clearFilters}
            style={{
              padding: "0.3rem 0.65rem",
              background: "transparent",
              border: "1px solid var(--border)",
              borderRadius: "4px",
              fontSize: "0.8125rem",
              cursor: "pointer",
              color: "var(--muted)",
            }}
          >
            Clear
          </button>
        )}
      </div>

      {/* Date range row */}
      <div style={{ display: "flex", gap: "0.75rem", marginBottom: "1rem", flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ fontSize: "0.8125rem", color: "var(--muted)" }}>Date:</span>
        <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontSize: "0.8125rem", color: "var(--muted)" }}>
          From
          <input
            type="datetime-local"
            value={filters.fromDt}
            onChange={(e) => applyFilter("fromDt")(e.target.value)}
            style={inputStyle}
          />
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontSize: "0.8125rem", color: "var(--muted)" }}>
          To
          <input
            type="datetime-local"
            value={filters.toDt}
            onChange={(e) => applyFilter("toDt")(e.target.value)}
            style={inputStyle}
          />
        </label>
      </div>

      {/* Error */}
      {error && (
        <div
          style={{
            padding: "1rem",
            border: "1px solid #f87171",
            borderRadius: "8px",
            background: "#fef2f2",
            color: "#b91c1c",
            fontSize: "0.875rem",
            marginBottom: "1.5rem",
          }}
        >
          <strong>Could not reach the control plane API</strong>
          <p style={{ marginTop: "0.25rem", color: "#7f1d1d" }}>{error}</p>
        </div>
      )}

      {/* Loading */}
      {loading && (
        <div style={{ color: "var(--muted)", fontSize: "0.875rem" }}>Loading…</div>
      )}

      {/* Empty */}
      {!loading && !error && events.length === 0 && (
        <div
          style={{
            padding: "3rem 2rem",
            textAlign: "center",
            border: "1px dashed var(--border)",
            borderRadius: "8px",
            color: "var(--muted)",
          }}
        >
          <p style={{ fontSize: "1.125rem", marginBottom: "0.5rem" }}>
            {activeFilters ? "No events match the current filters" : "No audit events yet"}
          </p>
          <p style={{ fontSize: "0.875rem" }}>
            {activeFilters
              ? "Try clearing the filters or widening the date range."
              : "Audit events are emitted for every task lifecycle transition, node enrollment, capability publication, and operator action."}
          </p>
        </div>
      )}

      {/* Table */}
      {!loading && events.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table
            style={{
              width: "100%",
              borderCollapse: "collapse",
              border: "1px solid var(--border)",
              borderRadius: "8px",
              overflow: "hidden",
            }}
          >
            <thead>
              <tr
                style={{
                  background: "var(--table-header-bg, #f9fafb)",
                  fontSize: "0.7rem",
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                  color: "var(--muted)",
                }}
              >
                <th style={{ padding: "0.5rem 0.75rem", textAlign: "left", fontWeight: 600 }}>Time</th>
                <th style={{ padding: "0.5rem 0.75rem", textAlign: "left", fontWeight: 600 }}>Action</th>
                <th style={{ padding: "0.5rem 0.75rem", textAlign: "left", fontWeight: 600 }}>Actor</th>
                <th style={{ padding: "0.5rem 0.75rem", textAlign: "left", fontWeight: 600 }}>Resource</th>
                <th style={{ padding: "0.5rem 0.75rem", textAlign: "left", fontWeight: 600 }}>Outcome</th>
                <th style={{ padding: "0.5rem 0.75rem", textAlign: "left", fontWeight: 600 }}>Description</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <AuditRow key={event.event_id} event={event} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination controls — M79/M80: cursor-based navigation */}
      {!loading && !error && (canGoPrev(pagination) || canGoNext(nextCursor)) && (
        <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", marginTop: "1rem", fontSize: "0.8125rem" }}>
          <button
            onClick={() => setPagination((p) => auditPaginationPrev(p))}
            disabled={!canGoPrev(pagination)}
            style={{
              padding: "0.3rem 0.75rem",
              border: "1px solid var(--border)",
              borderRadius: "4px",
              background: "transparent",
              cursor: !canGoPrev(pagination) ? "not-allowed" : "pointer",
              color: !canGoPrev(pagination) ? "var(--muted)" : "var(--foreground)",
              opacity: !canGoPrev(pagination) ? 0.5 : 1,
            }}
          >
            ← Prev
          </button>
          <span style={{ color: "var(--muted)" }}>
            {canGoNext(nextCursor) ? "More results available" : "End of results"}
          </span>
          <button
            onClick={() => setPagination((p) => auditPaginationNext(p, nextCursor))}
            disabled={!canGoNext(nextCursor)}
            style={{
              padding: "0.3rem 0.75rem",
              border: "1px solid var(--border)",
              borderRadius: "4px",
              background: "transparent",
              cursor: !canGoNext(nextCursor) ? "not-allowed" : "pointer",
              color: !canGoNext(nextCursor) ? "var(--muted)" : "var(--foreground)",
              opacity: !canGoNext(nextCursor) ? 0.5 : 1,
            }}
          >
            Next →
          </button>
        </div>
      )}
    </main>
  );
}
