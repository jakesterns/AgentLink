/**
 * AgentLink Dashboard — /nodes/[id] node detail page (M43/M44/M45/M46/M48/M50/M51/M52)
 *
 * Shows a single node's status, platform info, queue-health summary (M46/M48),
 * recent task activity (M45 snapshot), capability summary, and discovered
 * agents.  Fetches all data in parallel at render time (React Server Component).
 *
 * States handled:
 *  - Node not found:    404-style message with back link
 *  - API unreachable:   error banner
 *  - No capabilities:   empty state for capability section
 *  - No agents:         empty state for agents section
 *  - No recent tasks:   empty state per snapshot category (targeting / requested)
 *
 * Activity refresh (M52):
 *  - Queue Health and Recent Task snapshots are rendered by NodeActivitySection,
 *    a client component that polls /api/nodes/{id}/activity independently.
 *  - Node info, capabilities, and agents are server-rendered once and are not
 *    disturbed by the activity polling cycle.
 *  - The initial activity fetch on the server is still performed so
 *    NodeActivitySection can render immediately with no loading flash.
 *  - Total server fetch count: 4 (fetchNode + fetchNodeCapabilities +
 *    fetchNodeAgents + fetchNodeActivity for initial data).
 *
 * TODO (Phase 4):
 *  - Add per-agent detail modal / page
 *  - Add capability category filter
 *  - Add real-time agent status updates
 */

import Link from "next/link";
import type { AdapterStatusSummary, AgentCard, CapabilitySummary, Node, NodeActivity } from "@agentlink/protocol";
import { fetchNode, fetchNodeCapabilities, fetchNodeAgents, fetchNodeActivity } from "../../../lib/api";
import { SNAPSHOT_LIMIT } from "../../../lib/nodeTaskSnapshot";
import NodeActivitySection from "./NodeActivitySection";

// ── Helpers ───────────────────────────────────────────────────────────────────

function statusColor(status: string): string {
  switch (status) {
    case "online":    return "#22c55e";
    case "offline":   return "#6b7280";
    case "degraded":  return "#f59e0b";
    case "enrolling": return "#3b82f6";
    default:          return "#6b7280";
  }
}

function agentStatusColor(status: string): string {
  switch (status) {
    case "available": return "#22c55e";
    case "busy":      return "#f59e0b";
    case "offline":   return "#6b7280";
    case "error":     return "#ef4444";
    default:          return "#6b7280";
  }
}

function formatDate(isoString: string | null | undefined): string {
  if (!isoString) return "—";
  return new Date(isoString).toLocaleString();
}

function formatRelativeTime(isoString: string | null | undefined): string {
  if (!isoString) return "never";
  const diffMs = Date.now() - new Date(isoString).getTime();
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(isoString).toLocaleDateString();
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
      <span style={{ width: "160px", color: "var(--muted)", flexShrink: 0 }}>
        {label}
      </span>
      <span style={{ color: "var(--foreground)" }}>{value}</span>
    </div>
  );
}

function SectionHeader({ title, count }: { title: string; count?: number }) {
  return (
    <h2
      style={{
        fontSize: "1rem",
        fontWeight: 600,
        marginBottom: "0.75rem",
        display: "flex",
        alignItems: "center",
        gap: "0.5rem",
      }}
    >
      {title}
      {count !== undefined && (
        <span
          style={{
            fontSize: "0.75rem",
            padding: "0.1rem 0.5rem",
            background: "var(--border)",
            borderRadius: "999px",
            color: "var(--muted)",
          }}
        >
          {count}
        </span>
      )}
    </h2>
  );
}

function CapabilityCard({
  capability,
}: {
  capability: CapabilitySummary["capabilities"][number];
}) {
  return (
    <div
      style={{
        padding: "0.75rem 1rem",
        border: "1px solid var(--border)",
        borderRadius: "6px",
        fontSize: "0.8125rem",
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: "0.2rem" }}>
        {capability.display_name}
      </div>
      <div style={{ color: "var(--muted)", fontSize: "0.75rem" }}>
        {capability.category} · v{capability.version}
      </div>
      {capability.description && (
        <div style={{ color: "var(--muted)", marginTop: "0.3rem" }}>
          {capability.description}
        </div>
      )}
    </div>
  );
}

function adapterStatusColor(status: string): string {
  switch (status) {
    case "ok":      return "#22c55e";
    case "failed":  return "#ef4444";
    case "unknown": return "#6b7280";
    default:        return "#6b7280";
  }
}

function AdapterRow({ adapter }: { adapter: AdapterStatusSummary }) {
  const color = adapterStatusColor(adapter.last_status);
  return (
    <tr style={{ borderBottom: "1px solid var(--border)", fontSize: "0.875rem" }}>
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
        <strong>{adapter.adapter_type}</strong>
      </td>
      <td style={{ padding: "0.75rem 1rem", color }}>{adapter.last_status}</td>
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)" }}>{adapter.agent_count}</td>
      <td
        style={{
          padding: "0.75rem 1rem",
          color: adapter.last_error ? "#ef4444" : "var(--muted)",
          fontSize: "0.8125rem",
          maxWidth: "200px",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
        title={adapter.last_error ?? undefined}
      >
        {adapter.last_error ?? "—"}
      </td>
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)", fontSize: "0.8125rem" }}>
        {formatRelativeTime(adapter.last_discovery_at)}
      </td>
    </tr>
  );
}

function AgentRow({ agent }: { agent: AgentCard }) {
  const color = agentStatusColor(agent.status as string);
  return (
    <tr style={{ borderBottom: "1px solid var(--border)", fontSize: "0.875rem" }}>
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
        <strong>{agent.display_name}</strong>
        {agent.role && (
          <span style={{ color: "var(--muted)", marginLeft: "0.5rem", fontSize: "0.8125rem" }}>
            {agent.role}
          </span>
        )}
      </td>
      <td style={{ padding: "0.75rem 1rem", color }}>
        {agent.status as string}
      </td>
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)" }}>
        {agent.runtime_type as string}
      </td>
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)" }}>
        {agent.capabilities.length} cap{agent.capabilities.length !== 1 ? "s" : ""}
      </td>
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)" }}>
        {agent.requires_approval ? "Yes" : "No"}
      </td>
      <td style={{ padding: "0.75rem 1rem", color: "var(--muted)", fontSize: "0.8125rem" }}>
        {formatRelativeTime(agent.last_discovered_at)}
      </td>
    </tr>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

interface Props {
  params: Promise<{ id: string }>;
}

export default async function NodeDetailPage({ params }: Props) {
  const { id } = await params;

  let node: Node | null = null;
  let capabilities: CapabilitySummary | null = null;
  let agents: AgentCard[] = [];
  let activity: NodeActivity | null = null;
  let error: string | null = null;

  try {
    // M49: four parallel fetches (down from 17 in M47, 6 in M48):
    //   fetchNode, fetchNodeCapabilities, fetchNodeAgents, fetchNodeActivity.
    // fetchNodeActivity is a single server-side endpoint that returns queue
    // health + recent snapshots, replacing three separate browser-side calls.
    const [
      [node_, caps_, agents_],
      activity_,
    ] = await Promise.all([
      // Core node record + capability/agent inventory
      Promise.all([
        fetchNode(id),
        fetchNodeCapabilities(id),
        fetchNodeAgents(id),
      ]),
      // M49: combined activity — health aggregation + snapshot lists
      fetchNodeActivity(id, SNAPSHOT_LIMIT).catch(() => null),
    ]);

    node         = node_;
    capabilities = caps_;
    agents       = agents_ as AgentCard[];
    activity     = activity_;
  } catch (err) {
    error = err instanceof Error ? err.message : "Unknown error";
  }

  if (error) {
    return (
      <main style={{ maxWidth: "800px", margin: "0 auto", padding: "2rem" }}>
        <Link href="/nodes" style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
          ← Back to Nodes
        </Link>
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
          <strong>Could not load node</strong>
          <p style={{ marginTop: "0.25rem", color: "#7f1d1d" }}>{error}</p>
        </div>
      </main>
    );
  }

  if (!node) {
    return (
      <main style={{ maxWidth: "800px", margin: "0 auto", padding: "2rem" }}>
        <Link href="/nodes" style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
          ← Back to Nodes
        </Link>
        <p style={{ marginTop: "2rem", color: "var(--muted)" }}>
          Node <code>{id}</code> was not found.
        </p>
      </main>
    );
  }

  const statusColor_ = statusColor(node.status as string);

  return (
    <main style={{ maxWidth: "800px", margin: "0 auto", padding: "2rem" }}>
      {/* Header */}
      <div style={{ marginBottom: "2rem" }}>
        <Link href="/nodes" style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
          ← Back to Nodes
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
              backgroundColor: statusColor_,
            }}
          />
          {node.device_name}
        </h1>
        <p style={{ color: "var(--muted)", fontSize: "0.875rem", marginTop: "0.25rem" }}>
          {node.node_id}
        </p>
        {/* M43/M44: links to filtered task lists for this node */}
        <p style={{ fontSize: "0.8125rem", marginTop: "0.5rem", display: "flex", gap: "1rem", flexWrap: "wrap" }}>
          <Link
            href={`/tasks?target_node_id=${node.node_id}`}
            style={{ color: "#3b82f6", textDecoration: "none" }}
          >
            View tasks targeting this node →
          </Link>
          <Link
            href={`/tasks?requester_node_id=${node.node_id}`}
            style={{ color: "#6366f1", textDecoration: "none" }}
          >
            View tasks requested by this node →
          </Link>
        </p>
      </div>

      {/* Node info */}
      <div style={{ marginBottom: "2rem" }}>
        <SectionHeader title="Node Info" />
        <div style={{ border: "1px solid var(--border)", borderRadius: "8px", padding: "0 1rem" }}>
          <InfoRow label="Status" value={<span style={{ color: statusColor_ }}>{node.status as string}</span>} />
          <InfoRow label="Platform" value={node.platform} />
          <InfoRow label="Version" value={node.version} />
          <InfoRow label="Privacy Mode" value={node.privacy_mode as string} />
          <InfoRow
            label="Adapters"
            value={
              node.installed_adapters.length > 0
                ? node.installed_adapters.join(", ")
                : "none"
            }
          />
          <InfoRow label="Last Heartbeat" value={formatRelativeTime(node.last_heartbeat)} />
          <InfoRow label="Enrolled At" value={formatDate(node.created_at)} />
        </div>
      </div>

      {/* Queue Health + Task Activity — M52: isolated to NodeActivitySection client component */}
      <NodeActivitySection
        nodeId={node.node_id}
        snapshotLimit={SNAPSHOT_LIMIT}
        initialActivity={activity}
      />

      {/* Capabilities */}
      <div style={{ marginBottom: "2rem" }}>
        <SectionHeader
          title="Capabilities"
          count={capabilities?.capabilities.length ?? 0}
        />
        {!capabilities || capabilities.capabilities.length === 0 ? (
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
            No capabilities published yet.
            <br />
            Capabilities are published after adapter initialization completes on the node.
          </div>
        ) : (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
              gap: "0.75rem",
            }}
          >
            {capabilities.capabilities.map((cap) => (
              <CapabilityCard key={cap.capability_id} capability={cap} />
            ))}
          </div>
        )}
        {capabilities && (
          <p style={{ fontSize: "0.75rem", color: "var(--muted)", marginTop: "0.5rem" }}>
            Last updated: {formatRelativeTime(capabilities.last_updated)}
          </p>
        )}
      </div>

      {/* Adapter Health (M17) */}
      {node.adapter_statuses && node.adapter_statuses.length > 0 && (
        <div style={{ marginBottom: "2rem" }}>
          <SectionHeader title="Adapter Health" count={node.adapter_statuses.length} />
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
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Adapter</th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Status</th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Agents</th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Last Error</th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>Last Discovery</th>
                </tr>
              </thead>
              <tbody>
                {node.adapter_statuses.map((adapter) => (
                  <AdapterRow key={adapter.adapter_type} adapter={adapter} />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Agents */}
      <div>
        <SectionHeader title="Discovered Agents" count={agents.length} />
        {agents.length === 0 ? (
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
            No agents discovered yet.
            <br />
            Agents are registered when the node&apos;s adapters run discovery.
          </div>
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
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>
                    Agent
                  </th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>
                    Status
                  </th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>
                    Runtime
                  </th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>
                    Capabilities
                  </th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>
                    Requires Approval
                  </th>
                  <th style={{ padding: "0.75rem 1rem", textAlign: "left", fontWeight: 600 }}>
                    Last Seen
                  </th>
                </tr>
              </thead>
              <tbody>
                {agents.map((agent) => (
                  <AgentRow key={agent.agent_id} agent={agent} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  );
}
