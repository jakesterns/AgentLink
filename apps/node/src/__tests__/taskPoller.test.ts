/**
 * apps/node — task poller tests (M90)
 *
 * Verifies the core task lifecycle: poll → claim → execute → submit result.
 * All I/O is mocked via vi.stubGlobal("fetch", ...). No live API required.
 *
 * Covered:
 *   - Empty task list → no further requests made
 *   - Auth header on GET tasks
 *   - Successful claim → execute → completed result
 *   - 409 Conflict on claim → silently skipped (no result submission)
 *   - No adapter found → terminal failure with code=NO_ADAPTER
 *   - AdapterError with TRANSIENT_ code → failure_class="transient"
 *   - AdapterError without TRANSIENT_ prefix → failure_class="terminal"
 *   - Pre-execution cancellation → cancelled result (not completed/failed)
 *   - Concurrency cap → second task deferred when cap is reached
 */

import type { NodeIdentity } from "../identity";
import type { EnrollmentState } from "../enrollment";
import type { RuntimeInventory } from "../runtimeInventory";
import { AdapterError } from "@agentlink/protocol";
import { startTaskPoller } from "../taskPoller";

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock("@agentlink/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@agentlink/utils")>();
  return {
    ...actual,
    createLogger: () => ({
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    }),
    // nowIso is used for artifact enrichment; keep the real implementation
    nowIso: actual.nowIso,
  };
});

// ── Fixtures ──────────────────────────────────────────────────────────────────

const IDENTITY: NodeIdentity = {
  node_id: "node-abc",
  public_key: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA...\n-----END PUBLIC KEY-----",
  created_at: "2024-01-01T00:00:00Z",
  protocol_version: "1",
};

const ENROLLMENT: EnrollmentState = {
  node_id: "node-abc",
  token: "bearer-test-token",
  enrolled_at: "2024-01-01T00:00:00Z",
  token_expires_at: "2099-01-01T00:00:00Z",
};

const BASE_TASK = {
  task_id: "task-111",
  task_type: "run_test",
  status: "pending",
  payload: { input: "hello" },
  target_agent_id: "agent-1",
  requester_node_id: "requester-node",
  created_at: "2024-01-01T00:00:00Z",
};

const CLAIM_ACK = {
  task_id: "task-111",
  node_id: "node-abc",
  claimed_at: "2024-01-01T00:00:01Z",
};

/** Build a minimal RuntimeInventory with a controllable adapter. */
function makeInventory(adapter?: Partial<{
  executeTask: () => Promise<unknown[]>;
  discoverAgents: () => Promise<unknown[]>;
}> | null): RuntimeInventory {
  const baseAdapter = {
    type: "test-adapter",
    version: "1.0.0",
    executeTask: vi.fn().mockResolvedValue([]),
    discoverAgents: vi.fn().mockResolvedValue([]),
    initialize: vi.fn().mockResolvedValue(undefined),
  };
  const resolvedAdapter = adapter === null
    ? null
    : { ...baseAdapter, ...(adapter ?? {}) };

  return {
    getAdapter: vi.fn().mockReturnValue(resolvedAdapter),
    getAdapters: vi.fn().mockReturnValue(resolvedAdapter ? [resolvedAdapter] : []),
    getAgents: vi.fn().mockReturnValue([]),
    getAdapterHealthSummaries: vi.fn().mockReturnValue([]),
    update: vi.fn(),
    updateWithOutcomes: vi.fn(),
    size: resolvedAdapter ? 1 : 0,
  } as unknown as RuntimeInventory;
}

/** Build a fetch mock that returns responses in order from the provided array. */
function mockFetchSequence(
  ...responses: Array<{ ok: boolean; status?: number; json?: () => Promise<unknown>; text?: () => Promise<string> }>
) {
  return vi.fn().mockImplementation(() => {
    const next = responses.shift();
    return Promise.resolve(next ?? { ok: true });
  });
}

/** Parse the JSON body from a fetch mock call at index. */
function bodyOf(fetchMock: ReturnType<typeof vi.fn>, callIndex: number): Record<string, unknown> {
  const opts = fetchMock.mock.calls[callIndex]?.[1] as RequestInit | undefined;
  return JSON.parse((opts?.body as string) ?? "{}");
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("startTaskPoller", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // ── No tasks ─────────────────────────────────────────────────────────────

  it("makes only the GET tasks request when the pending list is empty", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve([]) });
    const inventory = makeInventory();

    // High poll interval so interval callback never fires during the test.
    const poller = startTaskPoller(IDENTITY, ENROLLMENT, inventory, "http://localhost:8000", 99_000, 4);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    poller.stop();
  });

  // ── Auth header ───────────────────────────────────────────────────────────

  it("includes Bearer token in the GET tasks request", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve([]) });
    const poller = startTaskPoller(IDENTITY, ENROLLMENT, makeInventory(), "http://localhost:8000", 99_000, 4);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/nodes/node-abc/tasks");
    expect((opts.headers as Record<string, string>)["Authorization"]).toBe(
      "Bearer bearer-test-token"
    );

    poller.stop();
  });

  // ── Successful execution ──────────────────────────────────────────────────

  it("claims the task, executes it, and posts a completed result", async () => {
    fetchMock = mockFetchSequence(
      { ok: true, json: () => Promise.resolve([BASE_TASK]) },           // GET tasks
      { ok: true, json: () => Promise.resolve(CLAIM_ACK) },             // POST claim
      { ok: true }                                                       // POST result
    );
    vi.stubGlobal("fetch", fetchMock);

    const poller = startTaskPoller(IDENTITY, ENROLLMENT, makeInventory(), "http://localhost:8000", 99_000, 4);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    const resultUrl = fetchMock.mock.calls[2]![0] as string;
    const resultBody = bodyOf(fetchMock, 2);
    expect(resultUrl).toContain(`/tasks/${BASE_TASK.task_id}/result`);
    expect(resultBody["status"]).toBe("completed");
    expect(resultBody["error"]).toBeNull();

    poller.stop();
  });

  // ── 409 claim conflict ────────────────────────────────────────────────────

  it("silently skips a task when the claim returns 409", async () => {
    fetchMock = mockFetchSequence(
      { ok: true, json: () => Promise.resolve([BASE_TASK]) },           // GET tasks
      { ok: false, status: 409, text: () => Promise.resolve("conflict") } // POST claim → 409
    );
    vi.stubGlobal("fetch", fetchMock);

    const poller = startTaskPoller(IDENTITY, ENROLLMENT, makeInventory(), "http://localhost:8000", 99_000, 4);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // No result request after a 409
    expect(fetchMock).toHaveBeenCalledTimes(2);

    poller.stop();
  });

  // ── No adapter ────────────────────────────────────────────────────────────

  it("submits a terminal NO_ADAPTER failure when no adapter is available", async () => {
    fetchMock = mockFetchSequence(
      { ok: true, json: () => Promise.resolve([BASE_TASK]) },
      { ok: true, json: () => Promise.resolve(CLAIM_ACK) },
      { ok: true }
    );
    vi.stubGlobal("fetch", fetchMock);

    // Inventory with no adapter
    const inventory = makeInventory(null);

    const poller = startTaskPoller(IDENTITY, ENROLLMENT, inventory, "http://localhost:8000", 99_000, 4);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    const resultBody = bodyOf(fetchMock, 2);
    expect(resultBody["status"]).toBe("failed");
    expect((resultBody["error"] as Record<string, string>)["code"]).toBe("NO_ADAPTER");
    expect(resultBody["failure_class"]).toBe("terminal");

    poller.stop();
  });

  // ── Transient AdapterError ────────────────────────────────────────────────

  it("submits failure_class=transient when adapter throws TRANSIENT_ AdapterError", async () => {
    fetchMock = mockFetchSequence(
      { ok: true, json: () => Promise.resolve([BASE_TASK]) },
      { ok: true, json: () => Promise.resolve(CLAIM_ACK) },
      { ok: true }
    );
    vi.stubGlobal("fetch", fetchMock);

    const inventory = makeInventory({
      executeTask: vi.fn().mockRejectedValue(
        new AdapterError("TRANSIENT_TIMEOUT", "Request timed out")
      ),
    });

    const poller = startTaskPoller(IDENTITY, ENROLLMENT, inventory, "http://localhost:8000", 99_000, 4);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    const resultBody = bodyOf(fetchMock, 2);
    expect(resultBody["status"]).toBe("failed");
    expect(resultBody["failure_class"]).toBe("transient");

    poller.stop();
  });

  // ── Terminal AdapterError ─────────────────────────────────────────────────

  it("submits failure_class=terminal when adapter throws a non-transient AdapterError", async () => {
    fetchMock = mockFetchSequence(
      { ok: true, json: () => Promise.resolve([BASE_TASK]) },
      { ok: true, json: () => Promise.resolve(CLAIM_ACK) },
      { ok: true }
    );
    vi.stubGlobal("fetch", fetchMock);

    const inventory = makeInventory({
      executeTask: vi.fn().mockRejectedValue(
        new AdapterError("INVALID_INPUT", "Bad payload schema")
      ),
    });

    const poller = startTaskPoller(IDENTITY, ENROLLMENT, inventory, "http://localhost:8000", 99_000, 4);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    const resultBody = bodyOf(fetchMock, 2);
    expect(resultBody["status"]).toBe("failed");
    expect(resultBody["failure_class"]).toBe("terminal");

    poller.stop();
  });

  // ── Pre-execution cancellation ────────────────────────────────────────────

  it("submits a cancelled result when cancellation is signalled before execution", async () => {
    fetchMock = mockFetchSequence(
      { ok: true, json: () => Promise.resolve([BASE_TASK]) },
      { ok: true, json: () => Promise.resolve(CLAIM_ACK) },
      { ok: true }
    );
    vi.stubGlobal("fetch", fetchMock);

    const inventory = makeInventory();
    const poller = startTaskPoller(IDENTITY, ENROLLMENT, inventory, "http://localhost:8000", 99_000, 4);

    // Notify cancellation synchronously — the cycle is async, so this always
    // lands in pendingCancellations before the pre-execution check runs.
    poller.notifyTaskCancelled(BASE_TASK.task_id);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    const resultBody = bodyOf(fetchMock, 2);
    expect(resultBody["status"]).toBe("cancelled");
    // Cancelled results must not include failure_class
    expect(resultBody).not.toHaveProperty("failure_class");

    poller.stop();
  });

  // ── Concurrency cap ───────────────────────────────────────────────────────

  it("defers the second task when the concurrency cap of 1 is reached", async () => {
    const TASK_2 = { ...BASE_TASK, task_id: "task-222" };

    fetchMock = mockFetchSequence(
      { ok: true, json: () => Promise.resolve([BASE_TASK, TASK_2]) },  // GET tasks (2 returned)
      { ok: true, json: () => Promise.resolve(CLAIM_ACK) }              // POST claim for task 1 only
      // No further responses; task 2 should never be claimed this cycle
    );
    vi.stubGlobal("fetch", fetchMock);

    // executeTask never resolves — keeps task 1 active throughout the test
    const inventory = makeInventory({
      executeTask: vi.fn().mockReturnValue(new Promise(() => { /* never resolves */ })),
    });

    // cap = 1
    const poller = startTaskPoller(IDENTITY, ENROLLMENT, inventory, "http://localhost:8000", 99_000, 1);

    // Wait for GET tasks + 1 claim (task 1 only)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    // Confirm only one claim was made — task 2 was deferred
    const claimCalls = (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(
      ([url]) => url.includes("/claim")
    );
    expect(claimCalls).toHaveLength(1);
    expect(claimCalls[0]![0]).toContain(BASE_TASK.task_id);

    poller.stop();
  });
});
