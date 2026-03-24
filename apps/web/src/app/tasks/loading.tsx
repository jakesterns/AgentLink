/**
 * AgentLink Dashboard — /tasks loading skeleton (M35)
 *
 * Next.js App Router displays this file automatically while the Tasks server
 * component is fetching data (slice changes, filter submissions, pagination,
 * initial page load).  It mirrors the stable chrome of page.tsx so the layout
 * does not shift when real content arrives.
 *
 * Structure mirrors page.tsx:
 *  - Header (title, subtitle, nav links)
 *  - Quick Views row (M36: five pill-shaped preset placeholders)
 *  - Slice tabs row (four tab-shaped placeholders)
 *  - Filter bar row (two input-shaped + one button-shaped placeholder)
 *  - Table (header + eight skeleton rows, six columns each)
 *  - Footer (count summary placeholder)
 */

import type React from "react";

// Pulse animation injected once via a <style> block — keeps this a pure server
// component with no "use client" directive.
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
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        marginBottom: "1.5rem",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
        {/* h1 "Tasks" */}
        <Bone w="4.5rem" h="1.75rem" />
        {/* subtitle: "N tasks — page X of Y" */}
        <Bone w="11rem" h="0.875rem" />
      </div>
      <div style={{ display: "flex", gap: "1rem", alignItems: "center" }}>
        {/* ← Dashboard */}
        <Bone w="5.5rem" h="0.875rem" />
        {/* + New Task button */}
        <Bone w="5.75rem" h="2rem" style={{ borderRadius: "6px" }} />
      </div>
    </div>
  );
}

function QuickViewsSkeleton() {
  // Five pill placeholders matching TASK_PRESETS (M36).
  const PILL_WIDTHS = ["3.75rem", "4.75rem", "5.5rem", "7.5rem", "8.75rem"] as const;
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
      {/* "Quick Views:" label */}
      <Bone w="5rem" h="0.6875rem" style={{ marginRight: "0.125rem" }} />
      {PILL_WIDTHS.map((w, i) => (
        <Bone key={i} w={w} h="1.375rem" style={{ borderRadius: "999px" }} />
      ))}
    </div>
  );
}

function SliceTabsSkeleton() {
  return (
    <div
      style={{
        display: "flex",
        gap: "0.25rem",
        marginBottom: "0.75rem",
        borderBottom: "1px solid var(--border)",
        paddingBottom: "0",
      }}
    >
      {/* Four tab placeholders matching BASE_SLICES */}
      {(["5.5rem", "3.75rem", "5rem", "6.25rem"] as const).map((w, i) => (
        <span
          key={i}
          style={{
            padding: "0.5rem 0.875rem",
            marginBottom: "-1px",
            display: "inline-flex",
            alignItems: "center",
          }}
        >
          <Bone w={w} h="0.8125rem" />
        </span>
      ))}
    </div>
  );
}

function FilterBarSkeleton() {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.375rem",
        marginBottom: "1rem",
      }}
    >
      {/* task type input */}
      <Bone w="8rem" h="1.625rem" style={{ borderRadius: "6px" }} />
      {/* requester input */}
      <Bone w="8rem" h="1.625rem" style={{ borderRadius: "6px" }} />
      {/* Filter button */}
      <Bone w="3.75rem" h="1.625rem" style={{ borderRadius: "6px" }} />
    </div>
  );
}

function TableSkeleton() {
  const COL_WIDTHS = ["7rem", "6rem", "4rem", "5rem", "4.5rem", "4.5rem"];
  const ROWS = 8;

  return (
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
            {["Task", "Status", "Attempts", "Target Node", "Artifacts", "Created"].map((col) => (
              <th key={col} style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: ROWS }).map((_, rowIdx) => (
            <tr key={rowIdx} style={{ borderBottom: "1px solid var(--border)" }}>
              {COL_WIDTHS.map((w, colIdx) => (
                <td key={colIdx} style={{ padding: "0.75rem 1rem" }}>
                  {colIdx === 0 ? (
                    // Task column: type name + id sub-line
                    <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
                      <Bone w={w} h="0.875rem" />
                      <Bone w="3.5rem" h="0.6875rem" />
                    </div>
                  ) : (
                    <Bone w={w} h="0.8125rem" />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FooterSkeleton() {
  return (
    <div
      style={{
        marginTop: "0.75rem",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
      }}
    >
      {/* "Showing X–Y of Z tasks" */}
      <Bone w="10rem" h="0.75rem" />
    </div>
  );
}

// ── Loading page ───────────────────────────────────────────────────────────────

export default function TasksLoading() {
  return (
    <main style={{ maxWidth: "960px", margin: "0 auto", padding: "2rem" }}>
      {/* eslint-disable-next-line react/no-danger */}
      <style dangerouslySetInnerHTML={{ __html: PULSE_CSS }} />

      <HeaderSkeleton />
      <QuickViewsSkeleton />
      <SliceTabsSkeleton />
      <FilterBarSkeleton />
      <TableSkeleton />
      <FooterSkeleton />
    </main>
  );
}
