/**
 * AgentLink Dashboard — home page
 *
 * Shows API connectivity status, enrolled node count, task count,
 * pending approvals badge, and top-level navigation.
 *
 * Implemented as a React Server Component — data fetched at render time.
 *
 * TODO (Phase 8):
 *  - Surface recent audit events on the home page (requires operator session)
 *  - Add operator-auth status indicator (link to /operator/login or show logged-in state)
 */

import { PROTOCOL_VERSION } from "@agentlink/protocol";
import { fetchNodes, fetchTasks, checkApiHealth } from "../lib/api";

// ── Sub-components ────────────────────────────────────────────────────────────

function StatusDot({ ok }: { ok: boolean }) {
  return (
    <span
      style={{
        display: "inline-block",
        width: "8px",
        height: "8px",
        borderRadius: "50%",
        backgroundColor: ok ? "#22c55e" : "#ef4444",
        marginRight: "0.5rem",
      }}
    />
  );
}

function StatCard({
  label,
  value,
  href,
}: {
  label: string;
  value: string | number;
  href?: string;
}) {
  const inner = (
    <div
      style={{
        padding: "1.25rem 1.5rem",
        border: "1px solid var(--border)",
        borderRadius: "8px",
        minWidth: "160px",
      }}
    >
      <div style={{ fontSize: "0.75rem", color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
        {label}
      </div>
      <div style={{ fontSize: "1.75rem", fontWeight: 700, marginTop: "0.25rem" }}>{value}</div>
    </div>
  );

  if (href) {
    return (
      <a href={href} style={{ textDecoration: "none", color: "inherit" }}>
        {inner}
      </a>
    );
  }
  return inner;
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default async function DashboardPage() {
  // Fetch in parallel — failures handled gracefully per field.
  const [apiHealthy, nodes, tasks] = await Promise.all([
    checkApiHealth(),
    fetchNodes().catch(() => []),
    fetchTasks({ limit: 200 }).catch(() => ({ tasks: [], total: 0, limit: 200, offset: 0 })),
  ]);

  const onlineNodes = nodes.filter((n) => n.status === "online").length;
  const activeTasks = tasks.tasks.filter(
    (t) => t.status === "pending" || t.status === "executing"
  ).length;

  return (
    <main
      style={{
        maxWidth: "960px",
        margin: "0 auto",
        padding: "3rem 2rem",
      }}
    >
      {/* Header */}
      <div style={{ marginBottom: "2.5rem" }}>
        <h1 style={{ fontSize: "2rem", fontWeight: 700 }}>AgentLink</h1>
        <p style={{ color: "var(--muted)", marginTop: "0.5rem" }}>
          Secure local-first network layer for AI agents, runtimes, and automations.
        </p>
      </div>

      {/* API health banner */}
      <div
        style={{
          padding: "0.75rem 1rem",
          border: `1px solid ${apiHealthy ? "var(--border)" : "#f87171"}`,
          borderRadius: "8px",
          fontSize: "0.875rem",
          marginBottom: "2rem",
          display: "flex",
          alignItems: "center",
          gap: "0.25rem",
          color: apiHealthy ? "var(--muted)" : "#b91c1c",
          background: apiHealthy ? "transparent" : "#fef2f2",
        }}
      >
        <StatusDot ok={apiHealthy} />
        {apiHealthy
          ? "Control plane API is reachable"
          : "Control plane API is unreachable — start with: cd apps/api && uvicorn main:app --reload"}
      </div>

      {/* Stats */}
      <div
        style={{
          display: "flex",
          gap: "1rem",
          flexWrap: "wrap",
          marginBottom: "2.5rem",
        }}
      >
        <StatCard label="Enrolled Nodes" value={nodes.length} href="/nodes" />
        <StatCard label="Online" value={onlineNodes} href="/nodes" />
        <StatCard label="Active Tasks" value={activeTasks} href="/tasks" />
        <StatCard label="Total Tasks" value={tasks.total} href="/tasks" />
        <StatCard label="Approvals" value="→" href="/approvals" />
        <StatCard label="Protocol" value={PROTOCOL_VERSION} />
      </div>

      {/* Nav */}
      <nav
        style={{
          display: "flex",
          gap: "1.5rem",
          fontSize: "0.875rem",
          flexWrap: "wrap",
        }}
      >
        <a href="/nodes">Nodes</a>
        <a href="/tasks">Tasks</a>
        <a href="/approvals">Approvals</a>
        <a href="/audit">Audit Log</a>
        <a href="/operator/login">Operator Login</a>
        <a href="/agents" style={{ color: "var(--muted)" }}>Agents (Phase 3)</a>
        <a href="/settings" style={{ color: "var(--muted)" }}>Settings (Phase 8)</a>
      </nav>
    </main>
  );
}
