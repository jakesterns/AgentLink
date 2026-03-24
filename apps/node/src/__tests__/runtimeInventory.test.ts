/**
 * Unit tests for RuntimeInventory (M12 + M17)
 *
 * These tests verify the shared live routing state used by the task poller,
 * heartbeat, and discovery scheduler. All tests are pure in-memory — no
 * network calls, no timers.
 */

import { describe, it, expect, vi } from "vitest";
import { RuntimeInventory } from "../runtimeInventory";
import type { AdapterBase, Agent } from "@agentlink/protocol";
import { AgentStatus, RuntimeType, PrivacyClass } from "@agentlink/protocol";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeAdapter(type: RuntimeType): AdapterBase {
  return {
    type,
    version: "0.1.0",
    initialize: vi.fn(),
    discoverAgents: vi.fn(),
    executeTask: vi.fn(),
    getHealth: vi.fn(),
    shutdown: vi.fn(),
  } as unknown as AdapterBase;
}

function makeAgent(agentId: string, runtimeType: RuntimeType, status = AgentStatus.Available): Agent {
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
    status,
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("RuntimeInventory — initialisation", () => {
  it("starts empty when no initial agents provided", () => {
    const inv = new RuntimeInventory([]);
    expect(inv.getAgents()).toHaveLength(0);
    expect(inv.size).toBe(0);
  });

  it("populates agents from constructor initialAgents", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const agent = makeAgent("agent-1", RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter], [agent]);

    expect(inv.getAgents()).toHaveLength(1);
    expect(inv.size).toBe(1);
  });

  it("builds adapter map from initial agents", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const agent = makeAgent("agent-1", RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter], [agent]);

    expect(inv.getAdapter("agent-1")).toBe(adapter);
  });

  it("returns undefined for unknown agent_id", () => {
    const inv = new RuntimeInventory([]);
    expect(inv.getAdapter("nonexistent")).toBeUndefined();
  });
});

describe("RuntimeInventory — reads return defensive copies", () => {
  it("getAgents() returns a copy — mutation does not affect internal state", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const agent = makeAgent("agent-1", RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter], [agent]);

    const copy = inv.getAgents();
    copy.push(makeAgent("injected", RuntimeType.GenericRest));

    expect(inv.getAgents()).toHaveLength(1);
    expect(inv.size).toBe(1);
  });

  it("getAdapters() returns a copy — mutation does not affect internal state", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter], []);

    const copy = inv.getAdapters();
    copy.pop();

    expect(inv.getAdapters()).toHaveLength(1);
  });
});

describe("RuntimeInventory — routing", () => {
  it("routes agent_id to the adapter matching its runtime_type", () => {
    const restAdapter = makeAdapter(RuntimeType.GenericRest);
    const clawAdapter = makeAdapter(RuntimeType.OpenClaw);
    const restAgent = makeAgent("rest-1", RuntimeType.GenericRest);
    const clawAgent = makeAgent("claw-1", RuntimeType.OpenClaw);

    const inv = new RuntimeInventory([restAdapter, clawAdapter], [restAgent, clawAgent]);

    expect(inv.getAdapter("rest-1")).toBe(restAdapter);
    expect(inv.getAdapter("claw-1")).toBe(clawAdapter);
  });

  it("returns undefined when agent runtime_type has no matching adapter", () => {
    const restAdapter = makeAdapter(RuntimeType.GenericRest);
    const clawAgent = makeAgent("claw-1", RuntimeType.OpenClaw);

    const inv = new RuntimeInventory([restAdapter], [clawAgent]);

    expect(inv.getAdapter("claw-1")).toBeUndefined();
  });

  it("getAdapters() returns all adapters (for fallback routing when no target_agent_id)", () => {
    const restAdapter = makeAdapter(RuntimeType.GenericRest);
    const clawAdapter = makeAdapter(RuntimeType.OpenClaw);
    const inv = new RuntimeInventory([restAdapter, clawAdapter], []);

    expect(inv.getAdapters()).toHaveLength(2);
    expect(inv.getAdapters()[0]).toBe(restAdapter);
  });
});

describe("RuntimeInventory — update()", () => {
  it("replaces agent list atomically", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const agent1 = makeAgent("agent-1", RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter], [agent1]);

    const agent2 = makeAgent("agent-2", RuntimeType.GenericRest);
    inv.update([agent2]);

    expect(inv.getAgents()).toHaveLength(1);
    expect(inv.getAgents()[0]?.agent_id).toBe("agent-2");
    expect(inv.size).toBe(1);
  });

  it("rebuilds adapter map so old agent_id is no longer routable", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const agent1 = makeAgent("agent-1", RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter], [agent1]);

    inv.update([]);

    expect(inv.getAdapter("agent-1")).toBeUndefined();
    expect(inv.size).toBe(0);
  });

  it("newly-added agent becomes routable after update()", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter], []);

    expect(inv.getAdapter("new-agent")).toBeUndefined();

    inv.update([makeAgent("new-agent", RuntimeType.GenericRest)]);

    expect(inv.getAdapter("new-agent")).toBe(adapter);
  });

  it("update() with same agents preserves routing", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const agent = makeAgent("agent-1", RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter], [agent]);

    inv.update([makeAgent("agent-1", RuntimeType.GenericRest, AgentStatus.Busy)]);

    // Still routable after status-only update
    expect(inv.getAdapter("agent-1")).toBe(adapter);
    expect(inv.getAgents()[0]?.status).toBe(AgentStatus.Busy);
  });

  it("adapter list is immutable — update() cannot change loaded adapters", () => {
    const restAdapter = makeAdapter(RuntimeType.GenericRest);
    const inv = new RuntimeInventory([restAdapter], []);

    // update() replaces agents but never changes the adapter list
    inv.update([makeAgent("new-agent", RuntimeType.OpenClaw)]);

    expect(inv.getAdapters()).toHaveLength(1);
    expect(inv.getAdapters()[0]).toBe(restAdapter);
  });
});

describe("RuntimeInventory — updateWithOutcomes() (M17)", () => {
  it("rebuilds agent list from flattened outcomes", () => {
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

  it("failed outcome agents are excluded from inventory", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const agent = makeAgent("agent-1", RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter], [agent]);

    inv.updateWithOutcomes(
      [{ adapterType: RuntimeType.GenericRest, agents: [], failed: true, error: "boom" }],
      "2026-01-01T00:00:00Z"
    );

    // Failed outcome returns no agents — inventory becomes empty
    expect(inv.size).toBe(0);
  });

  it("adapter health map updated from outcomes", () => {
    const adapter = makeAdapter(RuntimeType.GenericRest);
    const inv = new RuntimeInventory([adapter]);

    expect(inv.getAdapterHealthSummaries()[0]!.lastStatus).toBe("unknown");

    inv.updateWithOutcomes(
      [{ adapterType: RuntimeType.GenericRest, agents: [], failed: false }],
      "2026-01-01T00:00:00Z"
    );

    expect(inv.getAdapterHealthSummaries()[0]!.lastStatus).toBe("ok");
    expect(inv.getAdapterHealthSummaries()[0]!.lastDiscoveryAt).toBe("2026-01-01T00:00:00Z");
  });
});
