/**
 * apps/node — live runtime inventory (M12 + M17)
 *
 * RuntimeInventory is the single mutable source of truth for the node's
 * currently known agents, their adapter mappings, and per-adapter health
 * state. It is shared across three consumers:
 *
 *   discoveryScheduler  → calls inventory.updateWithOutcomes() after each republish (M17)
 *   taskPoller          → calls inventory.getAdapter() when routing a task
 *   heartbeat           → calls inventory.getAgents() + inventory.getAdapterHealthSummaries()
 *
 * Design notes:
 *  - The inventory is NOT a global singleton. It is created explicitly in
 *    index.ts and injected into each consumer. This makes dependencies visible
 *    and makes tests straightforward.
 *
 *  - updateWithOutcomes() is a synchronous, whole-set replacement. Since
 *    Node.js is single-threaded, there is no concurrent mutation risk between
 *    the setInterval callbacks used by the scheduler and consumers.
 *
 *  - updateWithOutcomes() rebuilds both the agent→adapter map and the
 *    per-adapter health map from scratch on each call.
 *
 *  - getAgents() and getAdapters() return defensive copies so callers cannot
 *    mutate internal state.
 *
 * Ownership model:
 *  - The adapters list is fixed at node startup — adapters are not hot-loaded.
 *    Only the agent list and adapter health state change over the node's lifetime.
 *  - The discovery scheduler is the only writer to the inventory.
 *    Heartbeat and task poller are read-only consumers.
 *
 * Adapter health semantics (M17):
 *  - On construction: all adapters start with lastStatus="unknown".
 *  - After each discovery run: updateWithOutcomes() sets lastStatus="ok" or
 *    lastStatus="failed" based on per-adapter outcomes.
 *  - Health state is read by heartbeat and included in the heartbeat payload
 *    so the control plane can track per-adapter health over time.
 *
 * Routing fallback:
 *  If a task specifies target_agent_id and that agent is not in the current
 *  inventory, getAdapter() returns undefined → task fails with NO_ADAPTER.
 *  If no target_agent_id is specified, getFirstAdapter() returns the first
 *  loaded adapter as a fallback (unchanged from M3 behaviour).
 */

import type { AdapterBase, Agent } from "@agentlink/protocol";
import { createLogger } from "@agentlink/utils";
import type { AdapterDiscoveryOutcome } from "./capabilities";

const logger = createLogger("node:runtime-inventory");

// ── Adapter health summary (M17) ──────────────────────────────────────────────

/**
 * Per-adapter health state as of the most recent discovery run.
 * Sent via heartbeat so the control plane can track health over time.
 */
export interface AdapterHealthSummary {
  /** The adapter's runtime type identifier. */
  adapterType: string;
  /** Number of agents returned by this adapter's last successful discovery. */
  agentCount: number;
  /**
   * Health state from the most recent discovery:
   *  ok      → discoverAgents() returned normally (even if empty — zero is valid)
   *  failed  → discoverAgents() threw; true inventory state is unknown
   *  unknown → no discovery run has completed yet for this adapter
   */
  lastStatus: "ok" | "failed" | "unknown";
  /** Error message if lastStatus=failed. */
  lastError?: string;
  /** ISO 8601 timestamp of the last discovery run for this adapter. */
  lastDiscoveryAt?: string;
}

// ── RuntimeInventory ──────────────────────────────────────────────────────────

export class RuntimeInventory {
  /** Loaded adapter instances (fixed at startup). */
  private readonly _adapters: AdapterBase[];

  /** Current known agents (replaced atomically on each update). */
  private _agents: Agent[] = [];

  /** agent_id → adapter lookup (rebuilt on each update). */
  private _adapterMap = new Map<string, AdapterBase>();

  /**
   * Per-adapter health state map (M17).
   * Key: String(adapter.type). Initialized to "unknown" in constructor;
   * updated by updateWithOutcomes() after each discovery run.
   */
  private _adapterHealth = new Map<string, AdapterHealthSummary>();

  /**
   * @param adapters       - Loaded adapter instances (fixed for the node's lifetime).
   * @param initialAgents  - Agents from the startup discovery run. May be empty
   *                         if no adapters loaded or startup discovery failed.
   */
  constructor(adapters: AdapterBase[], initialAgents: Agent[] = []) {
    this._adapters = adapters;
    this._rebuild(initialAgents);

    // Initialize all adapters with "unknown" health state.
    // updateWithOutcomes() will replace these after the first discovery run.
    for (const adapter of adapters) {
      this._adapterHealth.set(String(adapter.type), {
        adapterType: String(adapter.type),
        agentCount: 0,
        lastStatus: "unknown",
      });
    }

    logger.info("Runtime inventory initialised", {
      adapters: adapters.length,
      agents: initialAgents.length,
    });
  }

  // ── Reads ──────────────────────────────────────────────────────────────────

  /**
   * Current snapshot of all known agents.
   * Returns a copy — callers must not mutate the returned array.
   */
  getAgents(): Agent[] {
    return [...this._agents];
  }

  /**
   * Find the adapter responsible for a specific agent.
   * Returns undefined if the agent is not in the current inventory or its
   * runtime type does not match any loaded adapter.
   */
  getAdapter(agentId: string): AdapterBase | undefined {
    return this._adapterMap.get(agentId);
  }

  /**
   * All loaded adapter instances (fixed at startup).
   * Used as the fallback routing target when no target_agent_id is given.
   */
  getAdapters(): AdapterBase[] {
    return [...this._adapters];
  }

  /** Number of agents currently in the inventory. */
  get size(): number {
    return this._agents.length;
  }

  /**
   * Current per-adapter health summaries (M17).
   * Returns a copy — callers must not mutate the returned array.
   * Used by heartbeat to include adapter health in the heartbeat payload.
   */
  getAdapterHealthSummaries(): AdapterHealthSummary[] {
    return [...this._adapterHealth.values()];
  }

  // ── Write ──────────────────────────────────────────────────────────────────

  /**
   * Replace the entire agent inventory and update per-adapter health state
   * from a discovery run's per-adapter outcomes (M17).
   *
   * Called exclusively by the discovery scheduler after a successful
   * capability republish to the control plane.
   *
   * Rebuilds both the agent→adapter map and the adapter health map atomically.
   *
   * @param outcomes     - Per-adapter outcomes from runAdapterDiscovery().
   * @param discoveredAt - ISO 8601 timestamp of when the discovery run completed.
   */
  updateWithOutcomes(outcomes: AdapterDiscoveryOutcome[], discoveredAt: string): void {
    const allAgents = outcomes.flatMap((o) => o.agents);
    const before = this._agents.length;
    this._rebuild(allAgents);
    const after = this._agents.length;

    // Update health state for each adapter that participated in this run.
    for (const outcome of outcomes) {
      this._adapterHealth.set(String(outcome.adapterType), {
        adapterType: String(outcome.adapterType),
        agentCount: outcome.agents.length,
        lastStatus: outcome.failed ? "failed" : "ok",
        lastError: outcome.error,
        lastDiscoveryAt: discoveredAt,
      });
    }

    const added = after - before > 0 ? after - before : 0;
    const removed = before - after > 0 ? before - after : 0;

    logger.info("Runtime inventory updated from discovery outcomes", {
      agents_before: before,
      agents_after: after,
      added,
      removed,
      adapter_outcomes: outcomes.length,
    });
  }

  /**
   * Replace the entire agent inventory with a new set.
   *
   * @deprecated Prefer updateWithOutcomes() which also updates adapter health.
   *   Kept for backward compatibility with any callers that do not have
   *   per-adapter outcome data.
   */
  update(newAgents: Agent[]): void {
    const before = this._agents.length;
    this._rebuild(newAgents);
    const after = this._agents.length;

    const added = after - before > 0 ? after - before : 0;
    const removed = before - after > 0 ? before - after : 0;

    logger.info("Runtime inventory updated", {
      agents_before: before,
      agents_after: after,
      added,
      removed,
    });
  }

  // ── Internal ───────────────────────────────────────────────────────────────

  private _rebuild(agents: Agent[]): void {
    this._agents = [...agents];
    this._adapterMap = new Map<string, AdapterBase>();

    for (const agent of agents) {
      const adapter = this._adapters.find((a) => a.type === agent.runtime_type);
      if (adapter) {
        this._adapterMap.set(agent.agent_id, adapter);
      } else {
        logger.warn("No adapter found for agent runtime type — agent will not be routable", {
          agent_id: agent.agent_id,
          runtime_type: agent.runtime_type,
        });
      }
    }
  }
}
