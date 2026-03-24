"use client";

/**
 * TaskActions — client component for task detail action buttons (M10/M23/M24).
 *
 * Actions:
 *  Cancel (M10) — available for pending, pending_approval, executing tasks
 *  Retry  (M23) — available for failed tasks only
 *
 * Both actions require an operator session JWT (POST /operator/login) and
 * accept an optional note (M24). The note is stored in audit metadata and
 * in the task's operator_note field for display on the task detail page.
 *
 * If not authenticated, a sign-in prompt is shown instead of action buttons.
 */

import { useState } from "react";
import { cancelTask, retryTask } from "../../../lib/api";
import { useOperatorSession } from "../../../hooks/useOperatorSession";

interface Props {
  taskId: string;
  status: string;
}

const CANCELLABLE_STATUSES = new Set(["pending", "pending_approval", "executing"]);

export default function TaskActions({ taskId, status }: Props) {
  const { token, isLoggedIn: isAuthenticated } = useOperatorSession();

  const [note, setNote] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [actionDone, setActionDone] = useState<"cancelled" | "retried" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const NOTE_MAX = 1000;
  const noteOver = note.length > NOTE_MAX;

  const showCancel = CANCELLABLE_STATUSES.has(status);
  const showRetry = status === "failed";

  // Neither button applies to this status — render nothing
  if (!showCancel && !showRetry) return null;

  async function handleCancel() {
    if (noteOver) return;
    setCancelling(true);
    setError(null);
    try {
      await cancelTask(taskId, note.trim() || undefined, token ?? undefined);
      setActionDone("cancelled");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cancellation failed");
    } finally {
      setCancelling(false);
    }
  }

  async function handleRetry() {
    if (noteOver) return;
    setRetrying(true);
    setError(null);
    try {
      await retryTask(taskId, note.trim() || undefined, token ?? undefined);
      setActionDone("retried");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Retry failed");
    } finally {
      setRetrying(false);
    }
  }

  if (actionDone === "cancelled") {
    return (
      <div
        style={{
          marginTop: "1.5rem",
          padding: "0.75rem 1rem",
          border: "1px solid #d1d5db",
          borderRadius: "8px",
          background: "#f9fafb",
          fontSize: "0.875rem",
          color: "#6b7280",
        }}
      >
        Cancellation requested. Refresh the page to see the updated status.
      </div>
    );
  }

  if (actionDone === "retried") {
    return (
      <div
        style={{
          marginTop: "1.5rem",
          padding: "0.75rem 1rem",
          border: "1px solid #bbf7d0",
          borderRadius: "8px",
          background: "#f0fdf4",
          fontSize: "0.875rem",
          color: "#15803d",
        }}
      >
        Task requeued. Refresh the page to see the updated status.
      </div>
    );
  }

  // If the action requires auth and we're not authenticated, show a prompt
  if (!isAuthenticated) {
    return (
      <div
        style={{
          marginTop: "1.5rem",
          padding: "0.75rem 1rem",
          border: "1px solid var(--border)",
          borderRadius: "8px",
          background: "#f9fafb",
          fontSize: "0.8125rem",
          color: "var(--muted)",
        }}
      >
        <a href="/operator/login" style={{ color: "#3b82f6" }}>
          Sign in as operator
        </a>{" "}
        to {showRetry && showCancel ? "retry or cancel" : showRetry ? "retry" : "cancel"} this task.
      </div>
    );
  }

  const busy = cancelling || retrying || noteOver;

  return (
    <div style={{ marginTop: "1.5rem" }}>
      {/* Optional note input — shown for authenticated operators */}
      <div style={{ marginBottom: "0.75rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: "0.3rem" }}>
          <label
            style={{
              fontSize: "0.75rem",
              color: "var(--muted)",
            }}
          >
            Note (optional)
          </label>
          <span
            style={{
              fontSize: "0.75rem",
              color: noteOver ? "#b91c1c" : "var(--muted)",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {note.length} / {NOTE_MAX}
          </span>
        </div>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          disabled={busy}
          placeholder="Reason for this action…"
          rows={2}
          style={{
            width: "100%",
            padding: "0.4rem 0.5rem",
            fontSize: "0.8125rem",
            border: `1px solid ${noteOver ? "#f87171" : "var(--border)"}`,
            borderRadius: "6px",
            resize: "vertical",
            background: busy ? "#f9fafb" : "#fff",
            color: "var(--foreground)",
            boxSizing: "border-box",
          }}
        />
        {noteOver && (
          <span style={{ fontSize: "0.75rem", color: "#b91c1c", display: "block", marginTop: "0.2rem" }}>
            Note exceeds {NOTE_MAX} characters.
          </span>
        )}
      </div>

      {/* Error display */}
      {error && (
        <div
          style={{
            marginBottom: "0.75rem",
            padding: "0.4rem 0.75rem",
            background: "#fef2f2",
            border: "1px solid #fca5a5",
            borderRadius: "6px",
            fontSize: "0.8125rem",
            color: "#b91c1c",
          }}
        >
          {error}
        </div>
      )}

      {/* Action buttons */}
      <div style={{ display: "flex", gap: "0.75rem" }}>
        {/* Retry button — failed tasks only */}
        {showRetry && (
          <button
            onClick={handleRetry}
            disabled={busy}
            style={{
              padding: "0.5rem 1rem",
              fontSize: "0.875rem",
              fontWeight: 600,
              background: busy ? "#f9fafb" : "#fff",
              color: busy ? "#9ca3af" : "#16a34a",
              border: "1px solid",
              borderColor: busy ? "#e5e7eb" : "#86efac",
              borderRadius: "6px",
              cursor: busy ? "not-allowed" : "pointer",
            }}
          >
            {retrying ? "Retrying…" : "Retry Task"}
          </button>
        )}

        {/* Cancel button — pending/pending_approval/executing tasks */}
        {showCancel && (
          <button
            onClick={handleCancel}
            disabled={busy}
            style={{
              padding: "0.5rem 1rem",
              fontSize: "0.875rem",
              fontWeight: 600,
              background: busy ? "#f9fafb" : "#fff",
              color: busy ? "#9ca3af" : "#ef4444",
              border: "1px solid",
              borderColor: busy ? "#e5e7eb" : "#fca5a5",
              borderRadius: "6px",
              cursor: busy ? "not-allowed" : "pointer",
            }}
          >
            {cancelling ? "Cancelling…" : "Cancel Task"}
          </button>
        )}
      </div>
    </div>
  );
}
