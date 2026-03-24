/**
 * Unit tests for M17 adapter health semantics
 *
 * Tests:
 *  A. runAdapterDiscovery() outcome model
 *     1. successful adapter → failed=false, agents populated
 *     2. throwing adapter → failed=true, error captured, agents=[]
 *     3. mixed adapters → healthy outcomes mixed with failed outcomes
 *     4. allFailed=true when every adapter throws
 *     5. anyFailed=true when at least one adapter throws
 *     6. allFailed=false when adapter succeeds but returns 0 agents
 *     7. no adapters → allFailed=false, allAgents=[]
 *
 *  B. RuntimeInventory.updateWithOutcomes()
 *     8.  adapters initialized with "unknown" health in constructor
 *     9.  successful outcome → lastStatus="ok", agentCount correct
 *     10. failed outcome → lastStatus="failed", lastError captured
 *     11. agent list rebuilt atomically from outcomes
 *     12. getAdapterHealthSummaries() returns copy, not internal ref
 *     13. partial failure: healthy adapter health updated, failed adapter health updated
 *
 *  C. RuntimeInventory.getAdapterHealthSummaries()
 *     14. unknown adapters not overwritten if not in outcomes (no discovery yet)
 */

import { describe, it, expect, vi } from "vitest";
import { runAdapterDiscovery } from "../capabilities";
import { RuntimeInventory } from "../runtimeInventory";
import type { AdapterBase, Agent } from "@agentlink/protocol";
import { AgentStatus, RuntimeType, PrivacyClass } from "@agentlink/protocol";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeAdapter(type: RuntimeType, agentsToReturn: Agent[] | "throw" = []): AdapterBase {
  const discoverFn =
    agentsToReturn === "throw"
      ? vi.fn().mockRejectedValue(new Error(`Adapter ${type} discovery failed`))
      : vi.fn().mockResolvedValue(agentsToReturn);

  return {
    type,
    version: "0.1.0",
    initialize: vi.fn(),
    discoverAgents: discoverFn,
    executeTask: vi.fn(),
    getHealth: vi.fn(),
    shutdown: vi.fn(),
  } as unknown as AdapterBase;
}

function makeAgent(agentId: string, runtimeType: RuntimeType): Agent {
  return {
    agent_id: agentId,
    node_id: "test-node",
    display_name: agentId,
    runtime_type: runtimeType,
    capabilities: [],
    input_modes: ["text"],
    output_modes: ["text"],
    supported_task_categories: [],
    privacy_class: PrivacyClass.Internal,
    requires_approval: false,
    status: AgentStatus.Available,
  };
}

// ── A. runAdapterDiscovery() outcome model ────────────────────────────────────

describe("runAdapterDiscovery — outcome model", () => {
  it("successful adapter produces failed=false outcome with agents", async () => {
    const agent = makeAgent("agent-1", RuntimeType.GenericRest);
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent]);

    const result = await runAdapterDiscovery([adapter]);

    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]!.failed).toBe(false);
    expect(result.outcomes[0]!.agents).toEqual([agent]);
    expect(result.outcomes[0]!.error).toBeUndefined();
  });

  it("throwing adapter produces failed=true outcome with empty agents", async () => {
    const adapter = makeAdapter(RuntimeType.GenericRest, "throw");

    const result = await runAdapterDiscovery([adapter]);

    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]!.failed).toBe(true);
    expect(result.outcomes[0]!.agents).toHaveLength(0);
    expect(result.outcomes[0]!.error).toBeTruthy();
  });

  it("mixed adapters: healthy and failed outcomes coexist", async () => {
    const agent = makeAgent("agent-1", RuntimeType.GenericRest);
    const goodAdapter = makeAdapter(RuntimeType.GenericRest, [agent]);
    const badAdapter = makeAdapter(RuntimeType.OpenClaw, "throw");

    const result = await runAdapterDiscovery([goodAdapter, badAdapter]);

    expect(result.outcomes).toHaveLength(2);
    expect(result.outcomes.find((o) => o.adapterType === RuntimeType.GenericRest)!.failed).toBe(false);
    expect(result.outcomes.find((o) => o.adapterType === RuntimeType.OpenClaw)!.failed).toBe(true);
    expect(result.allAgents).toEqual([agent]);
  });

  it("allFailed=true when every adapter throws", async () => {
    const adapter1 = makeAdapter(RuntimeType.GenericRest, "throw");
    const adapter2 = makeAdapter(RuntimeType.OpenClaw, "throw");

    const result = await runAdapterDiscovery([adapter1, adapter2]);

    expect(result.allFailed).toBe(true);
    expect(result.anyFailed).toBe(true);
    expect(result.allAgents).toHaveLength(0);
  });

  it("anyFailed=true when at least one adapter throws", async () => {
    const goodAdapter = makeAdapter(RuntimeType.GenericRest, []);
    const badAdapter = makeAdapter(RuntimeType.OpenClaw, "throw");

    const result = await runAdapterDiscovery([goodAdapter, badAdapter]);

    expect(result.allFailed).toBe(false);
    expect(result.anyFailed).toBe(true);
  });

  it("allFailed=false when adapter succeeds but returns 0 agents", async () => {
    const adapter = makeAdapter(RuntimeType.GenericRest, []); // healthy, no agents

    const result = await runAdapterDiscovery([adapter]);

    expect(result.allFailed).toBe(false);
    expect(result.anyFailed).toBe(false);
    expect(result.allAgents).toHaveLength(0);
    expect(result.healthyAdapters).toBe(1);
    expect(result.failedAdapters).toBe(0);
  });

  it("no adapters returns empty result with allFailed=false", async () => {
    const result = await runAdapterDiscovery([]);

    expect(result.allFailed).toBe(false);
    expect(result.allAgents).toHaveLength(0);
    expect(result.outcomes).toHaveLength(0);
  });
});

// ── B. RuntimeInventory.updateWithOutcomes() ──────────────────────────────────

describe("RuntimeInventory — constructor adapter health init", () => {
  it("all adapters start with lastStatus=unknown", () => {
    const adapter1 = makeAdapter(RuntimeType.GenericRest);
    const adapter2 = makeAdapter(RuntimeType.OpenClaw);
    const inv = new RuntimeInventory([adapter1, adapter2]);

    const summaries = inv.getAdapterHealthSummaries();
    expect(summaries).toHaveLength(2);
    expect(summaries.every((s) => s.lastStatus === "unknown")).toBe(true);
    expect(summaries.every((s) => s.agentCount === 0)).toBe(true);
  });
});

describe("RuntimeInventory — updateWithOutcomes()", () => {
  it("successful outcome sets lastStatus=ok and agentCount", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const agent = makeAgent("agent-1", RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter]);

    inv.updateWithOutcomes(
      [{ adapterType: RuntimeType.GenericRest, agents: [agent], failed: false }],
      "2026-01-01T00:00:00Z"
    );

    const summaries = inv.getAdapterHealthSummaries();
    expect(summaries[0]!.lastStatus).toBe("ok");
    expect(summaries[0]!.agentCount).toBe(1);
    expect(summaries[0]!.lastError).toBeUndefined();
    expect(summaries[0]!.lastDiscoveryAt).toBe("2026-01-01T00:00:00Z");
  });

  it("failed outcome sets lastStatus=failed and captures error", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter]);

    inv.updateWithOutcomes(
      [{ adapterType: RuntimeType.GenericRest, agents: [], failed: true, error: "connection refused" }],
      "2026-01-01T00:00:00Z"
    );

    const summaries = inv.getAdapterHealthSummaries();
    expect(summaries[0]!.lastStatus).toBe("failed");
    expect(summaries[0]!.agentCount).toBe(0);
    expect(summaries[0]!.lastError).toBe("connection refused");
  });

  it("agent list rebuilt atomically from all outcomes", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const agent1 = makeAgent("agent-1", RuntimeType.GenericRest);
    const agent2 = makeAgent("agent-2", RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter], [agent1]);

    inv.updateWithOutcomes(
      [{ adapterType: RuntimeType.GenericRest, agents: [agent1, agent2], failed: false }],
      "2026-01-01T00:00:00Z"
    );

    expect(inv.size).toBe(2);
    expect(inv.getAdapter("agent-2")).toBe(adapter);
  });

  it("partial failure: healthy adapter health=ok, failed adapter health=failed", () => {
    const restAdapter = makeAdapter(RuntimeType.GenericRest);
    const clawAdapter = makeAdapter(RuntimeType.OpenClaw);
    const agent = makeAgent("agent-1", RuntimeType.GenericRest);
    const inv = new RuntimeInventory([restAdapter, clawAdapter]);

    inv.updateWithOutcomes(
      [
        { adapterType: RuntimeType.GenericRest, agents: [agent], failed: false },
        { adapterType: RuntimeType.OpenClaw, agents: [], failed: true, error: "timeout" },
      ],
      "2026-01-01T00:00:00Z"
    );

    const summaries = inv.getAdapterHealthSummaries();
    const restHealth = summaries.find((s) => s.adapterType === RuntimeType.GenericRest);
    const clawHealth = summaries.find((s) => s.adapterType === RuntimeType.OpenClaw);

    expect(restHealth!.lastStatus).toBe("ok");
    expect(restHealth!.agentCount).toBe(1);
    expect(clawHealth!.lastStatus).toBe("failed");
    expect(clawHealth!.lastError).toBe("timeout");
  });
});

// ── C. getAdapterHealthSummaries() ───────────────────────────────────────────

describe("RuntimeInventory — getAdapterHealthSummaries()", () => {
  it("returns a copy — mutation does not affect internal state", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter]);

    const copy = inv.getAdapterHealthSummaries();
    copy.pop();

    expect(inv.getAdapterHealthSummaries()).toHaveLength(1);
  });

  it("adapters absent from outcomes retain their previous health state", () => {
    const adapter1 = makeAdapter(RuntimeType.GenericRest);
    const adapter2 = makeAdapter(RuntimeType.OpenClaw);
    const inv = new RuntimeInventory([adapter1, adapter2]);

    // Only update adapter1 — adapter2 keeps "unknown"
    inv.updateWithOutcomes(
      [{ adapterType: RuntimeType.GenericRest, agents: [], failed: false }],
      "2026-01-01T00:00:00Z"
    );

    const summaries = inv.getAdapterHealthSummaries();
    const claw = summaries.find((s) => s.adapterType === RuntimeType.OpenClaw);
    expect(claw!.lastStatus).toBe("unknown");
  });
});
