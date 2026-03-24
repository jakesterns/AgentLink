"use client";

/**
 * AgentLink Dashboard — /approvals
 *
 * Approval queue: lists tasks in pending_approval status and lets
 * an operator approve, reject, or cancel each one.
 *
 * Client component — needs useState/useEffect for live mutations.
 *
 * Operator auth (M7):
 *  - Requires a session JWT from POST /operator/login.
 *  - If no session token is present, shows a login prompt.
 *  - The session is stored in sessionStorage via useOperatorSession().
 *
 * Flow:
 *  1. Check for operator session; redirect to /operator/login if absent.
 *  2. Fetch GET /tasks/pending-approval with session Bearer token on mount.
 *  3. Operator clicks Approve → POST /tasks/{id}/approve (with session token).
 *  4. Operator clicks Reject  → POST /tasks/{id}/reject  (with session token).
 *  5. Operator clicks Cancel  → POST /tasks/{id}/cancel  (with session token).
 *  6. After action, task is removed from the local list optimistically.
 *
 * TODO (Phase 8):
 *  - Auto-refresh the list while it's open.
 *  - Add a reason text input before confirming reject.
 *  - Replace shared API key with per-operator stored credentials.
 */

import { useState, useEffect } from "react";
import type { Task } from "@agentlink/protocol";
import { approveTask, rejectTask, cancelTask, fetchPendingApprovalTasks } from "../../lib/api";
import { useOperatorSession } from "../../hooks/useOperatorSession";

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatRelativeTime(iso: string): string {
  const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

// ── Row component ─────────────────────────────────────────────────────────────

function ApprovalRow({
  task,
  sessionToken,
  onActioned,
}: {
  task: Task;
  sessionToken: string;
  onActioned: (taskId: string) => void;
}) {
  const [busy, setBusy] = useState<"approving" | "rejecting" | "cancelling" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleApprove() {
    setBusy("approving");
    setError(null);
    try {
      await approveTask(task.task_id, undefined, sessionToken);
      onActioned(task.task_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Approval failed");
      setBusy(null);
    }
  }

  async function handleReject() {
    setBusy("rejecting");
    setError(null);
    try {
      await rejectTask(task.task_id, undefined, sessionToken);
      onActioned(task.task_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rejection failed");
      setBusy(null);
    }
  }

  async function handleCancel() {
    setBusy("cancelling");
    setError(null);
    try {
      await cancelTask(task.task_id, undefined, sessionToken);
      onActioned(task.task_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cancellation failed");
      setBusy(null);
    }
  }

  const policyReason = task.policy_decision?.reason;

  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: "8px",
        padding: "1rem 1.25rem",
        display: "flex",
        flexDirection: "column",
        gap: "0.5rem",
      }}
    >
      {/* Header row */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "1rem" }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: "0.9375rem" }}>
            <a
              href={`/tasks/${task.task_id}`}
              style={{ color: "var(--foreground)", textDecoration: "none" }}
            >
              {task.task_type}
            </a>
          </div>
          <div style={{ fontSize: "0.75rem", color: "var(--muted)", fontFamily: "monospace", marginTop: "0.15rem" }}>
            {task.task_id}
          </div>
        </div>
        <div style={{ fontSize: "0.8125rem", color: "var(--muted)", textAlign: "right", flexShrink: 0 }}>
          <div>Priority {task.priority}</div>
          <div>{formatRelativeTime(task.created_at as string)}</div>
        </div>
      </div>

      {/* Instruction preview */}
      {task.payload.instruction && (
        <div
          style={{
            fontSize: "0.875rem",
            color: "var(--muted)",
            padding: "0.5rem 0.75rem",
            background: "var(--code-bg, #f9fafb)",
            borderRadius: "6px",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            maxHeight: "80px",
            overflow: "hidden",
          }}
        >
          {task.payload.instruction.slice(0, 200)}
          {task.payload.instruction.length > 200 ? "…" : ""}
        </div>
      )}

      {/* Policy reason */}
      {policyReason && (
        <div style={{ fontSize: "0.8125rem", color: "#92400e", background: "#fef3c7", padding: "0.4rem 0.75rem", borderRadius: "6px" }}>
          {policyReason}
        </div>
      )}

      {/* Target */}
      <div style={{ fontSize: "0.8125rem", color: "var(--muted)" }}>
        Agent: <span style={{ fontFamily: "monospace" }}>{task.target_agent_id ?? "—"}</span>
        {" · "}
        Node: <span style={{ fontFamily: "monospace" }}>{task.target_node_id ?? "—"}</span>
      </div>

      {/* Error feedback */}
      {error && (
        <div style={{ fontSize: "0.8125rem", color: "#b91c1c", background: "#fef2f2", padding: "0.4rem 0.75rem", borderRadius: "6px" }}>
          {error}
        </div>
      )}

      {/* Actions */}
      <div style={{ display: "flex", gap: "0.75rem", marginTop: "0.25rem", flexWrap: "wrap" }}>
        <button
          onClick={() => { void handleApprove(); }}
          disabled={busy !== null}
          style={{
            padding: "0.4rem 1rem",
            background: busy === "approving" ? "var(--muted)" : "#16a34a",
            color: "#fff",
            border: "none",
            borderRadius: "6px",
            fontSize: "0.875rem",
            fontWeight: 600,
            cursor: busy !== null ? "not-allowed" : "pointer",
          }}
        >
          {busy === "approving" ? "Approving…" : "Approve"}
        </button>
        <button
          onClick={() => { void handleReject(); }}
          disabled={busy !== null}
          style={{
            padding: "0.4rem 1rem",
            background: busy === "rejecting" ? "var(--muted)" : "#dc2626",
            color: "#fff",
            border: "none",
            borderRadius: "6px",
            fontSize: "0.875rem",
            fontWeight: 600,
            cursor: busy !== null ? "not-allowed" : "pointer",
          }}
        >
          {busy === "rejecting" ? "Rejecting…" : "Reject"}
        </button>
        <button
          onClick={() => { void handleCancel(); }}
          disabled={busy !== null}
          style={{
            padding: "0.4rem 1rem",
            background: busy === "cancelling" ? "var(--muted)" : "#6b7280",
            color: "#fff",
            border: "none",
            borderRadius: "6px",
            fontSize: "0.875rem",
            fontWeight: 600,
            cursor: busy !== null ? "not-allowed" : "pointer",
          }}
        >
          {busy === "cancelling" ? "Cancelling…" : "Cancel"}
        </button>
      </div>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function ApprovalsPage() {
  const { token, operatorId, isLoggedIn, logout } = useOperatorSession();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isLoggedIn || !token) return;
    setLoading(true);
    void (async () => {
      try {
        const data = await fetchPendingApprovalTasks(token);
        setTasks(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load approval queue");
      } finally {
        setLoading(false);
      }
    })();
  }, [isLoggedIn, token]);

  function handleActioned(taskId: string) {
    setTasks((prev) => prev.filter((t) => t.task_id !== taskId));
  }

  // ── Not logged in ──────────────────────────────────────────────────────────

  if (!isLoggedIn) {
    return (
      <main style={{ maxWidth: "760px", margin: "0 auto", padding: "2rem" }}>
        <a href="/" style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
          ← Dashboard
        </a>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700, marginTop: "0.5rem" }}>Approval Queue</h1>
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
            Operator authentication required to view the approval queue.
          </p>
          <a
            href="/operator/login?from=/approvals"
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

  // ── Logged in ──────────────────────────────────────────────────────────────

  return (
    <main style={{ maxWidth: "760px", margin: "0 auto", padding: "2rem" }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "1.5rem" }}>
        <div>
          <a href="/" style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
            ← Dashboard
          </a>
          <h1 style={{ fontSize: "1.5rem", fontWeight: 700, marginTop: "0.5rem" }}>Approval Queue</h1>
          <p style={{ fontSize: "0.875rem", color: "var(--muted)", marginTop: "0.25rem" }}>
            Tasks routed to agents that require human approval before execution.
          </p>
        </div>
        {!loading && !error && (
          <div
            style={{
              padding: "0.25rem 0.75rem",
              background: tasks.length > 0 ? "#fef3c7" : "var(--border)",
              color: tasks.length > 0 ? "#92400e" : "var(--muted)",
              borderRadius: "999px",
              fontSize: "0.875rem",
              fontWeight: 600,
            }}
          >
            {tasks.length} pending
          </div>
        )}
      </div>

      {/* Session bar */}
      <div
        style={{
          padding: "0.6rem 1rem",
          border: "1px solid #86efac",
          borderRadius: "8px",
          background: "#f0fdf4",
          marginBottom: "1.5rem",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.75rem",
          fontSize: "0.875rem",
        }}
      >
        <span>
          <span style={{ color: "#16a34a", fontWeight: 600 }}>✓ Logged in</span>
          {" as "}
          <span style={{ fontFamily: "monospace" }}>{operatorId}</span>
        </span>
        <button
          onClick={logout}
          style={{
            padding: "0.25rem 0.75rem",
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
      {!loading && !error && tasks.length === 0 && (
        <div
          style={{
            padding: "3rem 2rem",
            textAlign: "center",
            border: "1px dashed var(--border)",
            borderRadius: "8px",
            color: "var(--muted)",
          }}
        >
          <p style={{ fontSize: "1.125rem", marginBottom: "0.5rem" }}>No tasks awaiting approval</p>
          <p style={{ fontSize: "0.875rem" }}>
            When a task is routed to an agent with <code>requires_approval: true</code>,
            it will appear here.
          </p>
        </div>
      )}

      {/* Queue */}
      {!loading && tasks.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
          {tasks.map((task) => (
            <ApprovalRow
              key={task.task_id}
              task={task}
              sessionToken={token!}
              onActioned={handleActioned}
            />
          ))}
        </div>
      )}
    </main>
  );
}
