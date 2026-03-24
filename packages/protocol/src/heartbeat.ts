/**
 * @agentlink/protocol — Heartbeat
 *
 * Heartbeats are periodic presence signals sent from a node to the
 * control plane to confirm the node is alive and report its current state.
 *
 * A heartbeat is not a full Node record update — it is a lightweight
 * pulse that updates presence metadata without requiring a full
 * re-registration.
 *
 * Nodes should emit heartbeats on a regular interval (e.g., every 30s).
 * The control plane marks nodes as offline if heartbeats are missed.
 *
 * Protocol version: 0.1.0
 */

import { NodeStatus, AgentStatus } from "./enums";

/**
 * The heartbeat payload sent from a node to the control plane.
 */
export interface Heartbeat {
  /** The node emitting this heartbeat. */
  node_id: string;

  /** Current node status at time of emission. */
  status: NodeStatus;

  /**
   * Summary of agent statuses at time of heartbeat.
   * Allows the control plane to update agent availability
   * without requiring explicit per-agent updates.
   */
  agent_statuses: AgentStatusSummary[];

  /**
   * Per-adapter health state at time of heartbeat (M17).
   * Each entry reflects the most recent discovery outcome for that adapter.
   * Not required — nodes may omit this field.
   */
  adapter_statuses?: AdapterStatusSummary[];

  /**
   * Optional lightweight metrics snapshot.
   * Not required — nodes may omit this.
   */
  metrics?: NodeMetricsSnapshot;

  /** ISO 8601 timestamp of heartbeat emission. */
  timestamp: string;

  /** AgentLink node software version (for compatibility tracking). */
  version: string;
}

/**
 * A per-agent status entry included in a heartbeat.
 */
export interface AgentStatusSummary {
  agent_id: string;
  status: AgentStatus;
}

/**
 * Per-adapter discovery health summary included in a heartbeat (M17).
 * Reflects the outcome of the most recent discoverAgents() call for each adapter.
 */
export interface AdapterStatusSummary {
  /** RuntimeType value of the adapter (e.g. "generic_rest", "openclaw"). */
  adapter_type: string;
  /** Number of agents currently in this adapter's inventory. */
  agent_count: number;
  /**
   * Outcome of the last discovery attempt:
   *   "ok"      — discoverAgents() returned successfully (even if empty)
   *   "failed"  — discoverAgents() threw an error
   *   "unknown" — no discovery has run for this adapter yet
   */
  last_status: "ok" | "failed" | "unknown";
  /** Error message from the last failed discovery attempt, if applicable. */
  last_error?: string;
  /** ISO 8601 timestamp of the last discovery attempt for this adapter. */
  last_discovery_at?: string;
}

/**
 * Optional lightweight resource usage snapshot.
 * Used for routing hints and capacity awareness — not for SLA enforcement.
 */
export interface NodeMetricsSnapshot {
  /** CPU utilization as a percentage (0–100). */
  cpu_percent?: number;
  /** RAM utilization as a percentage (0–100). */
  ram_percent?: number;
  /** Available disk space in MB. */
  disk_free_mb?: number;
  /** Number of tasks currently executing on this node. */
  active_task_count?: number;
}

/**
 * Acknowledgement returned by the control plane in response to a heartbeat.
 * Carries any pending control messages the node should act on.
 */
export interface HeartbeatAck {
  node_id: string;
  /** ISO 8601 timestamp of acknowledgement. */
  ack_at: string;
  /**
   * Optional instructions for the node.
   * Examples: { action: "rotate_key" }, { action: "reload_config" }
   * Nodes must handle unknown action types gracefully (ignore + log).
   */
  pending_actions?: Array<Record<string, unknown>>;
}
