/**
 * AgentLink Dashboard — /tasks/[id] loading skeleton (M38)
 *
 * Next.js App Router displays this file automatically while the task detail
 * server component is fetching data.  It mirrors the stable chrome of the
 * detail page so the layout does not shift when real content arrives.
 *
 * Structure mirrors page.tsx:
 *  - Header (back link, title dot, task type, monospace ID)
 *  - Task Info section (bordered box with InfoRow skeletons)
 *  - Payload section (bordered code-block skeleton)
 *  - Artifacts section (empty-state placeholder)
 */

import type React from "react";

// Reuse the same pulse animation class as the /tasks list skeleton.
const PULSE_CSS = `
@keyframes al-skeleton-pulse {
  0%   { opacity: 1; }
  50%  { opacity: 0.4; }
  100% { opacity: 1; }
}
.al-skeleton {
  background: var(--table-header-bg, #e5e7eb);
  border-radius: 4px;
  animation: al-skeleton-pulse 1.5s ease-in-out infinite;
}
`;

// ── Skeleton primitives ────────────────────────────────────────────────────────

function Bone({ w, h = "0.75rem", style }: { w: string; h?: string; style?: React.CSSProperties }) {
  return (
    <span
      className="al-skeleton"
      style={{ display: "inline-block", width: w, height: h, borderRadius: "4px", ...style }}
    />
  );
}

// ── Section skeletons ──────────────────────────────────────────────────────────

function HeaderSkeleton() {
  return (
    <div style={{ marginBottom: "2rem" }}>
      {/* ← Back to Tasks */}
      <Bone w="7rem" h="0.875rem" />

      {/* Status dot + task type heading */}
      <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginTop: "0.875rem" }}>
        <Bone w="10px" h="10px" style={{ borderRadius: "50%", flexShrink: 0 }} />
        <Bone w="9rem" h="1.625rem" />
      </div>

      {/* Monospace task ID */}
      <Bone w="22rem" h="0.875rem" style={{ marginTop: "0.4rem" }} />
    </div>
  );
}

/** Mimics a single InfoRow (label + value). */
function InfoRowSkeleton({ labelW, valueW }: { labelW: string; valueW: string }) {
  return (
    <div
      style={{
        display: "flex",
        padding: "0.5rem 0",
        borderBottom: "1px solid var(--border)",
        alignItems: "center",
      }}
    >
      <span style={{ width: "160px", flexShrink: 0 }}>
        <Bone w={labelW} h="0.8125rem" />
      </span>
      <Bone w={valueW} h="0.8125rem" />
    </div>
  );
}

function TaskInfoSkeleton() {
  const rows: [string, string][] = [
    ["3.5rem", "5rem"],
    ["3rem", "4rem"],
    ["3.75rem", "4.5rem"],
    ["5.5rem", "8rem"],
    ["5rem", "6rem"],
    ["4.5rem", "7rem"],
    ["3.5rem", "10rem"],
    ["3.75rem", "10rem"],
  ];
  return (
    <div style={{ marginBottom: "2rem" }}>
      <Bone w="5rem" h="1rem" style={{ marginBottom: "0.75rem" }} />
      <div
        style={{
          border: "1px solid var(--border)",
          borderRadius: "8px",
          padding: "0 1rem",
        }}
      >
        {rows.map(([lw, vw], i) => (
          <InfoRowSkeleton key={i} labelW={lw} valueW={vw} />
        ))}
      </div>
    </div>
  );
}

function PayloadSkeleton() {
  return (
    <div style={{ marginBottom: "2rem" }}>
      <Bone w="4rem" h="1rem" style={{ marginBottom: "0.75rem" }} />
      <div
        style={{
          border: "1px solid var(--border)",
          borderRadius: "8px",
          padding: "1rem",
          background: "var(--code-bg, #f9fafb)",
        }}
      >
        <Bone w="5.5rem" h="0.875rem" style={{ marginBottom: "0.625rem" }} />
        <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
          <Bone w="100%" h="0.875rem" />
          <Bone w="88%" h="0.875rem" />
          <Bone w="72%" h="0.875rem" />
        </div>
      </div>
    </div>
  );
}

function ArtifactsSkeleton() {
  return (
    <div>
      <Bone w="4.5rem" h="1rem" style={{ marginBottom: "0.75rem" }} />
      <div
        style={{
          padding: "2rem",
          textAlign: "center",
          border: "1px dashed var(--border)",
          borderRadius: "8px",
        }}
      >
        <Bone w="14rem" h="0.875rem" style={{ margin: "0 auto" }} />
      </div>
    </div>
  );
}

// ── Loading page ───────────────────────────────────────────────────────────────

export default function TaskDetailLoading() {
  return (
    <main style={{ maxWidth: "800px", margin: "0 auto", padding: "2rem" }}>
      {/* eslint-disable-next-line react/no-danger */}
      <style dangerouslySetInnerHTML={{ __html: PULSE_CSS }} />

      <HeaderSkeleton />
      <TaskInfoSkeleton />
      <PayloadSkeleton />
      <ArtifactsSkeleton />
    </main>
  );
}
