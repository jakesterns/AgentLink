"use client";

/**
 * AgentLink Dashboard — /tasks client component (M32/M33/M34/M37/M39/M44)
 *
 * Renders server-backed task queue slices. Each slice tab is a navigation
 * link that triggers a fresh server query rather than re-filtering the
 * already-loaded page.
 *
 * M32 slice tabs (server-backed):
 *  All Recent   — no filter params
 *  Failed       — task_status=failed
 *  Auto Retry   — retry_origin=automatic
 *  Manual Retry — retry_origin=manual
 *  Type: X      — task_type=X (shown when task_type param is in URL)
 *
 * M44 node filters:
 *  targetNodeId    — shows chip "target: {nodeId}" when set
 *  requesterNodeId — shows chip "from node: {nodeId}" when set
 *  Both filters are deep-link-only (set by node detail page links, not form inputs).
 *
 * Pagination:
 *  Previous / Next links update ?page= param while preserving slice.
 *  Switching slices resets page to 1.
 *
 * Row rendering:
 *  Each row uses getDisplayState() for enriched status badges (unchanged from M20).
 *  Task type cell is a link: clicking it navigates to ?task_type=X to activate
 *  the "Type: X" server slice for that task type.
 */

import React, { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Task } from "@agentlink/protocol";
import {
  DISPLAY_STATE_LABEL,
  DISPLAY_STATE_COLOR,
  getDisplayState,
  hasRetryContext,
} from "../../lib/taskDisplay";
import {
  sliceUrl,
  pageUrl,
  clearFilterUrl,
  buildTasksUrl,
  TASK_PRESETS,
  activePresetId,
  taskDetailUrl,
} from "../../lib/taskUrl";
import { getTaskDetailSections } from "../../lib/taskDetail";

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60)    return `${diffSec}s ago`;
  if (diffSec < 3600)  return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

// ── Slice tab definitions ─────────────────────────────────────────────────────

interface SliceDef {
  key: string;
  label: string;
  /** Descriptive text used in empty states. */
  emptyText: string;
}

const BASE_SLICES: SliceDef[] = [
  {
    key: "all",
    label: "All Recent",
    emptyText: "No tasks yet. Submit a task from the dashboard to get started.",
  },
  {
    key: "failed",
    label: "Failed",
    emptyText: "No failed tasks. All executed tasks completed or are still running.",
  },
  {
    key: "auto_retry",
    label: "Auto Retry",
    emptyText: "No tasks are queued for automatic retry.",
  },
  {
    key: "manual_retry",
    label: "Manual Retry",
    emptyText: "No tasks have been manually requeued by an operator.",
  },
];

// ── Slice tabs ────────────────────────────────────────────────────────────────

interface SliceTabsProps {
  activeSlice: string;
  taskType?: string;
  requesterUserId?: string;
  targetNodeId?: string;
  requesterNodeId?: string;
}

function SliceTabs({ activeSlice, taskType, requesterUserId, targetNodeId, requesterNodeId }: SliceTabsProps) {
  const slices = [...BASE_SLICES];

  // Inject "Type: X" tab when a task_type filter is the primary slice.
  if (activeSlice === "type" && taskType) {
    slices.push({
      key: "type",
      label: `Type: ${taskType}`,
      emptyText: `No tasks of type "${taskType}".`,
    });
  }

  return (
    <div
      style={{
        display: "flex",
        gap: "0.25rem",
        marginBottom: "0.75rem",
        borderBottom: "1px solid var(--border)",
        paddingBottom: "0",
        overflowX: "auto",
        alignItems: "flex-end",
      }}
    >
      {slices.map((s) => {
        const isActive = s.key === activeSlice;
        // M34: preserve taskType for all non-"all" slices (AND-composition).
        // "all" tab intentionally clears taskType — see sliceUrl semantics.
        const href = sliceUrl(s.key, taskType, requesterUserId, targetNodeId, requesterNodeId);
        return (
          <Link
            key={s.key}
            href={href}
            style={{
              padding: "0.5rem 0.875rem",
              fontSize: "0.8125rem",
              fontWeight: isActive ? 600 : 400,
              color: isActive ? "var(--foreground)" : "var(--muted)",
              textDecoration: "none",
              borderBottom: isActive ? "2px solid var(--foreground)" : "2px solid transparent",
              whiteSpace: "nowrap",
              marginBottom: "-1px",
              display: "inline-block",
            }}
          >
            {s.label}
          </Link>
        );
      })}

      {/* Clear type filter — fall back to all slice, preserve other secondary filters */}
      {activeSlice === "type" && taskType && (
        <Link
          href={clearFilterUrl("type", { requesterUserId, targetNodeId, requesterNodeId })}
          title="Clear type filter"
          style={{
            padding: "0.5rem 0.625rem",
            fontSize: "0.75rem",
            color: "var(--muted)",
            textDecoration: "none",
            marginBottom: "-1px",
            display: "inline-block",
          }}
        >
          ✕
        </Link>
      )}
    </div>
  );
}

// ── Filter bar (M33) ──────────────────────────────────────────────────────────

interface FilterBarProps {
  activeSlice: string;
  taskType?: string;
  requesterUserId?: string;
  targetNodeId?: string;
  requesterNodeId?: string;
}

/**
 * Compact secondary filter controls (M33/M34/M44).
 *
 * Shows active-filter chips with one-click clear links, plus a form with
 * text inputs for task_type (when not in "type" slice) and requester_user_id.
 * Node filters (targetNodeId, requesterNodeId) are chip-only — they come from
 * node detail page deep links and are not editable via this form.
 * Form submission uses router.push with a normalized URL (no empty params).
 * Composing these with M32 slices applies logical AND server-side.
 */
function FilterBar({ activeSlice, taskType, requesterUserId, targetNodeId, requesterNodeId }: FilterBarProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  // In the "type" slice, task_type is the primary slice param — show as tab, not chip.
  const showTypeChip = !!taskType && activeSlice !== "type";
  const showRequesterChip = !!requesterUserId;
  const showTargetNodeChip = !!targetNodeId;
  const showRequesterNodeChip = !!requesterNodeId;
  const hasActiveFilters = showTypeChip || showRequesterChip || showTargetNodeChip || showRequesterNodeChip;

  /** Handle filter form submit with normalized URL (M34 — no empty params). */
  function handleFilterSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const rawType = (data.get("task_type") as string ?? "").trim();
    const rawRequester = (data.get("requester_user_id") as string ?? "").trim();

    // If user cleared task_type while on the "type" slice, fall back to "all".
    const newSlice = activeSlice === "type" && !rawType ? "all" : activeSlice;

    // M35: wrap navigation in a transition so isPending signals in-flight fetch.
    startTransition(() => {
      router.push(
        buildTasksUrl({
          slice: newSlice,
          taskType: rawType || undefined,
          requesterUserId: rawRequester || undefined,
          // M44: node filters are preserved through form submit (not editable via form)
          targetNodeId,
          requesterNodeId,
          // page resets to 1 when filters change (omit → canonical default)
        }),
      );
    });
  }

  const chipStyle: React.CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.25rem",
    padding: "0.2rem 0.5rem",
    background: "var(--table-header-bg, #f3f4f6)",
    border: "1px solid var(--border)",
    borderRadius: "999px",
    fontSize: "0.75rem",
    color: "var(--foreground)",
    whiteSpace: "nowrap",
  };

  const chipXStyle: React.CSSProperties = {
    color: "var(--muted)",
    textDecoration: "none",
    marginLeft: "0.125rem",
    lineHeight: 1,
  };

  const inputStyle: React.CSSProperties = {
    padding: "0.25rem 0.5rem",
    fontSize: "0.75rem",
    border: "1px solid var(--border)",
    borderRadius: "6px",
    background: "var(--background)",
    color: "var(--foreground)",
    width: "8rem",
    outline: "none",
  };

  const buttonStyle: React.CSSProperties = {
    padding: "0.25rem 0.625rem",
    fontSize: "0.75rem",
    border: "1px solid var(--border)",
    borderRadius: "6px",
    background: "var(--table-header-bg, #f3f4f6)",
    color: "var(--foreground)",
    cursor: "pointer",
    whiteSpace: "nowrap",
  };

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.375rem",
        marginBottom: "1rem",
        flexWrap: "wrap",
      }}
    >
      {/* Active filter chips — each ✕ clears one filter, preserves the others */}
      {showTypeChip && (
        <span style={chipStyle}>
          type: {taskType}
          <Link
            href={clearFilterUrl(activeSlice, { requesterUserId, targetNodeId, requesterNodeId })}
            title="Clear type filter"
            style={chipXStyle}
          >
            ✕
          </Link>
        </span>
      )}
      {showRequesterChip && (
        <span style={chipStyle}>
          from: {requesterUserId}
          <Link
            href={clearFilterUrl(
              activeSlice,
              activeSlice !== "type" ? { taskType, targetNodeId, requesterNodeId } : { targetNodeId, requesterNodeId },
            )}
            title="Clear requester filter"
            style={chipXStyle}
          >
            ✕
          </Link>
        </span>
      )}
      {showTargetNodeChip && (
        <span style={chipStyle}>
          target: {targetNodeId!.slice(0, 8)}…
          <Link
            href={clearFilterUrl(activeSlice, { taskType, requesterUserId, requesterNodeId })}
            title="Clear target node filter"
            style={chipXStyle}
          >
            ✕
          </Link>
        </span>
      )}
      {showRequesterNodeChip && (
        <span style={chipStyle}>
          from node: {requesterNodeId!.slice(0, 8)}…
          <Link
            href={clearFilterUrl(activeSlice, { taskType, requesterUserId, targetNodeId })}
            title="Clear requester node filter"
            style={chipXStyle}
          >
            ✕
          </Link>
        </span>
      )}

      {/* Filter form — router.push normalizes the URL (no empty params) */}
      <form
        onSubmit={handleFilterSubmit}
        style={{ display: "inline-flex", gap: "0.375rem", alignItems: "center" }}
      >
        {/* Task type input — shown unless type is the primary slice */}
        {activeSlice !== "type" && (
          <input
            key={taskType ?? ""}
            type="text"
            name="task_type"
            defaultValue={taskType ?? ""}
            placeholder="task type…"
            style={inputStyle}
            aria-label="Filter by task type"
          />
        )}

        <input
          key={requesterUserId ?? ""}
          type="text"
          name="requester_user_id"
          defaultValue={requesterUserId ?? ""}
          placeholder="requester…"
          style={inputStyle}
          aria-label="Filter by requester"
        />

        <button type="submit" style={{ ...buttonStyle, opacity: isPending ? 0.6 : 1 }} disabled={isPending}>
          {isPending ? "Loading…" : "Filter"}
        </button>

        {/* "Clear all" clears all secondary filters; for "type" slice, returns to "all" */}
        {hasActiveFilters && (
          <Link
            href={buildTasksUrl({
              slice: activeSlice === "type" ? "all" : activeSlice,
              // all secondary filters intentionally omitted
            })}
            style={{ fontSize: "0.75rem", color: "var(--muted)", textDecoration: "none", marginLeft: "0.125rem" }}
          >
            Clear all
          </Link>
        )}
      </form>
    </div>
  );
}

// ── Quick views preset bar (M36) ──────────────────────────────────────────────

interface QuickViewsProps {
  activeSlice: string;
  taskType?: string;
  requesterUserId?: string;
  targetNodeId?: string;
  requesterNodeId?: string;
}

/**
 * Compact row of operator shortcut links (M36).
 *
 * Each button links to a canonical preset URL.  The active preset (if any) is
 * highlighted so operators can orient themselves after arriving via bookmark or
 * shared link.  Presets do not replace the slice tabs or filter bar — they are
 * a secondary, quicker entry point for the most common operational views.
 */
function QuickViews({ activeSlice, taskType, requesterUserId, targetNodeId, requesterNodeId }: QuickViewsProps) {
  const currentPresetId = activePresetId(activeSlice, taskType, requesterUserId, targetNodeId, requesterNodeId);

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.375rem",
        flexWrap: "wrap",
        marginBottom: "0.875rem",
      }}
    >
      <span
        style={{
          fontSize: "0.6875rem",
          color: "var(--muted)",
          textTransform: "uppercase",
          letterSpacing: "0.06em",
          whiteSpace: "nowrap",
          marginRight: "0.125rem",
          userSelect: "none",
        }}
      >
        Quick Views:
      </span>

      {TASK_PRESETS.map((preset) => {
        const isActive = preset.id === currentPresetId;
        return (
          <Link
            key={preset.id}
            href={preset.url}
            title={preset.description}
            style={{
              padding: "0.2rem 0.625rem",
              fontSize: "0.75rem",
              border: `1px solid ${isActive ? "var(--foreground)" : "var(--border)"}`,
              borderRadius: "999px",
              textDecoration: "none",
              color: isActive ? "var(--background, #fff)" : "var(--foreground)",
              background: isActive ? "var(--foreground)" : "transparent",
              whiteSpace: "nowrap",
              fontWeight: isActive ? 600 : 400,
            }}
          >
            {preset.label}
          </Link>
        );
      })}
    </div>
  );
}

// ── Task row ──────────────────────────────────────────────────────────────────

interface TaskRowProps {
  task: Task;
  activeSlice: string;
  requesterUserId?: string;
  targetNodeId?: string;
  requesterNodeId?: string;
  /** M37: whether this row's detail panel is currently expanded. */
  isExpanded: boolean;
  /** M37: toggle the detail panel for this row. */
  onToggle: () => void;
  /** M39: current /tasks list URL to embed as return_to in the detail link. */
  returnTo: string;
}

function TaskRow({ task, activeSlice, requesterUserId, targetNodeId, requesterNodeId, isExpanded, onToggle, returnTo }: TaskRowProps) {
  const ds = getDisplayState(task);
  const color = DISPLAY_STATE_COLOR[ds];
  const label = DISPLAY_STATE_LABEL[ds];
  const showRetry = hasRetryContext(task);

  // Clicking the task_type navigates to the type slice, preserving all secondary filters (M33/M34/M44).
  const typeHref = activeSlice === "type" ? undefined : buildTasksUrl({
    taskType: task.task_type,
    requesterUserId,
    targetNodeId,
    requesterNodeId,
    // no slice param → page.tsx treats task_type alone as "type" slice
  });

  return (
    <tr style={{ borderBottom: isExpanded ? "none" : "1px solid var(--border)", fontSize: "0.875rem" }}>
      {/* Task type + id — with expand toggle (M37) */}
      <td style={{ padding: "0.75rem 1rem" }}>
        <div style={{ display: "flex", alignItems: "flex-start", gap: "0.375rem" }}>
          {/* Expand / collapse disclosure button */}
          <button
            onClick={onToggle}
            aria-label={isExpanded ? "Collapse task details" : "Expand task details"}
            aria-expanded={isExpanded}
            style={{
              background: "none",
              border: "none",
              cursor: "pointer",
              padding: 0,
              color: "var(--muted)",
              fontSize: "0.5rem",
              lineHeight: "2",
              marginTop: "0.05rem",
              flexShrink: 0,
              opacity: 0.6,
            }}
          >
            {isExpanded ? "▼" : "▶"}
          </button>

          <div>
            {typeHref ? (
              <Link
                href={typeHref}
                style={{ color: "var(--foreground)", fontWeight: 600, textDecoration: "none" }}
                title={`Filter by task type: ${task.task_type}`}
              >
                {task.task_type}
              </Link>
            ) : (
              <span style={{ fontWeight: 600 }}>{task.task_type}</span>
            )}
            {/* Task ID + explicit detail page link (M38) */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.375rem",
                marginTop: "0.15rem",
              }}
            >
              <span
                style={{
                  fontSize: "0.75rem",
                  color: "var(--muted)",
                  fontFamily: "monospace",
                }}
              >
                {task.task_id.slice(0, 8)}…
              </span>
              <Link
                href={taskDetailUrl(task.task_id, returnTo)}
                title="Open full task detail"
                style={{
                  fontSize: "0.6875rem",
                  color: "var(--muted)",
                  textDecoration: "none",
                  opacity: 0.7,
                }}
              >
                View ↗
              </Link>
            </div>
          </div>
        </div>
      </td>

      {/* Display state badge */}
      <td style={{ padding: "0.75rem 1rem" }}>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "0.4rem",
            color,
            fontSize: "0.8125rem",
          }}
        >
          <span
            style={{
              display: "inline-block",
              width: "7px",
              height: "7px",
              borderRadius: "50%",
              backgroundColor: color,
              flexShrink: 0,
            }}
          />
          {(ds === "awaiting_retry" || ds === "manually_requeued" || ds === "retry_exhausted") && (
            <span style={{ fontSize: "0.75rem" }}>↩</span>
          )}
          {label}
        </span>
        {ds === "awaiting_retry" && task.retry_after && (
          <div style={{ fontSize: "0.7rem", color: "var(--muted)", marginTop: "0.125rem", paddingLeft: "1.125rem" }}>
            eligible {formatRelativeTime(task.retry_after as string)}
          </div>
        )}
        {ds === "manually_requeued" && (
          <div style={{ fontSize: "0.7rem", color: "#7c3aed", marginTop: "0.125rem", paddingLeft: "1.125rem" }}>
            by operator
          </div>
        )}
      </td>

      {/* Attempts: N / M */}
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)", fontSize: "0.8125rem" }}>
        {showRetry ? (
          <span
            style={{
              fontVariantNumeric: "tabular-nums",
              color: ds === "retry_exhausted" ? "#f97316" : ds === "awaiting_retry" ? "#6366f1" : "inherit",
            }}
          >
            {task.attempt_count ?? 0} / {task.max_attempts ?? 1}
          </span>
        ) : "—"}
      </td>

      {/* Target node */}
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)", fontSize: "0.8125rem" }}>
        {task.target_node_id
          ? <span style={{ fontFamily: "monospace" }}>{task.target_node_id.slice(0, 8)}…</span>
          : "—"}
      </td>

      {/* Artifacts */}
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)", fontSize: "0.8125rem" }}>
        {task.artifacts.length > 0
          ? `${task.artifacts.length} artifact${task.artifacts.length !== 1 ? "s" : ""}`
          : "—"}
      </td>

      {/* Created */}
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)", fontSize: "0.8125rem" }}>
        {formatRelativeTime(task.created_at as string)}
      </td>
    </tr>
  );
}

// ── Task detail row (M37) ─────────────────────────────────────────────────────

/**
 * Expanded detail panel rendered as a full-width secondary row beneath a
 * TaskRow (M37).  Uses only data already present in the fetched Task object
 * — no additional API calls.
 *
 * Shows up to three sections:
 *  • Core identity (task_id, status, requester, timestamps)
 *  • Failure / Retry context (failure_class, retry_origin, error, attempts)
 *  • Operator Note (when set)
 *
 * The panel is most informative for failed/retrying tasks but works for any
 * task state.
 */
function TaskDetailRow({ task, colSpan }: { task: Task; colSpan: number }) {
  const sections = getTaskDetailSections(task);

  return (
    <tr>
      <td
        colSpan={colSpan}
        style={{
          padding: "0 1rem 0.75rem 2.625rem",
          background: "var(--table-detail-bg, #f8fafc)",
          borderBottom: "1px solid var(--border)",
          borderTop: "1px dashed var(--border)",
        }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "1rem 2.5rem",
            paddingTop: "0.625rem",
          }}
        >
          {sections.map((section, i) => (
            <div key={i} style={{ minWidth: "9rem" }}>
              {section.title && (
                <div
                  style={{
                    fontSize: "0.6375rem",
                    textTransform: "uppercase",
                    letterSpacing: "0.07em",
                    color: "var(--muted)",
                    fontWeight: 700,
                    marginBottom: "0.3rem",
                  }}
                >
                  {section.title}
                </div>
              )}
              <dl
                style={{
                  margin: 0,
                  display: "grid",
                  gridTemplateColumns: "auto 1fr",
                  columnGap: "0.625rem",
                  rowGap: "0.2rem",
                  alignItems: "baseline",
                }}
              >
                {section.fields.map((field) => (
                  <React.Fragment key={field.label}>
                    <dt
                      style={{
                        fontSize: "0.6875rem",
                        color: "var(--muted)",
                        whiteSpace: "nowrap",
                        userSelect: "none",
                      }}
                    >
                      {field.label}
                    </dt>
                    <dd
                      style={{
                        fontSize: "0.75rem",
                        margin: 0,
                        color: field.color ?? "var(--foreground)",
                        fontFamily: field.mono ? "monospace" : undefined,
                        maxWidth: "22rem",
                        overflow: "hidden",
                        textOverflow: field.wrap ? "unset" : "ellipsis",
                        whiteSpace: field.wrap ? "normal" : "nowrap",
                        wordBreak: field.wrap ? "break-word" : "normal",
                      }}
                    >
                      {field.value}
                    </dd>
                  </React.Fragment>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </td>
    </tr>
  );
}

// ── Pagination ────────────────────────────────────────────────────────────────

interface PaginatorProps {
  page: number;
  total: number;
  pageSize: number;
  activeSlice: string;
  taskType?: string;
  requesterUserId?: string;
  targetNodeId?: string;
  requesterNodeId?: string;
}

function Paginator({ page, total, pageSize, activeSlice, taskType, requesterUserId, targetNodeId, requesterNodeId }: PaginatorProps) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (totalPages <= 1) return null;

  const hasPrev = page > 1;
  const hasNext = page < totalPages;

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        marginTop: "1rem",
        fontSize: "0.875rem",
        color: "var(--muted)",
      }}
    >
      {hasPrev ? (
        <Link
          href={pageUrl(activeSlice, page - 1, taskType, requesterUserId, targetNodeId, requesterNodeId)}
          style={{
            padding: "0.375rem 0.75rem",
            border: "1px solid var(--border)",
            borderRadius: "6px",
            textDecoration: "none",
            color: "var(--foreground)",
          }}
        >
          ← Previous
        </Link>
      ) : (
        <span
          style={{
            padding: "0.375rem 0.75rem",
            border: "1px solid var(--border)",
            borderRadius: "6px",
            color: "var(--muted)",
            opacity: 0.4,
            userSelect: "none",
          }}
        >
          ← Previous
        </span>
      )}

      <span>Page {page} of {totalPages}</span>

      {hasNext ? (
        <Link
          href={pageUrl(activeSlice, page + 1, taskType, requesterUserId, targetNodeId, requesterNodeId)}
          style={{
            padding: "0.375rem 0.75rem",
            border: "1px solid var(--border)",
            borderRadius: "6px",
            textDecoration: "none",
            color: "var(--foreground)",
          }}
        >
          Next →
        </Link>
      ) : (
        <span
          style={{
            padding: "0.375rem 0.75rem",
            border: "1px solid var(--border)",
            borderRadius: "6px",
            color: "var(--muted)",
            opacity: 0.4,
            userSelect: "none",
          }}
        >
          Next →
        </span>
      )}
    </div>
  );
}

// ── Context-aware empty state ─────────────────────────────────────────────────

/** Build an empty-state message that incorporates active secondary filters (M33/M44). */
function buildEmptyText(
  sliceKey: string,
  baseEmptyText: string,
  taskType?: string,
  requesterUserId?: string,
  targetNodeId?: string,
  requesterNodeId?: string,
): string {
  const parts: string[] = [];
  if (taskType && sliceKey !== "type") parts.push(`of type "${taskType}"`);
  if (requesterUserId) parts.push(`from "${requesterUserId}"`);
  if (targetNodeId) parts.push(`targeting node ${targetNodeId.slice(0, 8)}…`);
  if (requesterNodeId) parts.push(`from node ${requesterNodeId.slice(0, 8)}…`);
  if (parts.length === 0) return baseEmptyText;

  const ctx = parts.join(" ");
  switch (sliceKey) {
    case "all":    return `No tasks ${ctx}.`;
    case "failed": return `No failed tasks ${ctx}.`;
    case "auto_retry":   return `No tasks ${ctx} queued for automatic retry.`;
    case "manual_retry": return `No tasks ${ctx} manually requeued by an operator.`;
    case "type":   return `No tasks of type "${taskType}" ${parts.slice(1).join(" ")}.`.trim().replace(/\s+\.$/, ".");
    default:       return baseEmptyText;
  }
}

// ── Main client component ─────────────────────────────────────────────────────

interface TasksClientProps {
  tasks: Task[];
  total: number;
  page: number;
  pageSize: number;
  activeSlice: string;
  taskType?: string;
  /** M33: active requester_user_id secondary filter. */
  requesterUserId?: string;
  /** M44: active target_node_id secondary filter. */
  targetNodeId?: string;
  /** M44: active requester_node_id secondary filter. */
  requesterNodeId?: string;
}

export default function TasksClient({
  tasks,
  total,
  page,
  pageSize,
  activeSlice,
  taskType,
  requesterUserId,
  targetNodeId,
  requesterNodeId,
}: TasksClientProps) {
  // M37: local expansion state — which task_ids have their detail row open.
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  // M39: canonical URL for the current list view — embedded as return_to in
  // each task's "View ↗" detail link so the detail page can navigate back here.
  const returnTo = buildTasksUrl({ slice: activeSlice, taskType, requesterUserId, targetNodeId, requesterNodeId, page });

  function toggleExpanded(taskId: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) {
        next.delete(taskId);
      } else {
        next.add(taskId);
      }
      return next;
    });
  }

  // Resolve empty state message for active slice.
  const allSlices = [
    ...BASE_SLICES,
    ...(activeSlice === "type" && taskType
      ? [{ key: "type", label: `Type: ${taskType}`, emptyText: `No tasks of type "${taskType}".` }]
      : []),
  ];
  const sliceDef = allSlices.find((s) => s.key === activeSlice) ?? BASE_SLICES[0];
  const emptyText = buildEmptyText(sliceDef.key, sliceDef.emptyText, taskType, requesterUserId, targetNodeId, requesterNodeId);

  return (
    <>
      <QuickViews activeSlice={activeSlice} taskType={taskType} requesterUserId={requesterUserId} targetNodeId={targetNodeId} requesterNodeId={requesterNodeId} />
      <SliceTabs activeSlice={activeSlice} taskType={taskType} requesterUserId={requesterUserId} targetNodeId={targetNodeId} requesterNodeId={requesterNodeId} />
      <FilterBar activeSlice={activeSlice} taskType={taskType} requesterUserId={requesterUserId} targetNodeId={targetNodeId} requesterNodeId={requesterNodeId} />

      {total === 0 ? (
        <div
          style={{
            padding: "3rem 2rem",
            textAlign: "center",
            border: "1px dashed var(--border)",
            borderRadius: "8px",
            color: "var(--muted)",
            fontSize: "0.875rem",
          }}
        >
          {emptyText}
          {activeSlice === "all" && (
            <>
              <br />
              <a
                href="/tasks/new"
                style={{
                  display: "inline-block",
                  marginTop: "1.5rem",
                  padding: "0.5rem 1.25rem",
                  background: "var(--foreground)",
                  color: "var(--background, #fff)",
                  borderRadius: "6px",
                  textDecoration: "none",
                  fontWeight: 600,
                }}
              >
                Submit first task
              </a>
            </>
          )}
        </div>
      ) : (
        <>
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
                    fontSize: "0.75rem",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                    color: "var(--muted)",
                  }}
                >
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Task</th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Status</th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Attempts</th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Target Node</th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Artifacts</th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Created</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((task) => {
                  const isExpanded = expandedIds.has(task.task_id);
                  return (
                    <React.Fragment key={task.task_id}>
                      <TaskRow
                        task={task}
                        activeSlice={activeSlice}
                        requesterUserId={requesterUserId}
                        targetNodeId={targetNodeId}
                        requesterNodeId={requesterNodeId}
                        isExpanded={isExpanded}
                        onToggle={() => toggleExpanded(task.task_id)}
                        returnTo={returnTo}
                      />
                      {isExpanded && (
                        <TaskDetailRow task={task} colSpan={6} />
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Footer: count summary + pagination */}
          <div
            style={{
              marginTop: "0.75rem",
              fontSize: "0.75rem",
              color: "var(--muted)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <span>
              Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total} task{total !== 1 ? "s" : ""}
              {activeSlice !== "all" && ` (${sliceDef.label})`}
            </span>
          </div>

          <Paginator
            page={page}
            total={total}
            pageSize={pageSize}
            activeSlice={activeSlice}
            taskType={taskType}
            requesterUserId={requesterUserId}
            targetNodeId={targetNodeId}
            requesterNodeId={requesterNodeId}
          />
        </>
      )}
    </>
  );
}
