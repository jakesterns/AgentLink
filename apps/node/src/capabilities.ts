/**
 * apps/node — capability discovery and publication (M17)
 *
 * Aggregates capabilities and agents from all loaded adapters, then
 * publishes the inventory to the control plane via
 * POST /nodes/{node_id}/capabilities.
 *
 * This module exposes three entrypoints:
 *
 *  runAdapterDiscovery(adapters)
 *    — Queries each adapter's discoverAgents() and returns a DiscoveryResult
 *      containing per-adapter outcomes and the aggregated agent list.
 *    — Used by the discovery scheduler to check for inventory changes
 *      without triggering a publish.
 *
 *  publishCapabilities(identity, enrollment, agents, controlPlaneUrl)
 *    — Converts the Agent[] into a CapabilityPublishRequest and POSTs it
 *      to the control plane. Returns the server's CapabilityPublishAck.
 *
 *  discoverAndPublish(identity, enrollment, adapters, controlPlaneUrl)
 *    — Convenience wrapper that calls both in sequence.
 *    — Returns CapabilityPublishResult which includes per-adapter outcomes
 *      so callers can initialize health context (e.g. RuntimeInventory).
 *
 * Discovery outcome semantics (M17):
 *  - failed=false, agents.length > 0 → healthy adapter, agents found
 *  - failed=false, agents.length = 0 → healthy adapter, genuinely no agents
 *    (user may have intentionally removed all agents from that runtime)
 *  - failed=true,  agents.length = 0 → adapter threw during discovery;
 *    true inventory state is unknown — treat as transient failure
 *
 * Guard behavior (enforced by callers, not here):
 *  - If ALL adapters failed → skip republish (allFailed=true)
 *  - If SOME adapters failed → log warning, proceed with partial inventory
 *  - If NO adapters failed + result is empty → legitimate zero-agent state; allow republish
 *
 * Failure behavior:
 *  - Individual adapter failures are caught and recorded as failed outcomes.
 *    Other adapters still contribute.
 *  - If the publish POST fails, the error is re-thrown so the caller can decide
 *    whether to retry or continue without capability registration.
 *
 * TODO (Phase 4):
 *  - Sign the published payload with the node's Ed25519 private key so the
 *    API can verify authenticity of the capability claim.
 *  - Populate metrics (cpu_percent, ram_percent) in the capabilities payload.
 */

import type { AdapterBase, Agent, AgentCard } from "@agentlink/protocol";
import { RuntimeType } from "@agentlink/protocol";
import { nowIso, createLogger } from "@agentlink/utils";
import type { NodeIdentity } from "./identity";
import type { EnrollmentState } from "./enrollment";

const logger = createLogger("node:capabilities");

// ── Outcome types (M17) ───────────────────────────────────────────────────────

/**
 * The outcome of a single adapter's discoverAgents() call.
 *
 * Distinguishes two cases explicitly:
 *  - failed=false → adapter returned normally (agents may be empty — that is intentional)
 *  - failed=true  → adapter threw; true inventory state is unknown
 */
export interface AdapterDiscoveryOutcome {
  adapterType: RuntimeType;
  agents: Agent[];
  /** true if discoverAgents() threw; false if it returned normally (even if empty). */
  failed: boolean;
  /** Error message if failed=true. */
  error?: string;
}

/**
 * Aggregated result of a full discovery run across all loaded adapters.
 */
export interface DiscoveryResult {
  /** Per-adapter raw outcomes, in the order adapters were queried. */
  outcomes: AdapterDiscoveryOutcome[];
  /** Flat union of agents from all non-failed adapters. */
  allAgents: Agent[];
  /** Number of adapters that returned successfully (even if empty). */
  healthyAdapters: number;
  /** Number of adapters that threw during discoverAgents(). */
  failedAdapters: number;
  /** True when every adapter threw — overall inventory state is unreliable. */
  allFailed: boolean;
  /** True when at least one adapter threw (but others may have succeeded). */
  anyFailed: boolean;
}

// ── Summary returned after publish ───────────────────────────────────────────

/** Summary returned to the caller after successful discovery and publication. */
export interface CapabilityPublishResult {
  /** All agents published to the control plane. */
  agents: Agent[];
  /** Total number of capabilities aggregated across all agents. */
  capabilitiesCount: number;
  /** Number of agent records removed from the server (previously known, now absent). */
  agentsRemoved: number;
  /** Per-adapter discovery outcomes from this run (M17). */
  outcomes: AdapterDiscoveryOutcome[];
}

// ── Step 1: Discovery ─────────────────────────────────────────────────────────

/**
 * Query all loaded adapters for their current agent list.
 *
 * Returns a DiscoveryResult with per-adapter outcomes so callers can
 * distinguish between "healthy adapter with zero agents" (intentional) and
 * "all adapters failed" (transient failure that should not wipe the registry).
 *
 * @param adapters - Initialized adapter instances to query.
 */
export async function runAdapterDiscovery(adapters: AdapterBase[]): Promise<DiscoveryResult> {
  const outcomes: AdapterDiscoveryOutcome[] = [];

  for (const adapter of adapters) {
    try {
      const agents = await adapter.discoverAgents();
      outcomes.push({ adapterType: adapter.type, agents, failed: false });
      logger.info("Agents discovered from adapter", {
        adapter_type: adapter.type,
        count: agents.length,
      });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      outcomes.push({ adapterType: adapter.type, agents: [], failed: true, error });
      logger.warn("Agent discovery failed for adapter — skipping", {
        adapter_type: adapter.type,
        error,
      });
    }
  }

  const healthyAdapters = outcomes.filter((o) => !o.failed).length;
  const failedAdapters = outcomes.filter((o) => o.failed).length;
  const allAgents = outcomes.flatMap((o) => o.agents);

  return {
    outcomes,
    allAgents,
    healthyAdapters,
    failedAdapters,
    allFailed: adapters.length > 0 && failedAdapters === adapters.length,
    anyFailed: failedAdapters > 0,
  };
}

// ── Step 2: Publish ───────────────────────────────────────────────────────────

/**
 * Convert a discovered Agent[] into a CapabilityPublishRequest and POST it
 * to the control plane.
 *
 * @param identity        - Node identity (for node_id and future signing)
 * @param enrollment      - Current enrollment state (holds the Bearer JWT)
 * @param agents          - Agents from the discovery phase
 * @param controlPlaneUrl - Control plane API base URL
 *
 * @throws Error if the capability publication POST fails
 */
export async function publishCapabilities(
  identity: NodeIdentity,
  enrollment: EnrollmentState,
  agents: Agent[],
  controlPlaneUrl: string
): Promise<Omit<CapabilityPublishResult, "outcomes">> {
  const capabilities = agents.flatMap((a) => a.capabilities);

  const agentCards: AgentCard[] = agents.map((a) => ({
    agent_id: a.agent_id,
    node_id: identity.node_id,
    display_name: a.display_name,
    role: a.role,
    description: a.description,
    runtime_type: a.runtime_type,
    capabilities: a.capabilities,
    input_modes: a.input_modes,
    output_modes: a.output_modes,
    supported_task_categories: a.supported_task_categories,
    requires_approval: a.requires_approval,
    status: a.status,
  }));

  const payload = {
    capabilities,
    agents: agentCards,
    published_at: nowIso(),
  };

  const url = `${controlPlaneUrl}/nodes/${identity.node_id}/capabilities`;

  logger.info("Publishing capabilities to control plane", {
    node_id: identity.node_id,
    capabilities_count: capabilities.length,
    agents_count: agentCards.length,
  });

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${enrollment.token}`,
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Capability publication failed (HTTP ${response.status}): ${body}`
    );
  }

  const ack = await response.json() as {
    capabilities_stored: number;
    agents_stored: number;
    agents_removed: number;
  };

  logger.info("Capabilities published successfully", {
    node_id: identity.node_id,
    capabilities_stored: ack.capabilities_stored,
    agents_stored: ack.agents_stored,
    agents_removed: ack.agents_removed,
  });

  return {
    agents,
    capabilitiesCount: capabilities.length,
    agentsRemoved: ack.agents_removed,
  };
}

// ── Convenience wrapper ───────────────────────────────────────────────────────

/**
 * Discover agents from all loaded adapters and publish the inventory to the
 * control plane. Combines runAdapterDiscovery() + publishCapabilities().
 *
 * Returns a CapabilityPublishResult including per-adapter discovery outcomes
 * so callers (e.g. index.ts) can initialize RuntimeInventory health context.
 *
 * @param identity        - Node identity (for node_id and signing future payloads)
 * @param enrollment      - Current enrollment state (holds the Bearer JWT)
 * @param adapters        - Initialized adapter instances to query
 * @param controlPlaneUrl - Control plane API base URL
 *
 * @throws Error if the capability publication POST fails
 */
export async function discoverAndPublish(
  identity: NodeIdentity,
  enrollment: EnrollmentState,
  adapters: AdapterBase[],
  controlPlaneUrl: string
): Promise<CapabilityPublishResult> {
  const discovery = await runAdapterDiscovery(adapters);
  const published = await publishCapabilities(
    identity,
    enrollment,
    discovery.allAgents,
    controlPlaneUrl
  );
  return { ...published, outcomes: discovery.outcomes };
}
