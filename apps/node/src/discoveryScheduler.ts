/**
 * apps/node — periodic discovery scheduler (M11 + M12 + M17)
 *
 * Runs adapter discovery on a configurable interval to keep the control
 * plane's agent/capability registry fresh, even when agents start or stop
 * between node restarts.
 *
 * Change detection semantics:
 *  - A change is detected when the set of agent_ids differs from the last
 *    known set, OR when any agent's status changes.
 *  - On change: republish the full inventory immediately.
 *  - No change: skip republishing unless a forced refresh is due.
 *
 * Forced refresh:
 *  - Every forceRefreshEvery cycles, republish unconditionally.
 *  - This keeps last_discovered_at timestamps alive in the API registry
 *    even when the inventory is stable.
 *  - Set forceRefreshEvery to 0 to disable forced refreshes (only republish
 *    on actual changes). Not recommended for long-running nodes.
 *
 * Failure behavior (M17):
 *  - runAdapterDiscovery() never throws — per-adapter errors are caught and
 *    returned as failed outcomes in the DiscoveryResult.
 *  - If ALL adapters failed (result.allFailed=true): skip this cycle entirely.
 *    We cannot trust that zero agents is the true state.
 *  - If SOME adapters failed (result.anyFailed=true): log a warning and proceed
 *    with the partial inventory from healthy adapters.
 *  - If NO adapters failed and result is empty: this is a legitimate zero-agent
 *    state (user removed all agents). Allow republish.
 *  - If publishCapabilities() fails, the previous known state is preserved
 *    and the scheduler will retry on the next cycle.
 *  - Scheduler errors never crash the daemon — they are always caught.
 *
 * Lifecycle:
 *  - Started after the first successful discoverAndPublish() at startup.
 *  - Stopped on daemon shutdown via DiscoverySchedulerHandle.stop().
 *
 * Relationship to RuntimeInventory (M12 + M17):
 *  - After each successful republish the scheduler calls
 *    inventory.updateWithOutcomes() with the current per-adapter outcomes
 *    and discovery timestamp. This propagates new/removed agents AND updated
 *    adapter health state to all live consumers without requiring a node restart.
 *  - The scheduler keeps its own previousAgents for diff computation; the
 *    inventory is the shared authoritative view for all consumers.
 */

import type { AdapterBase, Agent } from "@agentlink/protocol";
import { createLogger, nowIso } from "@agentlink/utils";
import type { NodeIdentity } from "./identity";
import type { EnrollmentState } from "./enrollment";
import { runAdapterDiscovery, publishCapabilities } from "./capabilities";
import type { RuntimeInventory } from "./runtimeInventory";

const logger = createLogger("node:discovery-scheduler");

/** Returned by startDiscoveryScheduler — call stop() to halt the loop. */
export interface DiscoverySchedulerHandle {
  stop: () => void;
}

/** Describes inventory changes detected between two discovery runs. */
interface DiscoveryDiff {
  added: Agent[];
  removed: Agent[];
  statusChanged: Agent[];
  hasChanges: boolean;
}

/**
 * Compute the diff between a previous and current agent inventory.
 *
 * Compares by agent_id (set membership) and by status field.
 * Capability content changes are NOT tracked here — any capability change
 * will be reflected in the next publish via full replacement.
 */
function computeDiff(previous: Agent[], current: Agent[]): DiscoveryDiff {
  const prevMap = new Map(previous.map((a) => [a.agent_id, a]));
  const currMap = new Map(current.map((a) => [a.agent_id, a]));

  const added = current.filter((a) => !prevMap.has(a.agent_id));
  const removed = previous.filter((a) => !currMap.has(a.agent_id));
  const statusChanged = current.filter((a) => {
    const prev = prevMap.get(a.agent_id);
    return prev !== undefined && prev.status !== a.status;
  });

  return {
    added,
    removed,
    statusChanged,
    hasChanges: added.length > 0 || removed.length > 0 || statusChanged.length > 0,
  };
}

/**
 * Start the periodic discovery scheduler.
 *
 * @param identity               - Node identity (for API publish auth)
 * @param enrollment             - Current enrollment state (holds the Bearer JWT)
 * @param adapters               - Initialized adapter instances
 * @param inventory              - Shared runtime inventory (M12 + M17); updated after each
 *                                 successful republish so task poller + heartbeat see
 *                                 newly-discovered or removed agents and updated adapter
 *                                 health state immediately.
 * @param controlPlaneUrl        - Control plane API base URL
 * @param initialAgents          - Agents from the startup discoverAndPublish() call
 * @param intervalMs             - How often to run a discovery cycle (default: 120s)
 * @param forceRefreshEvery      - Republish after this many cycles even if unchanged (default: 10)
 */
export function startDiscoveryScheduler(
  identity: NodeIdentity,
  enrollment: EnrollmentState,
  adapters: AdapterBase[],
  inventory: RuntimeInventory,
  controlPlaneUrl: string,
  initialAgents: Agent[],
  intervalMs = 120_000,
  forceRefreshEvery = 10
): DiscoverySchedulerHandle {
  logger.info("Starting discovery scheduler", {
    node_id: identity.node_id,
    intervalMs,
    forceRefreshEvery,
    initialAgents: initialAgents.length,
  });

  // State tracked across cycles.
  let previousAgents = [...initialAgents];
  let cycleCount = 0;

  async function runCycle(): Promise<void> {
    cycleCount++;

    // ── Discover current state ───────────────────────────────────────────────
    // runAdapterDiscovery() never throws — per-adapter errors are caught and
    // returned as failed outcomes. The result always contains a DiscoveryResult.
    const result = await runAdapterDiscovery(adapters);

    // Guard (M17): skip this cycle if ALL adapters failed.
    // When every adapter threw, we cannot trust the current agent list — it may
    // be empty simply because all queries failed, not because agents were removed.
    // Proceeding with an empty list would wipe the control plane registry silently.
    //
    // Key distinction from the old zero-agent guard (M11):
    //  OLD: if (currentAgents.length === 0 && previousAgents.length > 0) → skip
    //  NEW: if (result.allFailed) → skip
    //
    // The new guard correctly allows:
    //  - A healthy adapter returning 0 agents (user removed all agents — legitimate)
    //  - A partial failure where some adapters failed but others returned agents
    if (result.allFailed) {
      logger.warn(
        "All adapters failed during discovery — skipping cycle to preserve registry",
        {
          cycle: cycleCount,
          failed_adapters: result.failedAdapters,
          previous_count: previousAgents.length,
        }
      );
      return;
    }

    // Warn on partial failure but continue with the healthy adapters' results.
    if (result.anyFailed) {
      logger.warn("Some adapters failed during discovery — proceeding with partial inventory", {
        cycle: cycleCount,
        healthy_adapters: result.healthyAdapters,
        failed_adapters: result.failedAdapters,
      });
    }

    const currentAgents = result.allAgents;

    // ── Change detection ─────────────────────────────────────────────────────
    const diff = computeDiff(previousAgents, currentAgents);
    const forceRefresh =
      forceRefreshEvery > 0 && cycleCount % forceRefreshEvery === 0;

    if (!diff.hasChanges && !forceRefresh) {
      logger.debug("No inventory changes detected — skipping republish", {
        cycle: cycleCount,
        agents: currentAgents.length,
      });
      return;
    }

    if (diff.hasChanges) {
      logger.info("Inventory change detected — republishing", {
        cycle: cycleCount,
        added: diff.added.map((a) => a.agent_id),
        removed: diff.removed.map((a) => a.agent_id),
        status_changed: diff.statusChanged.map((a) => `${a.agent_id}:${a.status}`),
      });
    } else {
      logger.debug("Force-refreshing inventory (scheduled republish)", {
        cycle: cycleCount,
        agents: currentAgents.length,
      });
    }

    // ── Republish ────────────────────────────────────────────────────────────
    try {
      const published = await publishCapabilities(
        identity,
        enrollment,
        currentAgents,
        controlPlaneUrl
      );
      const discoveredAt = nowIso();
      // Update our known state only after a successful publish.
      previousAgents = currentAgents;
      // Propagate new agent list and per-adapter health state to all live consumers
      // (task poller routing, heartbeat agent_statuses) via the shared
      // RuntimeInventory (M12 + M17).
      inventory.updateWithOutcomes(result.outcomes, discoveredAt);
      logger.info("Discovery republish complete", {
        cycle: cycleCount,
        agents_stored: published.agents.length,
        agents_removed: published.agentsRemoved,
        capabilities: published.capabilitiesCount,
        healthy_adapters: result.healthyAdapters,
        failed_adapters: result.failedAdapters,
      });
    } catch (err) {
      logger.warn("Discovery republish failed — previous state preserved", {
        cycle: cycleCount,
        error: err instanceof Error ? err.message : String(err),
      });
      // Do NOT update previousAgents or inventory — we'll retry the full publish next cycle.
    }
  }

  const handle = setInterval(() => { void runCycle(); }, intervalMs);

  return {
    stop: () => {
      clearInterval(handle);
      logger.info("Discovery scheduler stopped", {
        node_id: identity.node_id,
        cycles_run: cycleCount,
      });
    },
  };
}
