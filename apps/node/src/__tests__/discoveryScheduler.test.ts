/**
 * Unit tests for startDiscoveryScheduler (M11 + M12 + M17)
 *
 * Verifies:
 *  - Change detection: added / removed / status-changed agents trigger republish
 *  - No-change: republish is skipped when inventory is stable
 *  - Forced refresh: republish fires unconditionally every N cycles
 *  - allFailed guard (M17): scheduler skips republish when all adapters fail
 *  - Legitimate empty state (M17): republish proceeds when adapter succeeds
 *    but returns 0 agents (user removed all agents — valid state)
 *  - inventory.updateWithOutcomes() is called after each successful publish (M17)
 *  - Failed publish: inventory is NOT updated; previousAgents preserved
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { startDiscoveryScheduler } from "../discoveryScheduler";
import { RuntimeInventory } from "../runtimeInventory";
import type { AdapterBase, Agent } from "@agentlink/protocol";
import { AgentStatus, RuntimeType, PrivacyClass } from "@agentlink/protocol";
import type { NodeIdentity } from "../identity";
import type { EnrollmentState } from "../enrollment";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeAdapter(type: RuntimeType, agentsToReturn: Agent[] = []): AdapterBase {
  return {
    type,
    version: "0.1.0",
    initialize: vi.fn(),
    discoverAgents: vi.fn().mockResolvedValue(agentsToReturn),
    executeTask: vi.fn(),
    getHealth: vi.fn(),
    shutdown: vi.fn(),
  } as unknown as AdapterBase;
}

function makeAgent(agentId: string, status = AgentStatus.Available): Agent {
  return {
    agent_id: agentId,
    node_id: "test-node",
    display_name: agentId,
    runtime_type: RuntimeType.GenericRest,
    capabilities: [],
    input_modes: ["text"],
    output_modes: ["text"],
    supported_task_categories: [],
    privacy_class: PrivacyClass.Internal,
    requires_approval: false,
    status,
  };
}

const IDENTITY: NodeIdentity = {
  node_id: "test-node-id",
  public_key: "fake-pub-key",
  created_at: "2026-01-01T00:00:00Z",
  protocol_version: "0.1.0",
};

const ENROLLMENT: EnrollmentState = {
  node_id: "test-node-id",
  token: "test-token",
  enrolled_at: "2026-01-01T00:00:00Z",
  token_expires_at: "2099-01-01T00:00:00Z",
};

const CONTROL_PLANE_URL = "http://localhost:8000";

function mockFetchSuccess(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        capabilities_stored: 0,
        agents_stored: 1,
        agents_removed: 0,
      }),
      text: async () => "",
    })
  );
}

function mockFetchFailure(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => "Internal Server Error",
    })
  );
}

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("discoveryScheduler — change detection", () => {
  it("republishes when a new agent is discovered", async () => {
    const agent1 = makeAgent("agent-1");
    const agent2 = makeAgent("agent-2");
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent1, agent2]);
    const inventory = new RuntimeInventory([adapter], [agent1]);

    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [agent1], 60_000, 0 // forceRefreshEvery=0 disables forced refresh
    );

    await vi.advanceTimersByTimeAsync(60_000);
    handle.stop();

    // fetch should have been called (POST /capabilities)
    expect(vi.mocked(fetch)).toHaveBeenCalled();
  });

  it("skips republish when no agents change", async () => {
    const agent1 = makeAgent("agent-1");
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent1]);
    const inventory = new RuntimeInventory([adapter], [agent1]);

    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [agent1], 60_000, 0
    );

    await vi.advanceTimersByTimeAsync(60_000);
    handle.stop();

    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("republishes when an agent is removed", async () => {
    const agent1 = makeAgent("agent-1");
    const agent2 = makeAgent("agent-2");
    // Adapter returns a different agent — triggers change detection
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent2]);
    const inventory = new RuntimeInventory([adapter], [agent1]);

    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [agent1], 60_000, 0
    );

    await vi.advanceTimersByTimeAsync(60_000);
    handle.stop();

    expect(vi.mocked(fetch)).toHaveBeenCalled();
  });

  it("republishes when an agent status changes", async () => {
    const agent1Available = makeAgent("agent-1", AgentStatus.Available);
    const agent1Busy = makeAgent("agent-1", AgentStatus.Busy);
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent1Busy]);
    const inventory = new RuntimeInventory([adapter], [agent1Available]);

    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [agent1Available], 60_000, 0
    );

    await vi.advanceTimersByTimeAsync(60_000);
    handle.stop();

    expect(vi.mocked(fetch)).toHaveBeenCalled();
  });
});

describe("discoveryScheduler — forced refresh", () => {
  it("republishes every N cycles even when inventory is stable", async () => {
    const agent1 = makeAgent("agent-1");
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent1]);
    const inventory = new RuntimeInventory([adapter], [agent1]);

    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [agent1], 60_000, 2 // force refresh every 2 cycles
    );

    // Advance 2 full cycles
    await vi.advanceTimersByTimeAsync(120_000);
    handle.stop();

    // Cycle 1: no changes, forceRefresh not due (1 % 2 !== 0) → skip
    // Cycle 2: no changes, forceRefresh due (2 % 2 === 0) → publish
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });
});

describe("discoveryScheduler — allFailed guard (M17)", () => {
  it("skips republish when all adapters fail (allFailed=true)", async () => {
    const agent1 = makeAgent("agent-1");
    // Adapter throws — all adapters fail
    const adapter = makeAdapter(RuntimeType.GenericRest, []);
    vi.mocked(adapter.discoverAgents).mockRejectedValue(new Error("Discovery failed"));
    const inventory = new RuntimeInventory([adapter], [agent1]);

    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [agent1], 60_000, 0
    );

    await vi.advanceTimersByTimeAsync(60_000);
    handle.stop();

    // fetch must NOT be called — allFailed guard prevented republish
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("allows republish when adapter succeeds but returns 0 agents (legitimate empty state)", async () => {
    const agent1 = makeAgent("agent-1");
    // Adapter succeeds but returns no agents — user removed all agents
    const adapter = makeAdapter(RuntimeType.GenericRest, []);
    const inventory = new RuntimeInventory([adapter], [agent1]);

    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [agent1], 60_000, 0
    );

    await vi.advanceTimersByTimeAsync(60_000);
    handle.stop();

    // fetch MUST be called — adapter succeeded (allFailed=false), change detected (agent1 removed)
    expect(vi.mocked(fetch)).toHaveBeenCalled();
  });

  it("does not guard when previous inventory was empty and adapter returns agents", async () => {
    const agent1 = makeAgent("agent-1");
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent1]);
    const inventory = new RuntimeInventory([adapter], []);

    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [], 60_000, 0
    );

    await vi.advanceTimersByTimeAsync(60_000);
    handle.stop();

    // agent1 is new vs empty previous → change detected → publish
    expect(vi.mocked(fetch)).toHaveBeenCalled();
  });
});

describe("discoveryScheduler — inventory integration (M12 + M17)", () => {
  it("calls inventory.updateWithOutcomes() with outcomes after successful publish", async () => {
    const agent1 = makeAgent("agent-1");
    const agent2 = makeAgent("agent-2");
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent1, agent2]);
    const inventory = new RuntimeInventory([adapter], [agent1]);

    const updateSpy = vi.spyOn(inventory, "updateWithOutcomes");
    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [agent1], 60_000, 0
    );

    await vi.advanceTimersByTimeAsync(60_000);
    handle.stop();

    expect(updateSpy).toHaveBeenCalledOnce();
    // Outcomes should contain the adapter's result
    const [outcomes] = updateSpy.mock.calls[0]!;
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.failed).toBe(false);
    expect(outcomes[0]!.agents).toEqual([agent1, agent2]);
  });

  it("does NOT call inventory.updateWithOutcomes() when publish fails", async () => {
    const agent1 = makeAgent("agent-1");
    const agent2 = makeAgent("agent-2");
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent1, agent2]);
    const inventory = new RuntimeInventory([adapter], [agent1]);

    const updateSpy = vi.spyOn(inventory, "updateWithOutcomes");
    mockFetchFailure();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [agent1], 60_000, 0
    );

    await vi.advanceTimersByTimeAsync(60_000);
    handle.stop();

    expect(updateSpy).not.toHaveBeenCalled();
    // Inventory should still reflect the pre-failure state
    expect(inventory.size).toBe(1);
    expect(inventory.getAgents()[0]?.agent_id).toBe("agent-1");
  });

  it("inventory reflects newly-discovered agent after successful publish", async () => {
    const agent1 = makeAgent("agent-1");
    const agent2 = makeAgent("agent-2");
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent1, agent2]);
    const inventory = new RuntimeInventory([adapter], [agent1]);

    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [agent1], 60_000, 0
    );

    expect(inventory.size).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    handle.stop();

    // After successful cycle, inventory should have both agents
    expect(inventory.size).toBe(2);
    expect(inventory.getAdapter("agent-2")).toBe(adapter);
  });

  it("adapter health updated after successful publish", async () => {
    const agent1 = makeAgent("agent-1");
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent1]);
    const inventory = new RuntimeInventory([adapter]);

    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [], 60_000, 0
    );

    await vi.advanceTimersByTimeAsync(60_000);
    handle.stop();

    const summaries = inventory.getAdapterHealthSummaries();
    expect(summaries[0]!.lastStatus).toBe("ok");
    expect(summaries[0]!.agentCount).toBe(1);
    expect(summaries[0]!.lastDiscoveryAt).toBeTruthy();
  });
});

describe("discoveryScheduler — stop()", () => {
  it("stop() prevents further cycles from running", async () => {
    const agent1 = makeAgent("agent-1");
    const agent2 = makeAgent("agent-2");
    const adapter = makeAdapter(RuntimeType.GenericRest, [agent1, agent2]);
    const inventory = new RuntimeInventory([adapter], [agent1]);

    mockFetchSuccess();

    const handle = startDiscoveryScheduler(
      IDENTITY, ENROLLMENT, [adapter], inventory, CONTROL_PLANE_URL,
      [agent1], 60_000, 0
    );

    handle.stop();
    // Advance past two cycles — should not fire after stop
    await vi.advanceTimersByTimeAsync(120_000);

    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });
});
