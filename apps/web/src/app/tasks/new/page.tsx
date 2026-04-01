"use client";

/**
 * AgentLink Dashboard — /tasks/new
 *
 * Client-side form for submitting a new task to the control plane.
 * Includes guidance for first-time users on task types, routing, and priority.
 */

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { createTask, fetchNodes } from "../../../lib/api";
import type { Node } from "@agentlink/protocol";

const COMMON_TASK_TYPES = [
  "research",
  "code_generation",
  "data_analysis",
  "file_processing",
  "browser_research",
  "shell_tooling",
  "image_generation",
];

export default function NewTaskPage() {
  const router = useRouter();

  const [taskType, setTaskType] = useState("");
  const [instruction, setInstruction] = useState("");
  const [targetNodeId, setTargetNodeId] = useState("");
  const [priority, setPriority] = useState(5);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nodes, setNodes] = useState<Node[]>([]);

  const INSTRUCTION_MAX = 8000;
  const instructionOver = instruction.length > INSTRUCTION_MAX;

  useEffect(() => {
    fetchNodes()
      .then(setNodes)
      .catch(() => setNodes([]));
  }, []);

  const onlineNodes = nodes.filter((n) => n.status === "online");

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

  const priorityLabel =
    priority <= 2 ? "Low" : priority <= 4 ? "Normal" : priority <= 7 ? "High" : "Critical";

  return (
    <main style={{ maxWidth: "600px", margin: "0 auto", padding: "2rem" }}>
      {/* Header */}
      <div style={{ marginBottom: "2rem" }}>
        <a href="/tasks" style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
          ← Back to Tasks
        </a>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700, marginTop: "0.75rem" }}>Submit Task</h1>
        <p style={{ fontSize: "0.875rem", color: "var(--muted)", marginTop: "0.25rem" }}>
          Route a new task to an available agent. The control plane will find the best match based on task type and node availability.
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

      {/* No online nodes warning */}
      {onlineNodes.length === 0 && nodes.length > 0 && (
        <div
          style={{
            marginBottom: "1.5rem",
            padding: "0.75rem 1rem",
            border: "1px solid #fbbf24",
            borderRadius: "8px",
            background: "#fffbeb",
            color: "#92400e",
            fontSize: "0.8125rem",
          }}
        >
          No nodes are currently online. Tasks will be queued and executed when a node comes online.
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
              list="task-type-suggestions"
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
            <datalist id="task-type-suggestions">
              {COMMON_TASK_TYPES.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
            <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>
              Determines which agent handles the task. Must match an agent&apos;s supported categories for auto-routing.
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
              placeholder={"Example: Summarize the key findings from the Q4 sales report and highlight any anomalies in regional performance data."}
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
              Target Node
              <span style={{ color: "var(--muted)", fontWeight: 400, marginLeft: "0.4rem" }}>(optional)</span>
            </span>
            {onlineNodes.length > 0 ? (
              <select
                value={targetNodeId}
                onChange={(e) => setTargetNodeId(e.target.value)}
                style={{
                  padding: "0.6rem 0.75rem",
                  border: "1px solid var(--border)",
                  borderRadius: "6px",
                  fontSize: "0.875rem",
                  background: "var(--background, #fff)",
                  color: "var(--foreground)",
                }}
              >
                <option value="">Auto-route (best available)</option>
                {onlineNodes.map((n) => (
                  <option key={n.node_id} value={n.node_id}>
                    {n.device_name} ({n.node_id.slice(0, 8)}…)
                  </option>
                ))}
              </select>
            ) : (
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
            )}
            <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>
              Leave empty to let the control plane find the best available node automatically.
            </span>
          </label>

          {/* Priority */}
          <label style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
            <span style={{ fontSize: "0.875rem", fontWeight: 500 }}>
              Priority: {priority} — {priorityLabel}
            </span>
            <input
              type="range"
              min={0}
              max={10}
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value))}
              style={{ cursor: "pointer" }}
            />
            <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>
              Higher priority tasks are claimed first. Anonymous submissions with priority {"> "}7 are blocked by policy.
            </span>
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
