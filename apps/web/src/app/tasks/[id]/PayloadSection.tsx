"use client";

/**
 * AgentLink Dashboard — PayloadSection (M41)
 *
 * Client component that renders a Task's input payload in a compact,
 * operator-readable form.  Handles three payload sub-sections:
 *
 *  1. Instruction — bounded preview with expand/collapse for long text.
 *  2. Context     — compact key → value table with summarised long values.
 *  3. Input Artifacts — list of input artifact IDs when present.
 *
 * Requires "use client" for the expand/collapse toggle state on the
 * instruction preview.  All heavy formatting is done by the pure helpers
 * in lib/taskPayload.ts so they remain independently testable.
 */

import { useState } from "react";
import type { TaskPayload } from "@agentlink/protocol";
import {
  truncateInstruction,
  getContextEntries,
  INSTRUCTION_PREVIEW_LEN,
} from "../../../lib/taskPayload";

// ── Sub-components ────────────────────────────────────────────────────────────

function SectionLabel({ children, detail }: { children: React.ReactNode; detail?: React.ReactNode }) {
  return (
    <div
      style={{
        fontSize: "0.8125rem",
        fontWeight: 600,
        color: "var(--muted)",
        marginBottom: "0.5rem",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
      }}
    >
      <span>{children}</span>
      {detail && <span style={{ fontWeight: 400 }}>{detail}</span>}
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

interface PayloadSectionProps {
  payload: TaskPayload;
}

export default function PayloadSection({ payload }: PayloadSectionProps) {
  const { preview, truncated } = truncateInstruction(payload.instruction, INSTRUCTION_PREVIEW_LEN);
  const [expanded, setExpanded] = useState(false);

  const contextEntries =
    payload.context && Object.keys(payload.context).length > 0
      ? getContextEntries(payload.context)
      : null;

  const inputArtifacts = payload.input_artifact_ids?.length
    ? payload.input_artifact_ids
    : null;

  const hasBorder = (section: "context" | "inputs") => {
    if (section === "context") return inputArtifacts != null;
    return false;
  };

  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: "8px",
        overflow: "hidden",
        fontSize: "0.875rem",
      }}
    >
      {/* ── Instruction ─────────────────────────────────────────────── */}
      <div
        style={{
          padding: "1rem",
          borderBottom:
            contextEntries || inputArtifacts ? "1px solid var(--border)" : undefined,
        }}
      >
        <SectionLabel
          detail={
            <span style={{ fontFamily: "monospace" }}>
              {payload.instruction.length.toLocaleString()} chars
            </span>
          }
        >
          Instruction
        </SectionLabel>

        <div
          style={{
            color: "var(--foreground)",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            lineHeight: 1.65,
          }}
        >
          {expanded ? payload.instruction : preview}
          {truncated && !expanded && (
            <span style={{ color: "var(--muted)" }}>…</span>
          )}
        </div>

        {truncated && (
          <button
            onClick={() => setExpanded((e) => !e)}
            style={{
              marginTop: "0.5rem",
              padding: "0.2rem 0.6rem",
              background: "transparent",
              border: "1px solid var(--border)",
              borderRadius: "4px",
              cursor: "pointer",
              fontSize: "0.75rem",
              color: "var(--muted)",
            }}
          >
            {expanded
              ? "Collapse"
              : `Show full (${payload.instruction.length.toLocaleString()} chars)`}
          </button>
        )}
      </div>

      {/* ── Context ──────────────────────────────────────────────────── */}
      {contextEntries && (
        <div
          style={{
            padding: "1rem",
            borderBottom: hasBorder("context") ? "1px solid var(--border)" : undefined,
          }}
        >
          <SectionLabel
            detail={`${contextEntries.length} ${contextEntries.length === 1 ? "key" : "keys"}`}
          >
            Context
          </SectionLabel>

          <div style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
            {contextEntries.map(({ key, value, isLong }) => (
              <div
                key={key}
                style={{
                  display: "flex",
                  gap: "0.75rem",
                  alignItems: "baseline",
                }}
              >
                <span
                  style={{
                    color: "var(--muted)",
                    flexShrink: 0,
                    width: "140px",
                    minWidth: "140px",
                    fontFamily: "monospace",
                    fontSize: "0.8125rem",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={key}
                >
                  {key}
                </span>
                <span
                  style={{
                    color: isLong ? "var(--muted)" : "var(--foreground)",
                    fontStyle: isLong ? "italic" : "normal",
                    fontFamily: "monospace",
                    fontSize: "0.8125rem",
                    wordBreak: "break-word",
                    overflow: "hidden",
                  }}
                >
                  {value}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Input Artifact IDs ───────────────────────────────────────── */}
      {inputArtifacts && (
        <div style={{ padding: "1rem" }}>
          <SectionLabel
            detail={`${inputArtifacts.length} ${inputArtifacts.length === 1 ? "artifact" : "artifacts"}`}
          >
            Input Artifacts
          </SectionLabel>

          <div style={{ display: "flex", flexDirection: "column", gap: "0.2rem" }}>
            {inputArtifacts.map((artifactId) => (
              <span
                key={artifactId}
                style={{
                  fontFamily: "monospace",
                  fontSize: "0.8125rem",
                  color: "var(--muted)",
                }}
              >
                {artifactId}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
