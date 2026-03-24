"use client";

/**
 * AgentLink Dashboard — /tasks/new
 *
 * Client-side form for submitting a new task to the control plane.
 * Must be a client component because it uses React state + fetch.
 *
 * The form POSTs to POST /tasks via the createTask() API helper.
 * On success, redirects to /tasks/{task_id}.
 * On failure, displays the error from the control plane.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createTask } from "../../../lib/api";

export default function NewTaskPage() {
  const router = useRouter();

  const [taskType, setTaskType] = useState("");
  const [instruction, setInstruction] = useState("");
  const [targetNodeId, setTargetNodeId] = useState("");
  const [priority, setPriority] = useState(5);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const INSTRUCTION_MAX = 8000;
  const instructionOver = instruction.length > INSTRUCTION_MAX;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!taskType.trim() || !instruction.trim() || instructionOver) return;

    setSubmitting(true);
    setError(null);

    try {
      const task = await createTask({
        task_type: taskType.trim(),
        payload: { instruction: instruction.trim() },
        target_node_id: targetNodeId.trim() || undefined,
        priority,
      });
      router.push(`/tasks/${task.task_id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
      setSubmitting(false);
    }
  }

  return (
    <main style={{ maxWidth: "600px", margin: "0 auto", padding: "2rem" }}>
      {/* Header */}
      <div style={{ marginBottom: "2rem" }}>
        <a href="/tasks" style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
          ← Back to Tasks
        </a>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700, marginTop: "0.75rem" }}>Submit Task</h1>
        <p style={{ fontSize: "0.875rem", color: "var(--muted)", marginTop: "0.25rem" }}>
          Route a new task to an available node agent.
        </p>
      </div>

      {/* Error */}
      {error && (
        <div
          style={{
            marginBottom: "1.5rem",
            padding: "1rem",
            border: "1px solid #f87171",
            borderRadius: "8px",
            background: "#fef2f2",
            color: "#b91c1c",
            fontSize: "0.875rem",
          }}
        >
          <strong>Submission failed</strong>
          <p style={{ marginTop: "0.25rem", color: "#7f1d1d" }}>{error}</p>
        </div>
      )}

      {/* Form */}
      <form onSubmit={(e) => { void handleSubmit(e); }}>
        <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
          {/* Task type */}
          <label style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
            <span style={{ fontSize: "0.875rem", fontWeight: 500 }}>
              Task Type <span style={{ color: "#ef4444" }}>*</span>
            </span>
            <input
              type="text"
              value={taskType}
              onChange={(e) => setTaskType(e.target.value)}
              placeholder="e.g. research, code_generation, data_analysis"
              required
              style={{
                padding: "0.6rem 0.75rem",
                border: "1px solid var(--border)",
                borderRadius: "6px",
                fontSize: "0.875rem",
                background: "var(--background, #fff)",
                color: "var(--foreground)",
              }}
            />
            <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>
              Must match an agent&apos;s supported_task_categories for auto-routing.
            </span>
          </label>

          {/* Instruction */}
          <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
              <span style={{ fontSize: "0.875rem", fontWeight: 500 }}>
                Instruction <span style={{ color: "#ef4444" }}>*</span>
              </span>
              <span
                style={{
                  fontSize: "0.75rem",
                  color: instructionOver ? "#b91c1c" : "var(--muted)",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {instruction.length.toLocaleString()} / {INSTRUCTION_MAX.toLocaleString()}
              </span>
            </div>
            <textarea
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="Describe the task for the agent..."
              required
              rows={5}
              style={{
                padding: "0.6rem 0.75rem",
                border: `1px solid ${instructionOver ? "#f87171" : "var(--border)"}`,
                borderRadius: "6px",
                fontSize: "0.875rem",
                background: "var(--background, #fff)",
                color: "var(--foreground)",
                resize: "vertical",
                fontFamily: "inherit",
              }}
            />
            {instructionOver && (
              <span style={{ fontSize: "0.75rem", color: "#b91c1c" }}>
                Instruction exceeds {INSTRUCTION_MAX.toLocaleString()} characters. Please shorten it before submitting.
              </span>
            )}
          </div>

          {/* Target node (optional) */}
          <label style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
            <span style={{ fontSize: "0.875rem", fontWeight: 500 }}>
              Target Node ID
              <span style={{ color: "var(--muted)", fontWeight: 400, marginLeft: "0.4rem" }}>(optional)</span>
            </span>
            <input
              type="text"
              value={targetNodeId}
              onChange={(e) => setTargetNodeId(e.target.value)}
              placeholder="Leave empty to auto-route by task type"
              style={{
                padding: "0.6rem 0.75rem",
                border: "1px solid var(--border)",
                borderRadius: "6px",
                fontSize: "0.875rem",
                background: "var(--background, #fff)",
                color: "var(--foreground)",
                fontFamily: "monospace",
              }}
            />
          </label>

          {/* Priority */}
          <label style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
            <span style={{ fontSize: "0.875rem", fontWeight: 500 }}>
              Priority: {priority}
            </span>
            <input
              type="range"
              min={0}
              max={10}
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value))}
              style={{ cursor: "pointer" }}
            />
            <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>0 = lowest, 10 = highest (default: 5)</span>
          </label>

          {/* Submit */}
          <button
            type="submit"
            disabled={submitting || !taskType.trim() || !instruction.trim() || instructionOver}
            style={{
              padding: "0.6rem 1.5rem",
              background: submitting ? "var(--muted)" : "var(--foreground)",
              color: "var(--background, #fff)",
              border: "none",
              borderRadius: "6px",
              fontSize: "0.875rem",
              fontWeight: 600,
              cursor: submitting ? "not-allowed" : "pointer",
              alignSelf: "flex-start",
            }}
          >
            {submitting ? "Submitting…" : "Submit Task"}
          </button>
        </div>
      </form>
    </main>
  );
}
