/**
 * @agentlink/protocol — Node
 *
 * A Node is an installed AgentLink runtime on a specific device.
 * It is the primary local-first execution unit.
 *
 * Each node has a durable identity (node_id), reports its status
 * and capabilities, and maintains trust relationships with other nodes.
 *
 * Protocol version: 0.1.0
 */

import { NodeStatus, PrivacyClass } from "./enums";
import type { AgentCard } from "./agent";
import { CapabilitySummary } from "./capability";

/**
 * The full Node record as stored in the control plane registry.
 */
export interface Node {
  /** Globally unique, stable identifier for this node. */
  node_id: string;

  /** ID of the user who owns this node. */
  owner_id: string;

  /**
   * Optional organization this node belongs to.
   * Null for personal/solo installations.
   */
  org_id?: string;

  /** Human-readable name for this device (e.g., "MacBook Pro - Work"). */
  device_name: string;

  /**
   * Platform identifier.
   * Examples: "darwin", "linux", "win32"
   */
  platform: string;

  /**
   * Optional hardware profile hints used for routing decisions.
   * Example: { gpu: "RTX 4090", ram_gb: 64 }
   */
  hardware_profile?: Record<string, unknown>;

  /** Current reachability and health status of the node. */
  status: NodeStatus;

  /** Privacy setting that controls default sharing behavior. */
  privacy_mode: PrivacyClass;

  /**
   * List of adapter type identifiers installed on this node.
   * Example: ["openclaw", "generic_rest"]
   */
  installed_adapters: string[];

  /** Aggregated capability summary published by this node. */
  capabilities: CapabilitySummary;

  /** ISO 8601 timestamp of the most recent heartbeat received. */
  last_heartbeat?: string;

  /** AgentLink node software version. */
  version: string;

  /** ISO 8601 creation timestamp (set at enrollment). */
  created_at: string;

  /** ISO 8601 timestamp of last record update. */
  updated_at: string;

  /**
   * Per-adapter health state as of the last heartbeat (M17).
   * Populated when the node includes adapter_statuses in its heartbeat.
   * Null/absent if the node has not yet sent any heartbeat with health context.
   */
  adapter_statuses?: import("./heartbeat").AdapterStatusSummary[];
}

/**
 * Lightweight node reference used in routing decisions and
 * linked-node lists. Does not include capability details.
 */
export interface NodeRef {
  node_id: string;
  owner_id: string;
  device_name: string;
  status: NodeStatus;
}

/**
 * Payload sent by a node when registering with the control plane.
 *
 * Design note (local-first):
 *  The node generates its own node_id locally and sends it here.
 *  The control plane acknowledges and stores it. This preserves local-first
 *  identity ownership — the device owns its identity; the API does not assign it.
 *  The public_key acts as the cryptographic proof of identity.
 */
export interface NodeEnrollmentRequest {
  /**
   * The node's locally-generated stable identifier.
   * If provided, the API stores and uses this value.
   * The public_key must remain consistent for the same node_id.
   */
  node_id?: string;
  device_name: string;
  platform: string;
  hardware_profile?: Record<string, unknown>;
  privacy_mode: PrivacyClass;
  installed_adapters: string[];
  version: string;
  /** Ed25519 public key in PEM format (SPKI encoding). */
  public_key: string;
}

/**
 * Response from the control plane after successful enrollment.
 */
export interface NodeEnrollmentResponse {
  node_id: string;
  /** Short-lived enrollment token; exchange for a durable session credential. */
  enrollment_token: string;
  /** ISO 8601 token expiry. */
  token_expires_at: string;
}

/**
 * Payload sent by a node to publish its discovered capabilities and agents.
 * Posted after adapter initialization completes on startup.
 *
 * Capabilities are aggregated across all loaded adapters.
 * Agents are the normalized agent cards produced by adapter.discoverAgents().
 *
 * The control plane stores capabilities on the node record and upserts
 * agent cards in the agent registry.
 *
 * TODO (Phase 4): Include a signed proof of discovery (node_id + timestamp
 * signed with node's Ed25519 private key) to prevent capability spoofing.
 */
export interface CapabilityPublishRequest {
  /** Flat list of all capabilities aggregated across all loaded adapters. */
  capabilities: CapabilitySummary["capabilities"];
  /** Public-facing agent cards discovered by this node's adapters. */
  agents: AgentCard[];
  /** ISO 8601 timestamp of when discovery completed on the node. */
  published_at: string;
}

// ── Node queue-health aggregation (M48) ───────────────────────────────────────

/**
 * Aggregated queue-health bucket counts for one node relationship direction
 * (either targeted tasks or requested tasks).
 *
 * Returned by GET /nodes/{node_id}/health as part of NodeQueueHealth.
 *
 * Bucket semantics (mirror nodeQueueHealth.ts QueueHealthBucket):
 *  active         — first-attempt pending + all in-flight sub-statuses (derived by subtraction)
 *  awaiting_retry — pending after any requeue (retry_origin set; M25)
 *  failed         — failed + denied (terminal; needs operator attention)
 *  completed      — successfully completed
 *  cancelled      — operator-cancelled
 *  total          — all tasks for this node/direction (before bucket assignment)
 */
export interface NodeQueueBuckets {
  total: number;
  active: number;
  awaiting_retry: number;
  failed: number;
  completed: number;
  cancelled: number;
}

/**
 * Server-aggregated queue-health summary for a node (M48).
 *
 * Returned by GET /nodes/{node_id}/health.  Replaces the M47 12-call
 * browser-side fan-out; all aggregation happens in two SQL passes on
 * the server.
 *
 * targeted  → tasks where target_node_id   == node_id
 * requested → tasks where requester_node_id == node_id
 */
export interface NodeQueueHealth {
  node_id: string;
  targeted: NodeQueueBuckets;
  requested: NodeQueueBuckets;
}

// ── Node activity aggregation (M49/M69) ──────────────────────────────────────

/**
 * Compact task snapshot item for the node activity recent sections (M69).
 *
 * Contains only the fields needed by the /nodes/[id] operator page:
 *  - snapshot row rendering (task_type, status, requester_user_id, target_node_id, created_at)
 *  - diff/highlight logic (task_id, status)
 *  - task-detail link (task_id)
 *
 * Replaces full Task records in NodeActivity.recent to reduce the network
 * payload for GET /nodes/{node_id}/activity.
 *
 * Mirrors apps/api/app/models/node.py → NodeActivityRecentTask.
 */
export interface NodeActivityRecentTask {
  task_id: string;
  task_type: string;
  status: string;
  requester_user_id: string;
  target_node_id?: string | null;
  created_at: string;
}

/**
 * Combined queue-health summary + recent task snapshots for a node (M49).
 *
 * Returned by GET /nodes/{node_id}/activity.  Combines the M48 health
 * aggregation with the M45 snapshot data into a single server-backed
 * read path for the node detail page.
 *
 * health.targeted  → queue counts for tasks where target_node_id   == node_id
 * health.requested → queue counts for tasks where requester_node_id == node_id
 * recent.targeted  → newest-first compact snapshot items where target_node_id   == node_id
 * recent.requested → newest-first compact snapshot items where requester_node_id == node_id
 */
export interface NodeActivity {
  node_id: string;
  health: {
    targeted: NodeQueueBuckets;
    requested: NodeQueueBuckets;
  };
  recent: {
    targeted: NodeActivityRecentTask[];
    requested: NodeActivityRecentTask[];
  };
}

/**
 * Acknowledgement returned by the control plane after storing capabilities.
 */
export interface CapabilityPublishResponse {
  node_id: string;
  /** Number of capability entries stored. */
  capabilities_stored: number;
  /** Number of agent records upserted. */
  agents_stored: number;
  /**
   * Number of agent records removed because they were no longer present
   * in the published inventory (i.e., the adapter stopped reporting them).
   */
  agents_removed: number;
  /** ISO 8601 server timestamp. */
  server_time: string;
}
