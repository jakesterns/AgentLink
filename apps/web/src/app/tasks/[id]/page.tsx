/**
 * AgentLink Dashboard — /tasks/[id] task detail page (M38/M39/M40/M41/M42)
 *
 * Dedicated single-task inspection page reachable from `/tasks` via the
 * "View ↗" link in each task row.  Provides deeper context than the inline
 * M37 row expansion while keeping the list view fast and scannable.
 *
 * Shows full task metadata, current status, payload, and artifacts (M13).
 * React Server Component — data fetched at render time.
 *
 * Return context (M39):
 *  - Reads an optional `return_to` query param (set by TasksClient's "View ↗" link).
 *  - Validated by parseReturnTo() — only safe /tasks list URLs are accepted.
 *  - Used for all "← Back to Tasks" links so the operator returns to the exact
 *    list view they came from (preserving slice, filters, page).
 *
 * Live refresh (M39):
 *  - Renders <TaskRefresh> for non-terminal tasks; it polls router.refresh()
 *    every 8 s so status / artifacts update without a full navigation.
 *
 * Artifact display (M13/M15):
 *  - Calls GET /tasks/{id}/artifacts for full artifact objects.
 *  - Each artifact rendered by ArtifactCard (client component) which provides:
 *      storage_mode badge, human-readable size, mime_type, producer, timestamps,
 *      inline payload truncation (1 KB preview, expand/copy), and View/Download
 *      links for file-backed artifacts with correct Content-Type headers.
 *  - Falls back to ArtifactRef metadata from the task if the artifacts fetch fails.
 */

import Link from "next/link";
import type { Artifact, ArtifactRef, Task } from "@agentlink/protocol";
import { fetchTask, fetchTaskArtifacts } from "../../../lib/api";
import { parseReturnTo, isActiveTask } from "../../../lib/taskUrl";
import { getTaskTimeline, TIMELINE_KIND_COLOR } from "../../../lib/taskTimeline";
import { getBudgetHintEntries } from "../../../lib/taskRouting";
import { getRelatedNodes } from "../../../lib/taskRelated";
import TaskActions from "./TaskActions";
import TaskRefresh from "./TaskRefresh";
import ArtifactCard from "./ArtifactCard";
import PayloadSection from "./PayloadSection";

// ── Helpers ───────────────────────────────────────────────────────────────────

function statusColor(status: string): string {
  switch (status) {
    case "pending":          return "#3b82f6";
    case "pending_approval": return "#a855f7";
    case "executing":        return "#f59e0b";
    case "completed":        return "#22c55e";
    case "failed":           return "#ef4444";
    case "cancel_requested": return "#fb923c";
    case "cancelled":        return "#6b7280";
    case "denied":           return "#f97316";
    default:                 return "#6b7280";
  }
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString();
}

// ── Sub-components ────────────────────────────────────────────────────────────

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        padding: "0.5rem 0",
        borderBottom: "1px solid var(--border)",
        fontSize: "0.875rem",
      }}
    >
      <span style={{ width: "160px", color: "var(--muted)", flexShrink: 0 }}>{label}</span>
      <span style={{ color: "var(--foreground)" }}>{value}</span>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ return_to?: string }>;
}

export default async function TaskDetailPage({ params, searchParams }: Props) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  // M39: validate return_to — falls back to /tasks for missing/invalid values.
  const backHref = parseReturnTo(sp.return_to);

  let task: Task | null = null;
  let fullArtifacts: Artifact[] | null = null;
  let error: string | null = null;

  try {
    task = await fetchTask(id);
  } catch (err) {
    error = err instanceof Error ? err.message : "Unknown error";
  }

  // Fetch full artifacts (inline payloads + file URIs) if task loaded (M13).
  // Errors are silently swallowed — the artifacts section falls back to
  // ArtifactRef metadata from the task detail response.
  if (task) {
    try {
      fullArtifacts = await fetchTaskArtifacts(id);
    } catch {
      fullArtifacts = null;
    }
  }

  if (error) {
    return (
      <main style={{ maxWidth: "800px", margin: "0 auto", padding: "2rem" }}>
        <Link href={backHref} style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>← Back to Tasks</Link>
        <div
          style={{
            marginTop: "1.5rem",
            padding: "1.5rem",
            border: "1px solid #f87171",
            borderRadius: "8px",
            background: "#fef2f2",
            color: "#b91c1c",
            fontSize: "0.875rem",
          }}
        >
          <strong>Could not load task</strong>
          <p style={{ marginTop: "0.25rem", color: "#7f1d1d" }}>{error}</p>
        </div>
      </main>
    );
  }

  if (!task) {
    return (
      <main style={{ maxWidth: "800px", margin: "0 auto", padding: "2rem" }}>
        <Link href={backHref} style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>← Back to Tasks</Link>
        <p style={{ marginTop: "2rem", color: "var(--muted)" }}>Task <code>{id}</code> was not found.</p>
      </main>
    );
  }

  const color = statusColor(task.status);
  const timeline = getTaskTimeline(task);
  const routingHints = getBudgetHintEntries(task.budget_hints);

  // M43: collect executor node IDs from fetched artifacts (filter "unknown" fallback).
  const executorNodeIds = (fullArtifacts ?? [])
    .map((a) => a.produced_by_node_id)
    .filter((id): id is string => !!id && id !== "unknown");
  const relatedNodes = getRelatedNodes({
    requesterNodeId: task.requester_node_id,
    targetNodeId: task.target_node_id,
    executorNodeIds,
  });

  return (
    <main style={{ maxWidth: "800px", margin: "0 auto", padding: "2rem" }}>
      {/* Header */}
      <div style={{ marginBottom: "2rem" }}>
        <Link href={backHref} style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
          ← Back to Tasks
        </Link>
        <h1
          style={{
            fontSize: "1.5rem",
            fontWeight: 700,
            marginTop: "0.75rem",
            display: "flex",
            alignItems: "center",
            gap: "0.75rem",
          }}
        >
          <span
            style={{
              display: "inline-block",
              width: "10px",
              height: "10px",
              borderRadius: "50%",
              backgroundColor: color,
            }}
          />
          {task.task_type}
        </h1>
        <p style={{ color: "var(--muted)", fontSize: "0.875rem", marginTop: "0.25rem", fontFamily: "monospace" }}>
          {task.task_id}
        </p>
      </div>

      {/* Cancellation Requested Banner (M10) */}
      {task.status === "cancel_requested" && (
        <div
          style={{
            marginBottom: "1.5rem",
            padding: "0.875rem 1rem",
            border: "1px solid #fed7aa",
            borderRadius: "8px",
            background: "#fff7ed",
            display: "flex",
            alignItems: "center",
            gap: "0.75rem",
            fontSize: "0.875rem",
            color: "#c2410c",
          }}
        >
          <span style={{ fontSize: "1.1rem" }}>⏳</span>
          <div>
            <strong>Cancellation Requested</strong>
            <div style={{ color: "#9a3412", fontSize: "0.8125rem", marginTop: "0.125rem" }}>
              The node has been notified. It will stop execution cooperatively and submit a cancelled result.
            </div>
          </div>
        </div>
      )}

      {/* M18 — Retry exhausted banner */}
      {task.status === "failed" && task.last_failure_class === "transient" && (task.attempt_count ?? 0) > 1 && (
        <div
          style={{
            marginBottom: "1.5rem",
            padding: "0.875rem 1rem",
            border: "1px solid #fca5a5",
            borderRadius: "8px",
            background: "#fef2f2",
            display: "flex",
            alignItems: "center",
            gap: "0.75rem",
            fontSize: "0.875rem",
            color: "#b91c1c",
          }}
        >
          <span style={{ fontSize: "1.1rem" }}>↩</span>
          <div>
            <strong>Retry Exhausted</strong>
            <div style={{ color: "#7f1d1d", fontSize: "0.8125rem", marginTop: "0.125rem" }}>
              This task failed after {task.attempt_count} attempt{(task.attempt_count ?? 0) !== 1 ? "s" : ""} with a
              transient error. All {task.max_attempts} allowed attempt{(task.max_attempts ?? 0) !== 1 ? "s" : ""} have been used.
            </div>
          </div>
        </div>
      )}

      {/* M18/M19/M23/M25 — Pending retry banner (task has been requeued at least once) */}
      {task.status === "pending" && (task.attempt_count ?? 0) > 0 && (
        <div
          style={{
            marginBottom: "1.5rem",
            padding: "0.875rem 1rem",
            border: task.retry_origin === "manual" ? "1px solid #a5b4fc" : "1px solid #bfdbfe",
            borderRadius: "8px",
            background: task.retry_origin === "manual" ? "#eef2ff" : "#eff6ff",
            display: "flex",
            alignItems: "center",
            gap: "0.75rem",
            fontSize: "0.875rem",
            color: task.retry_origin === "manual" ? "#4338ca" : "#1d4ed8",
          }}
        >
          <span style={{ fontSize: "1.1rem" }}>↩</span>
          <div>
            {/* M25: use retry_origin when available; fall back to last_failure_class for pre-M25 tasks */}
            <strong>
              {(task.retry_origin ?? (task.last_failure_class === "transient" ? "automatic" : "manual")) === "automatic"
                ? "Awaiting Retry"
                : "Manually Requeued"}
            </strong>
            <div style={{ fontSize: "0.8125rem", marginTop: "0.125rem" }}>
              {(task.retry_origin ?? (task.last_failure_class === "transient" ? "automatic" : "manual")) === "automatic"
                ? <>Attempt {(task.attempt_count ?? 0) + 1} of {task.max_attempts} scheduled after a transient failure.</>
                : <>An operator requeued this task for attempt {(task.attempt_count ?? 0) + 1}.</>
              }
              {task.retry_after && (
                <> Eligible at {formatDate(task.retry_after)}.</>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Status + Meta */}
      <div style={{ marginBottom: "2rem" }}>
        <h2 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "0.75rem" }}>Task Info</h2>
        <div style={{ border: "1px solid var(--border)", borderRadius: "8px", padding: "0 1rem" }}>
          <InfoRow
            label="Status"
            value={<span style={{ color, fontWeight: 600 }}>{task.status}</span>}
          />
          <InfoRow label="Priority" value={String(task.priority)} />
          <InfoRow label="Privacy" value={task.privacy_class} />
          <InfoRow
            label="Target Node"
            value={
              task.target_node_id
                ? <Link href={`/nodes/${task.target_node_id}`} style={{ fontFamily: "monospace", fontSize: "0.8125rem" }}>
                    {task.target_node_id}
                  </Link>
                : "—"
            }
          />
          <InfoRow label="Target Agent" value={task.target_agent_id ?? "—"} />
          {/* M43: requester_node_id was absent from the page before this milestone */}
          <InfoRow
            label="Requester Node"
            value={
              <Link href={`/nodes/${task.requester_node_id}`} style={{ fontFamily: "monospace", fontSize: "0.8125rem" }}>
                {task.requester_node_id}
              </Link>
            }
          />
          <InfoRow label="Requester" value={task.requester_user_id} />
          <InfoRow label="Created" value={formatDate(task.created_at as string)} />
          <InfoRow label="Updated" value={formatDate(task.updated_at as string)} />
          {task.deadline && <InfoRow label="Deadline" value={formatDate(task.deadline as string)} />}
          {/* M18 retry metadata — shown when max_attempts > 1 or any attempt has been made */}
          {((task.max_attempts ?? 1) > 1 || (task.attempt_count ?? 0) > 0) && (
            <>
              <InfoRow
                label="Attempts"
                value={`${task.attempt_count ?? 0} / ${task.max_attempts ?? 1}`}
              />
              {task.last_failure_class && (
                <InfoRow
                  label="Failure Class"
                  value={
                    <span
                      style={{
                        color: task.last_failure_class === "transient" ? "#d97706" : "#ef4444",
                        fontWeight: 500,
                      }}
                    >
                      {task.last_failure_class}
                    </span>
                  }
                />
              )}
              {/* M19 — show scheduled retry time when task is pending with backoff window */}
              {task.retry_after && task.status === "pending" && (
                <InfoRow
                  label="Retry After"
                  value={
                    <span style={{ color: "#1d4ed8", fontFamily: "monospace", fontSize: "0.8125rem" }}>
                      {formatDate(task.retry_after)}
                    </span>
                  }
                />
              )}
            </>
          )}
          {/* M25 — requeue provenance */}
          {task.retry_origin && (
            <InfoRow
              label="Requeue Origin"
              value={
                <span
                  style={{
                    fontWeight: 500,
                    color: task.retry_origin === "manual" ? "#4338ca" : "#1d4ed8",
                  }}
                >
                  {task.retry_origin === "manual" ? "manual (operator)" : "automatic (system)"}
                </span>
              }
            />
          )}
          {/* M24 — operator note from last manual retry or cancellation */}
          {task.operator_note && (
            <InfoRow
              label="Operator Note"
              value={<span style={{ fontStyle: "italic", color: "var(--muted)" }}>{task.operator_note}</span>}
            />
          )}
        </div>
      </div>

      {/* Routing Hints (M42) — shown only when budget_hints has at least one non-null entry */}
      {routingHints.length > 0 && (
        <div style={{ marginBottom: "2rem" }}>
          <h2 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "0.75rem" }}>Routing Hints</h2>
          <div style={{ border: "1px solid var(--border)", borderRadius: "8px", padding: "0 1rem" }}>
            {routingHints.map(({ key, label, value }) => (
              <InfoRow key={key} label={label} value={value} />
            ))}
          </div>
        </div>
      )}

      {/* Related Nodes (M43) — consolidated routing/execution node relationship view.
           Always shown: at minimum shows the Requester node.  The section makes the
           distinction between Requester / Target / Executor explicit at a glance.
           Nodes that play multiple roles (e.g. target === executor) appear once with
           all role chips listed together. */}
      {relatedNodes.length > 0 && (
        <div style={{ marginBottom: "2rem" }}>
          <h2 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "0.75rem" }}>Related Nodes</h2>
          <div
            style={{
              border: "1px solid var(--border)",
              borderRadius: "8px",
              padding: "0.75rem 1rem",
              display: "flex",
              flexDirection: "column",
              gap: "0.5rem",
            }}
          >
            {relatedNodes.map(({ nodeId, roles }) => (
              <div
                key={nodeId}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                  flexWrap: "wrap",
                  fontSize: "0.875rem",
                }}
              >
                {/* Role chips */}
                {roles.map((role) => (
                  <span
                    key={role}
                    style={{
                      display: "inline-block",
                      padding: "0.1rem 0.45rem",
                      fontSize: "0.7rem",
                      fontWeight: 600,
                      borderRadius: "3px",
                      background:
                        role === "Requester" ? "#dbeafe" :
                        role === "Target"    ? "#ede9fe" :
                                               "#dcfce7",
                      color:
                        role === "Requester" ? "#1d4ed8" :
                        role === "Target"    ? "#6d28d9" :
                                               "#15803d",
                    }}
                  >
                    {role}
                  </span>
                ))}
                {/* Node ID link */}
                <Link
                  href={`/nodes/${nodeId}`}
                  style={{
                    fontFamily: "monospace",
                    fontSize: "0.8125rem",
                    color: "#3b82f6",
                    textDecoration: "none",
                  }}
                >
                  {nodeId}
                </Link>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Timeline (M40) */}
      <div style={{ marginBottom: "2rem" }}>
        <h2 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "0.75rem" }}>Timeline</h2>
        <div style={{ position: "relative", paddingLeft: "1.625rem" }}>
          {/* Vertical connecting line between dots */}
          {timeline.length > 1 && (
            <div
              style={{
                position: "absolute",
                left: "5px",
                top: "8px",
                bottom: "8px",
                width: "1px",
                background: "var(--border)",
              }}
            />
          )}
          {timeline.map((entry, i) => (
            <div
              key={i}
              style={{
                position: "relative",
                paddingBottom: i < timeline.length - 1 ? "1.25rem" : 0,
              }}
            >
              {/* Dot */}
              <div
                style={{
                  position: "absolute",
                  left: "-1.625rem",
                  top: "3px",
                  width: "11px",
                  height: "11px",
                  borderRadius: "50%",
                  backgroundColor: TIMELINE_KIND_COLOR[entry.kind],
                  border: entry.isCurrent ? "2px solid var(--background, #ffffff)" : "none",
                  outline: entry.isCurrent ? `2px solid ${TIMELINE_KIND_COLOR[entry.kind]}` : "none",
                  outlineOffset: "1px",
                  boxSizing: "border-box",
                }}
              />
              {/* Label + timestamp */}
              <div style={{ display: "flex", alignItems: "baseline", gap: "0.5rem", flexWrap: "wrap" }}>
                <span
                  style={{
                    fontSize: "0.875rem",
                    fontWeight: entry.isCurrent ? 600 : 400,
                    color: entry.isCurrent ? "var(--foreground)" : "var(--muted)",
                  }}
                >
                  {entry.label}
                </span>
                {entry.timestamp && (
                  <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>
                    {formatDate(entry.timestamp)}
                  </span>
                )}
              </div>
              {/* Optional detail line */}
              {entry.detail && (
                <div style={{ fontSize: "0.8125rem", color: "var(--muted)", marginTop: "0.125rem" }}>
                  {entry.detail}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Cancel / Retry Actions (M10/M23) */}
      <TaskActions taskId={task.task_id} status={task.status} />

      {/* M39: live refresh for non-terminal tasks */}
      {isActiveTask(task.status) && <TaskRefresh status={task.status} />}

      {/* Payload (M41: bounded instruction preview + compact context display) */}
      <div style={{ marginBottom: "2rem" }}>
        <h2 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "0.75rem" }}>Payload</h2>
        <PayloadSection payload={task.payload} />
      </div>

      {/* Policy Decision — shown for denied tasks and any task with a policy decision */}
      {task.policy_decision && task.status === "denied" && (
        <div style={{ marginBottom: "2rem" }}>
          <h2 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "0.75rem", color: "#f97316" }}>
            Policy Decision
          </h2>
          <div
            style={{
              border: "1px solid #fed7aa",
              borderRadius: "8px",
              padding: "1rem",
              background: "#fff7ed",
            }}
          >
            {task.policy_decision.deny_code && (
              <div style={{ fontSize: "0.8125rem", fontFamily: "monospace", fontWeight: 700, color: "#c2410c", marginBottom: "0.5rem" }}>
                {task.policy_decision.deny_code}
              </div>
            )}
            <div style={{ fontSize: "0.875rem", color: "#7c2d12" }}>
              {task.policy_decision.reason}
            </div>
            <div style={{ fontSize: "0.75rem", color: "#9a3412", marginTop: "0.5rem" }}>
              Policy: <span style={{ fontFamily: "monospace" }}>{task.policy_decision.policy_id}</span>
              {task.policy_decision.rule_id && (
                <> · Rule: <span style={{ fontFamily: "monospace" }}>{task.policy_decision.rule_id}</span></>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Error */}
      {task.error && (
        <div style={{ marginBottom: "2rem" }}>
          <h2 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "0.75rem", color: "#ef4444" }}>
            Error
          </h2>
          <div
            style={{
              border: "1px solid #fca5a5",
              borderRadius: "8px",
              padding: "1rem",
              background: "#fef2f2",
            }}
          >
            <div style={{ fontSize: "0.875rem", fontWeight: 600, color: "#b91c1c" }}>
              {task.error.code ?? "ERROR"}
            </div>
            <div style={{ fontSize: "0.875rem", color: "#7f1d1d", marginTop: "0.25rem" }}>
              {task.error.message}
            </div>
          </div>
        </div>
      )}

      {/* Artifacts (M13/M15) */}
      <div>
        <h2 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "0.75rem" }}>
          Artifacts
          {task.artifacts.length > 0 && (
            <span
              style={{
                marginLeft: "0.5rem",
                fontSize: "0.75rem",
                padding: "0.1rem 0.5rem",
                background: "var(--border)",
                borderRadius: "999px",
                color: "var(--muted)",
              }}
            >
              {task.artifacts.length}
            </span>
          )}
        </h2>
        {task.artifacts.length === 0 ? (
          <div
            style={{
              padding: "2rem",
              textAlign: "center",
              border: "1px dashed var(--border)",
              borderRadius: "8px",
              color: "var(--muted)",
              fontSize: "0.875rem",
            }}
          >
            {/* M41: status-aware empty state */}
            {task.status === "completed"
              ? "No artifacts were produced by this task."
              : task.status === "failed" || task.status === "cancelled" || task.status === "denied"
              ? `Task ended as ${task.status} — no artifacts were recorded.`
              : "Artifacts will appear here once the task completes."}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
            {task.artifacts.map((ref: ArtifactRef) => {
              // Prefer full Artifact (with payload/uri/storage_mode) from the
              // dedicated artifacts fetch; fall back to a minimal Artifact built
              // from the ArtifactRef if the fetch failed or is unavailable.
              const full: Artifact | undefined = fullArtifacts?.find(
                (a) => a.artifact_id === ref.artifact_id
              );
              const artifact: Artifact = full ?? {
                artifact_id: ref.artifact_id,
                task_id: ref.task_id,
                produced_by_node_id: "unknown",
                artifact_type: ref.artifact_type,
                label: ref.label,
                size_bytes: ref.size_bytes,
                privacy_class: ref.privacy_class,
                created_at: ref.created_at,
              };

              return <ArtifactCard key={ref.artifact_id} artifact={artifact} />;
            })}
          </div>
        )}
      </div>
    </main>
  );
}
