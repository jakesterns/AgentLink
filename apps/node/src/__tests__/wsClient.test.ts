/**
 * apps/node — wsClient tests (M90)
 *
 * Verifies the core WebSocket client behaviours using a lightweight in-process
 * mock. No live network connection is required.
 *
 * Covered:
 *   - URL construction (node_id path segment, token query param)
 *   - Message routing: task_available, cancel_requested, ping, unknown type
 *   - Malformed (non-JSON) message handling — must not throw
 *   - stop() — closes the socket, prevents reconnect
 *   - Automatic reconnect after unexpected close
 */

import type { EnrollmentState } from "../enrollment";
import { startWsClient } from "../wsClient";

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
  };
});

// Minimal event-emitter substitute — no Node.js EventEmitter dependency needed.
// Implements the same .on() / .emit() / .send() / .close() surface used by wsClient.ts.
interface MockWsInstance {
  url: string;
  readyState: number;
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  on(event: string, listener: (...args: unknown[]) => void): void;
  emit(event: string, ...args: unknown[]): void;
}

let _mockWs: MockWsInstance | null = null;

vi.mock("ws", () => {
  class MockWs {
    static OPEN = 1;
    static CLOSED = 3;

    url: string;
    readyState: number;
    send: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;

    private _listeners: Map<string, Array<(...args: unknown[]) => void>> = new Map();

    constructor(url: string) {
      this.url = url;
      this.readyState = MockWs.OPEN;
      this.send = vi.fn();
      this.close = vi.fn().mockImplementation(() => {
        this.readyState = MockWs.CLOSED;
      });
      _mockWs = this as unknown as MockWsInstance;
    }

    on(event: string, listener: (...args: unknown[]) => void) {
      const listeners = this._listeners.get(event) ?? [];
      listeners.push(listener);
      this._listeners.set(event, listeners);
    }

    emit(event: string, ...args: unknown[]) {
      (this._listeners.get(event) ?? []).forEach((fn) => fn(...args));
    }
  }

  return { default: MockWs };
});

// ── Fixtures ──────────────────────────────────────────────────────────────────

const ENROLLMENT: EnrollmentState = {
  node_id: "node-1",
  token: "test-jwt",
  enrolled_at: "2024-01-01T00:00:00Z",
  token_expires_at: "2099-01-01T00:00:00Z",
};

function makePoller() {
  return {
    stop: vi.fn(),
    triggerImmediatePoll: vi.fn(),
    notifyTaskCancelled: vi.fn(),
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("startWsClient", () => {
  beforeEach(() => {
    _mockWs = null;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("connects to the correct URL including node_id and token", () => {
    const poller = makePoller();
    const handle = startWsClient("node-1", ENROLLMENT, "ws://localhost:8000", poller);

    expect(_mockWs).not.toBeNull();
    expect(_mockWs!.url).toContain("/nodes/node-1/ws");
    expect(_mockWs!.url).toContain("token=test-jwt");

    handle.stop();
  });

  it("calls triggerImmediatePoll on task_available message", () => {
    const poller = makePoller();
    const handle = startWsClient("node-1", ENROLLMENT, "ws://localhost:8000", poller);

    _mockWs!.emit("open");
    _mockWs!.emit(
      "message",
      JSON.stringify({ type: "task_available", task_id: "t-1", node_id: "node-1" })
    );

    expect(poller.triggerImmediatePoll).toHaveBeenCalledOnce();
    handle.stop();
  });

  it("calls notifyTaskCancelled with the correct task_id on cancel_requested", () => {
    const poller = makePoller();
    const handle = startWsClient("node-1", ENROLLMENT, "ws://localhost:8000", poller);

    _mockWs!.emit("open");
    _mockWs!.emit(
      "message",
      JSON.stringify({ type: "cancel_requested", task_id: "t-99", node_id: "node-1" })
    );

    expect(poller.notifyTaskCancelled).toHaveBeenCalledWith("t-99");
    handle.stop();
  });

  it("sends a pong response to a server-initiated ping", () => {
    const poller = makePoller();
    const handle = startWsClient("node-1", ENROLLMENT, "ws://localhost:8000", poller);

    _mockWs!.emit("open");
    _mockWs!.emit("message", JSON.stringify({ type: "ping" }));

    expect(_mockWs!.send).toHaveBeenCalledWith(JSON.stringify({ type: "pong" }));
    handle.stop();
  });

  it("silently ignores a pong message (no action)", () => {
    const poller = makePoller();
    const handle = startWsClient("node-1", ENROLLMENT, "ws://localhost:8000", poller);

    _mockWs!.emit("open");
    expect(() => {
      _mockWs!.emit("message", JSON.stringify({ type: "pong" }));
    }).not.toThrow();

    expect(poller.triggerImmediatePoll).not.toHaveBeenCalled();
    handle.stop();
  });

  it("does not throw on an unknown message type", () => {
    const poller = makePoller();
    const handle = startWsClient("node-1", ENROLLMENT, "ws://localhost:8000", poller);

    _mockWs!.emit("open");
    expect(() => {
      _mockWs!.emit("message", JSON.stringify({ type: "future_message_type" }));
    }).not.toThrow();

    handle.stop();
  });

  it("does not throw on a malformed (non-JSON) message", () => {
    const poller = makePoller();
    const handle = startWsClient("node-1", ENROLLMENT, "ws://localhost:8000", poller);

    _mockWs!.emit("open");
    expect(() => {
      _mockWs!.emit("message", "{not valid json{{");
    }).not.toThrow();

    handle.stop();
  });

  it("stop() closes the WebSocket", () => {
    const poller = makePoller();
    const handle = startWsClient("node-1", ENROLLMENT, "ws://localhost:8000", poller);
    const wsAtStop = _mockWs!;

    handle.stop();

    expect(wsAtStop.close).toHaveBeenCalledOnce();
  });

  it("stop() prevents reconnect after the socket closes", () => {
    const poller = makePoller();
    const handle = startWsClient("node-1", ENROLLMENT, "ws://localhost:8000", poller);
    const wsBeforeStop = _mockWs;

    handle.stop();
    // Simulate the close event arriving after stop()
    wsBeforeStop!.emit("close", 1000, Buffer.from("shutdown"));

    // Advance time past the first backoff delay
    vi.advanceTimersByTime(2000);

    // No new WebSocket should have been created
    expect(_mockWs).toBe(wsBeforeStop);
  });

  it("schedules a reconnect after an unexpected close when not stopped", () => {
    const poller = makePoller();
    const handle = startWsClient("node-1", ENROLLMENT, "ws://localhost:8000", poller);
    const firstWs = _mockWs;

    // Simulate an unexpected server-side close
    firstWs!.emit("close", 1006, Buffer.from("abnormal closure"));

    // Advance past the first reconnect backoff (1000 ms)
    vi.advanceTimersByTime(1100);

    // A new WebSocket connection should have been created
    expect(_mockWs).not.toBe(firstWs);
    expect(_mockWs).not.toBeNull();

    handle.stop();
  });
});
