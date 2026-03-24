/**
 * apps/node — heartbeat
 *
 * Emits periodic authenticated heartbeat signals to the control plane.
 *
 * Each heartbeat:
 *  1. Builds a Heartbeat payload (status, agent statuses, timestamp)
 *  2. POSTs to /nodes/{node_id}/heartbeat with Bearer JWT
 *  3. Logs success or error
 *
 * Agent statuses are read from the RuntimeInventory on each emission (M12),
 * so the heartbeat always reflects the current discovered agent set rather
 * than the startup snapshot. If no agents are in the inventory, the heartbeat
 * sends an empty agent_statuses array.
 *
 * The loop uses withRetry (3 attempts, 1s base) for transient failures.
 * Errors are caught and logged as warnings — the node stays running.
 *
 * Emits once immediately on startup, then on every intervalMs.
 *
 * TODO (Phase 4):
 *   - Populate metrics snapshot (CPU, RAM, disk, active task count)
 *   - Process pending_actions from HeartbeatAck (requires protocol extension)
 *   - Detect 401 responses and trigger automatic re-enrollment
 */

import type { AdapterStatusSummary, AgentStatusSummary, Heartbeat } from "@agentlink/protocol";
import { NodeStatus, PROTOCOL_VERSION } from "@agentlink/protocol";
import { nowIso, withRetry, createLogger } from "@agentlink/utils";
import type { NodeIdentity } from "./identity";
import type { EnrollmentState } from "./enrollment";
import type { RuntimeInventory } from "./runtimeInventory";

const logger = createLogger("node:heartbeat");

/** Return value of startHeartbeat — call stop() to halt the loop. */
export interface HeartbeatHandle {
  stop: () => void;
}

/**
 * Start the heartbeat loop.
 *
 * @param identity         - Node's stable identity
 * @param enrollment       - Current enrollment state (holds the Bearer token)
 * @param controlPlaneUrl  - Control plane API base URL
 * @param intervalMs       - Interval between heartbeats in milliseconds
 * @param inventory        - Live runtime inventory (M12); agent_statuses are read
 *                           on each emission so new/removed agents are reflected
 *                           without a node restart.
 */
export function startHeartbeat(
  identity: NodeIdentity,
  enrollment: EnrollmentState,
  controlPlaneUrl: string,
  intervalMs: number,
  inventory: RuntimeInventory
): HeartbeatHandle {
  logger.info("Starting heartbeat loop", {
    node_id: identity.node_id,
    intervalMs,
    agent_count: inventory.size,
  });

  // Emit once immediately so the node appears online in the dashboard
  // as soon as the daemon starts, without waiting one full interval.
  void emitHeartbeat(identity, enrollment, controlPlaneUrl, inventory);

  const handle = setInterval(() => {
    void emitHeartbeat(identity, enrollment, controlPlaneUrl, inventory);
  }, intervalMs);

  return {
    stop: () => {
      clearInterval(handle);
      logger.info("Heartbeat loop stopped");
    },
  };
}

/**
 * Build and POST a single authenticated heartbeat with retry.
 *
 * Does not throw — errors are caught and logged as warnings so that
 * a temporary network failure does not take down the daemon.
 */
async function emitHeartbeat(
  identity: NodeIdentity,
  enrollment: EnrollmentState,
  controlPlaneUrl: string,
  inventory: RuntimeInventory
): Promise<void> {
  // Read current agents from the live inventory at emission time (M12).
  // This ensures agent_statuses reflects agents added or removed by the
  // discovery scheduler since the last heartbeat.
  const agentStatuses: AgentStatusSummary[] = inventory.getAgents().map((a) => ({
    agent_id: a.agent_id,
    status: a.status,
  }));

  // Read per-adapter health summaries from the live inventory (M17).
  // Maps camelCase AdapterHealthSummary → snake_case AdapterStatusSummary protocol type.
  const adapterStatuses: AdapterStatusSummary[] = inventory.getAdapterHealthSummaries().map((s) => ({
    adapter_type: s.adapterType,
    agent_count: s.agentCount,
    last_status: s.lastStatus,
    last_error: s.lastError,
    last_discovery_at: s.lastDiscoveryAt,
  }));

  const heartbeat: Heartbeat = {
    node_id: identity.node_id,
    status: NodeStatus.Online,
    agent_statuses: agentStatuses,
    adapter_statuses: adapterStatuses,
    timestamp: nowIso(),
    version: PROTOCOL_VERSION,
  };

  const url = `${controlPlaneUrl}/nodes/${identity.node_id}/heartbeat`;

  try {
    await withRetry(
      async () => {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${enrollment.token}`,
          },
          body: JSON.stringify(heartbeat),
        });

        if (response.status === 401) {
          // Do not retry on 401 — the token is invalid or expired.
          // TODO (post-MVP): Trigger automatic re-enrollment here.
          throw new Error(
            "Heartbeat rejected with 401 — enrollment token may be expired or revoked. " +
              "Delete ~/.agentlink/enrollment.json and restart to re-enroll."
          );
        }

        if (!response.ok) {
          const body = await response.text().catch(() => "");
          throw new Error(`Heartbeat HTTP ${response.status}: ${body}`);
        }
      },
      3,    // maxAttempts
      1000  // baseDelayMs (exponential: 1s, 2s, 4s)
    );

    logger.debug("Heartbeat sent successfully", {
      node_id: identity.node_id,
      timestamp: heartbeat.timestamp,
      agent_statuses: agentStatuses.length,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("Heartbeat failed — will retry on next interval", {
      error: message,
    });
  }
}
