/**
 * Unit tests for apps/node capabilities (M3+)
 *
 * publishCapabilities() and discoverAndPublish() are tested with:
 *   - Stubbed global fetch for network calls
 *   - Minimal mock adapters for discovery tests
 *
 * Scenarios:
 *   publishCapabilities — request shape (URL, method, headers, payload)
 *   publishCapabilities — response fields mapped correctly
 *   publishCapabilities — non-2xx response → throws
 *   discoverAndPublish  — runs discovery then publish in sequence
 *   discoverAndPublish  — discovery failure recorded in outcomes
 *
 * Run: pnpm --filter @agentlink/node test
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AdapterBase, Agent, AgentCard } from "@agentlink/protocol";
import { RuntimeType, AgentStatus, CapabilityCategory } from "@agentlink/protocol";

import { publishCapabilities, discoverAndPublish } from "../capabilities";
import type { NodeIdentity } from "../identity";
import type { EnrollmentState } from "../enrollment";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const IDENTITY: NodeIdentity = {
  node_id: "test-node-id-456",
  public_key: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----\n",
  created_at: "2024-01-01T00:00:00.000Z",
  protocol_version: "0.1.0",
};

const ENROLLMENT: EnrollmentState = {
  node_id: IDENTITY.node_id,
  token: "test-bearer-token",
  enrolled_at: "2024-01-01T00:00:00.000Z",
  token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
};

const CONTROL_PLANE_URL = "http://localhost:8000";

const MOCK_AGENT: Agent = {
  agent_id: "agent-1",
  display_name: "Test Agent",
  role: "code_executor",
  description: "A test agent",
  runtime_type: RuntimeType.GenericRest,
  capabilities: [
    {
      capability_id: "cap-1",
      name: "execute_code",
      category: CapabilityCategory.ExecuteCode,
      description: "Executes code",
      input_schema: {},
      output_schema: {},
      requires_approval: false,
      privacy_constraints: [],
    },
  ],
  input_modes: ["text"],
  output_modes: ["text"],
  supported_task_categories: ["code"],
  requires_approval: false,
  status: AgentStatus.Available,
};

const PUBLISH_ACK = {
  capabilities_stored: 1,
  agents_stored: 1,
  agents_removed: 0,
};

// ── Mock fetch helpers ────────────────────────────────────────────────────────

function mockFetchSuccess(body: object = PUBLISH_ACK): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    })
  );
}

function mockFetchError(status: number, text: string): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status,
      json: () => Promise.reject(new Error("no json")),
      text: () => Promise.resolve(text),
    })
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ── publishCapabilities — request shape ───────────────────────────────────────

describe("publishCapabilities — request shape", () => {
  it("POSTs to /nodes/{node_id}/capabilities", async () => {
    mockFetchSuccess();

    await publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL);

    const [url] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${CONTROL_PLANE_URL}/nodes/${IDENTITY.node_id}/capabilities`);
  });

  it("uses POST method", async () => {
    mockFetchSuccess();

    await publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("POST");
  });

  it("sends Content-Type: application/json header", async () => {
    mockFetchSuccess();

    await publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("sends Authorization: Bearer header with enrollment token", async () => {
    mockFetchSuccess();

    await publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["Authorization"]).toBe(
      `Bearer ${ENROLLMENT.token}`
    );
  });

  it("payload includes agents array with agent_id mapped correctly", async () => {
    mockFetchSuccess();

    await publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.agents).toHaveLength(1);
    expect(body.agents[0].agent_id).toBe(MOCK_AGENT.agent_id);
  });

  it("payload agents include node_id from identity", async () => {
    mockFetchSuccess();

    await publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.agents[0].node_id).toBe(IDENTITY.node_id);
  });

  it("payload includes capabilities array", async () => {
    mockFetchSuccess();

    await publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.capabilities).toHaveLength(MOCK_AGENT.capabilities.length);
    expect(body.capabilities[0].capability_id).toBe(MOCK_AGENT.capabilities[0].capability_id);
  });

  it("payload includes published_at ISO timestamp", async () => {
    mockFetchSuccess();

    await publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(typeof body.published_at).toBe("string");
    expect(() => new Date(body.published_at)).not.toThrow();
  });

  it("handles empty agents array — sends empty payload", async () => {
    mockFetchSuccess({ capabilities_stored: 0, agents_stored: 0, agents_removed: 0 });

    await publishCapabilities(IDENTITY, ENROLLMENT, [], CONTROL_PLANE_URL);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.agents).toHaveLength(0);
    expect(body.capabilities).toHaveLength(0);
  });
});

// ── publishCapabilities — response mapping ────────────────────────────────────

describe("publishCapabilities — response mapping", () => {
  it("returns agents array matching the input", async () => {
    mockFetchSuccess();

    const result = await publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL);
    expect(result.agents).toHaveLength(1);
    expect(result.agents[0].agent_id).toBe(MOCK_AGENT.agent_id);
  });

  it("returns capabilitiesCount equal to total capabilities across all agents", async () => {
    mockFetchSuccess();

    const result = await publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL);
    expect(result.capabilitiesCount).toBe(MOCK_AGENT.capabilities.length);
  });

  it("returns agentsRemoved from the API response", async () => {
    mockFetchSuccess({ ...PUBLISH_ACK, agents_removed: 3 });

    const result = await publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL);
    expect(result.agentsRemoved).toBe(3);
  });
});

// ── publishCapabilities — error handling ──────────────────────────────────────

describe("publishCapabilities — error handling", () => {
  it("throws on non-2xx HTTP status", async () => {
    mockFetchError(403, "Forbidden");

    await expect(
      publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL)
    ).rejects.toThrow(/403/);
  });

  it("error message includes HTTP status code", async () => {
    mockFetchError(422, "Unprocessable Entity");

    await expect(
      publishCapabilities(IDENTITY, ENROLLMENT, [MOCK_AGENT], CONTROL_PLANE_URL)
    ).rejects.toThrow("422");
  });
});

// ── discoverAndPublish ────────────────────────────────────────────────────────

describe("discoverAndPublish — integration", () => {
  function makeAdapter(type: RuntimeType, agents: Agent[], shouldFail = false): AdapterBase {
    return {
      type,
      version: "1.0.0",
      initialize: vi.fn().mockResolvedValue(undefined),
      discoverAgents: shouldFail
        ? vi.fn().mockRejectedValue(new Error("adapter error"))
        : vi.fn().mockResolvedValue(agents),
      executeTask: vi.fn(),
      getHealth: vi.fn(),
      shutdown: vi.fn().mockResolvedValue(undefined),
    } as unknown as AdapterBase;
  }

  it("calls discoverAgents on each adapter", async () => {
    mockFetchSuccess();
    const adapter = makeAdapter(RuntimeType.GenericRest, [MOCK_AGENT]);

    await discoverAndPublish(IDENTITY, ENROLLMENT, [adapter], CONTROL_PLANE_URL);

    expect(adapter.discoverAgents).toHaveBeenCalledOnce();
  });

  it("publishes discovered agents to the control plane", async () => {
    mockFetchSuccess();
    const adapter = makeAdapter(RuntimeType.GenericRest, [MOCK_AGENT]);

    await discoverAndPublish(IDENTITY, ENROLLMENT, [adapter], CONTROL_PLANE_URL);

    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledOnce();
  });

  it("returns outcomes from the discovery phase", async () => {
    mockFetchSuccess();
    const adapter = makeAdapter(RuntimeType.GenericRest, [MOCK_AGENT]);

    const result = await discoverAndPublish(IDENTITY, ENROLLMENT, [adapter], CONTROL_PLANE_URL);

    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0].adapterType).toBe(RuntimeType.GenericRest);
    expect(result.outcomes[0].failed).toBe(false);
  });

  it("records failed adapter discovery in outcomes", async () => {
    mockFetchSuccess({ capabilities_stored: 0, agents_stored: 0, agents_removed: 0 });
    const adapter = makeAdapter(RuntimeType.GenericRest, [], true);

    const result = await discoverAndPublish(IDENTITY, ENROLLMENT, [adapter], CONTROL_PLANE_URL);

    expect(result.outcomes[0].failed).toBe(true);
    expect(typeof result.outcomes[0].error).toBe("string");
  });

  it("still calls publish even if some adapters fail", async () => {
    mockFetchSuccess({ capabilities_stored: 0, agents_stored: 0, agents_removed: 0 });
    const failingAdapter = makeAdapter(RuntimeType.GenericRest, [], true);

    await discoverAndPublish(IDENTITY, ENROLLMENT, [failingAdapter], CONTROL_PLANE_URL);

    // fetch should still be called (discoverAndPublish does not guard allFailed itself)
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledOnce();
  });

  it("returns capabilitiesCount from all healthy adapter agents", async () => {
    mockFetchSuccess({ capabilities_stored: 1, agents_stored: 1, agents_removed: 0 });
    const adapter = makeAdapter(RuntimeType.GenericRest, [MOCK_AGENT]);

    const result = await discoverAndPublish(IDENTITY, ENROLLMENT, [adapter], CONTROL_PLANE_URL);
    expect(result.capabilitiesCount).toBe(MOCK_AGENT.capabilities.length);
  });
});
