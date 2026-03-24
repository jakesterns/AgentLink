/**
 * AgentLink Dashboard — /nodes page
 *
 * Displays all enrolled nodes and their current status.
 * Implemented as a React Server Component — data fetched at render time.
 *
 * States handled:
 *  - API unreachable:  error banner with retry suggestion
 *  - No nodes enrolled:  empty state with enrollment instructions
 *  - Nodes present:  table of nodes with status, platform, and heartbeat time
 *
 * TODO (Phase 4):
 *  - Add real-time status updates via WebSocket or client-side polling
 *  - Add stale node highlight (nodes with no recent heartbeat shown differently)
 *  - Add capability count column
 */

import { fetchNodes } from "../../lib/api";
import type { Node } from "@agentlink/protocol";
import { NodeStatus } from "@agentlink/protocol";

// ── Helpers ──────────────────────────────────────────────────────────────────

function statusColor(status: NodeStatus): string {
  switch (status) {
    case NodeStatus.online:
      return "#22c55e"; // green
    case NodeStatus.offline:
      return "#6b7280"; // gray
    case NodeStatus.degraded:
      return "#f59e0b"; // amber
    case NodeStatus.enrolling:
      return "#3b82f6"; // blue
    default:
      return "#6b7280";
  }
}

function formatRelativeTime(isoString: string | null | undefined): string {
  if (!isoString) return "never";
  const date = new Date(isoString);
  const diffMs = Date.now() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return date.toLocaleDateString();
}

// ── Sub-components ────────────────────────────────────────────────────────────

function NodeRow({ node }: { node: Node }) {
  const color = statusColor(node.status);
  return (
    <tr
      style={{
        borderBottom: "1px solid var(--border)",
        fontSize: "0.875rem",
      }}
    >
      <td style={{ padding: "0.75rem 1rem" }}>
        <span
          style={{
            display: "inline-block",
            width: "8px",
            height: "8px",
            borderRadius: "50%",
            backgroundColor: color,
            marginRight: "0.5rem",
          }}
        />
        <a
          href={`/nodes/${node.node_id}`}
          style={{ color: "var(--foreground)", fontWeight: 600, textDecoration: "none" }}
        >
          {node.device_name}
        </a>
      </td>
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)", fontFamily: "monospace" }}>
        {node.node_id.slice(0, 8)}…
      </td>
      <td style={{ padding: "0.75rem 1rem", color }}>
        {node.status}
      </td>
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)" }}>
        {node.platform ?? "—"}
      </td>
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)" }}>
        {node.version ?? "—"}
      </td>
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)" }}>
        {formatRelativeTime(node.last_heartbeat ?? null)}
      </td>
    </tr>
  );
}

function EmptyState() {
  return (
    <div
      style={{
        padding: "3rem 2rem",
        textAlign: "center",
        border: "1px dashed var(--border)",
        borderRadius: "8px",
        color: "var(--muted)",
      }}
    >
      <p style={{ fontSize: "1.125rem", marginBottom: "1rem" }}>No nodes enrolled yet</p>
      <p style={{ fontSize: "0.875rem", maxWidth: "480px", margin: "0 auto" }}>
        Start the AgentLink node daemon on a local machine to enroll it with this control plane.
      </p>
      <pre
        style={{
          marginTop: "1rem",
          padding: "0.75rem 1rem",
          background: "var(--code-bg, #1a1a1a)",
          borderRadius: "6px",
          fontSize: "0.8125rem",
          display: "inline-block",
          textAlign: "left",
        }}
      >
        {`cd apps/node\npnpm dev`}
      </pre>
    </div>
  );
}

function ErrorState({ message }: { message: string }) {
  return (
    <div
      style={{
        padding: "1.5rem",
        border: "1px solid #f87171",
        borderRadius: "8px",
        background: "#fef2f2",
        color: "#b91c1c",
        fontSize: "0.875rem",
      }}
    >
      <strong>Could not reach the control plane API</strong>
      <p style={{ marginTop: "0.25rem", color: "#7f1d1d" }}>{message}</p>
      <p style={{ marginTop: "0.5rem", color: "#7f1d1d" }}>
        Make sure the API is running:{" "}
        <code style={{ fontFamily: "monospace" }}>cd apps/api && uvicorn main:app --reload</code>
      </p>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default async function NodesPage() {
  let nodes: Node[] = [];
  let error: string | null = null;

  try {
    nodes = await fetchNodes();
  } catch (err) {
    error = err instanceof Error ? err.message : "Unknown error";
  }

  return (
    <main style={{ maxWidth: "960px", margin: "0 auto", padding: "2rem" }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: "1.5rem",
        }}
      >
        <div>
          <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Enrolled Nodes</h1>
          <p style={{ fontSize: "0.875rem", color: "var(--muted)", marginTop: "0.25rem" }}>
            {error ? "Unable to load" : `${nodes.length} node${nodes.length !== 1 ? "s" : ""} enrolled`}
          </p>
        </div>
        <a
          href="/"
          style={{
            fontSize: "0.875rem",
            color: "var(--muted)",
            textDecoration: "none",
          }}
        >
          ← Back to Dashboard
        </a>
      </div>

      {/* Content */}
      {error ? (
        <ErrorState message={error} />
      ) : nodes.length === 0 ? (
        <EmptyState />
      ) : (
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
                <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Device</th>
                <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Node ID</th>
                <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Status</th>
                <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Platform</th>
                <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Version</th>
                <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Last Seen</th>
              </tr>
            </thead>
            <tbody>
              {nodes.map((node) => (
                <NodeRow key={node.node_id} node={node} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
