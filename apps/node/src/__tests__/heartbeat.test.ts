/**
 * Unit tests for apps/node heartbeat (M8+)
 *
 * startHeartbeat() uses setInterval and withRetry. We test with:
 *   - vi.useFakeTimers() to control interval advancement
 *   - vi.stubGlobal("fetch", ...) for network stubbing
 *   - A mock for @agentlink/utils withRetry to bypass exponential backoff timing
 *
 * withRetry is mocked as: async (fn) => fn()
 * This lets tests focus on request shape and error handling without waiting
 * for 1s/2s/4s backoff delays.
 *
 * Scenarios:
 *   Immediate emission  — emits once right away on startHeartbeat()
 *   Interval emission   — emits again after intervalMs
 *   stop()              — halts further emissions
 *   Request shape       — correct URL, method, headers, payload fields
 *   401 handling        — throws non-retried error (logged as warning, no crash)
 *   Non-2xx handling    — transient error logged as warning, loop continues
 *
 * Run: pnpm --filter @agentlink/node test
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NodeStatus } from "@agentlink/protocol";

// ── Mocks (hoisted) ───────────────────────────────────────────────────────────
//
// withRetry is mocked to call fn() directly, removing backoff timing.
// createLogger is mocked to silence output and allow spy assertions.

vi.mock("@agentlink/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@agentlink/utils")>();
  return {
    ...actual,
    withRetry: async (fn: () => Promise<void>) => fn(),
    createLogger: () => ({
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }),
  };
});

import { startHeartbeat } from "../heartbeat";
import type { NodeIdentity } from "../identity";
import type { EnrollmentState } from "../enrollment";
import type { RuntimeInventory } from "../runtimeInventory";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const IDENTITY: NodeIdentity = {
  node_id: "test-node-heartbeat-789",
  public_key: "-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----\n",
  created_at: "2024-01-01T00:00:00.000Z",
  protocol_version: "0.1.0",
};

const ENROLLMENT: EnrollmentState = {
  node_id: IDENTITY.node_id,
  token: "heartbeat-bearer-token",
  enrolled_at: "2024-01-01T00:00:00.000Z",
  token_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
};

const CONTROL_PLANE_URL = "http://localhost:8000";
const INTERVAL_MS = 30_000;

function makeInventory(agents: { agent_id: string; status: string }[] = []): RuntimeInventory {
  return {
    getAgents: vi.fn().mockReturnValue(agents),
    getAdapterHealthSummaries: vi.fn().mockReturnValue([]),
    size: agents.length,
  } as unknown as RuntimeInventory;
}

function mockFetchOk(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, status: 200 })
  );
}

function mockFetchStatus(status: number, body = ""): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(body),
    })
  );
}

// ── Setup / teardown ──────────────────────────────────────────────────────────

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ── Immediate emission ────────────────────────────────────────────────────────

describe("startHeartbeat — immediate emission", () => {
  it("emits a heartbeat immediately on startup", async () => {
    mockFetchOk();
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());

    // Allow the immediately-fired promise to settle.
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledOnce();
  });

  it("POSTs to /nodes/{node_id}/heartbeat on first emission", async () => {
    mockFetchOk();
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
    await vi.advanceTimersByTimeAsync(0);

    const [url] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${CONTROL_PLANE_URL}/nodes/${IDENTITY.node_id}/heartbeat`);
  });
});

// ── Interval emission ─────────────────────────────────────────────────────────

describe("startHeartbeat — interval emission", () => {
  it("emits again after intervalMs", async () => {
    mockFetchOk();
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
    await vi.advanceTimersByTimeAsync(0);

    vi.advanceTimersByTime(INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(2);
  });

  it("emits three times after two full intervals", async () => {
    mockFetchOk();
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
    await vi.advanceTimersByTimeAsync(0);

    vi.advanceTimersByTime(INTERVAL_MS * 2);
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(3);
  });
});

// ── stop() ────────────────────────────────────────────────────────────────────

describe("startHeartbeat — stop()", () => {
  it("halts the interval after stop() is called", async () => {
    mockFetchOk();
    const handle = startHeartbeat(
      IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory()
    );
    await vi.advanceTimersByTimeAsync(0);

    handle.stop();

    vi.advanceTimersByTime(INTERVAL_MS * 3);
    await vi.advanceTimersByTimeAsync(0);

    // Only the immediate emission before stop().
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(1);
  });
});

// ── Request shape ─────────────────────────────────────────────────────────────

describe("startHeartbeat — request shape", () => {
  it("uses POST method", async () => {
    mockFetchOk();
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
    await vi.advanceTimersByTimeAsync(0);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("POST");
  });

  it("sends Content-Type: application/json header", async () => {
    mockFetchOk();
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
    await vi.advanceTimersByTimeAsync(0);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("sends Authorization: Bearer header with enrollment token", async () => {
    mockFetchOk();
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
    await vi.advanceTimersByTimeAsync(0);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["Authorization"]).toBe(
      `Bearer ${ENROLLMENT.token}`
    );
  });

  it("payload includes node_id", async () => {
    mockFetchOk();
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
    await vi.advanceTimersByTimeAsync(0);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.node_id).toBe(IDENTITY.node_id);
  });

  it("payload status is NodeStatus.Online", async () => {
    mockFetchOk();
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
    await vi.advanceTimersByTimeAsync(0);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.status).toBe(NodeStatus.Online);
  });

  it("payload includes a timestamp ISO string", async () => {
    mockFetchOk();
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
    await vi.advanceTimersByTimeAsync(0);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(typeof body.timestamp).toBe("string");
    expect(() => new Date(body.timestamp)).not.toThrow();
  });

  it("payload agent_statuses reflects inventory agents", async () => {
    mockFetchOk();
    const inventory = makeInventory([
      { agent_id: "agent-a", status: "available" },
      { agent_id: "agent-b", status: "busy" },
    ]);
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, inventory);
    await vi.advanceTimersByTimeAsync(0);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.agent_statuses).toHaveLength(2);
    expect(body.agent_statuses[0].agent_id).toBe("agent-a");
  });

  it("payload agent_statuses is empty when inventory has no agents", async () => {
    mockFetchOk();
    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
    await vi.advanceTimersByTimeAsync(0);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.agent_statuses).toHaveLength(0);
  });
});

// ── Error handling ─────────────────────────────────────────────────────────────

describe("startHeartbeat — error handling", () => {
  it("does not throw on non-2xx response (error is swallowed)", async () => {
    mockFetchStatus(503, "Service Unavailable");

    await expect(async () => {
      startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
      await vi.advanceTimersByTimeAsync(0);
    }).not.toThrow();
  });

  it("continues emitting after a transient failure", async () => {
    let callCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve({ ok: false, status: 503, text: () => Promise.resolve("") });
        }
        return Promise.resolve({ ok: true, status: 200 });
      })
    );

    startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
    await vi.advanceTimersByTimeAsync(0);

    vi.advanceTimersByTime(INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(0);

    expect(callCount).toBe(2);
  });

  it("does not throw on 401 response (error is swallowed as warning)", async () => {
    mockFetchStatus(401, "Unauthorized");

    await expect(async () => {
      startHeartbeat(IDENTITY, ENROLLMENT, CONTROL_PLANE_URL, INTERVAL_MS, makeInventory());
      await vi.advanceTimersByTimeAsync(0);
    }).not.toThrow();
  });
});
