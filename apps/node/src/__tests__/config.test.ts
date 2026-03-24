/**
 * Unit tests for apps/node config resolution (M1+)
 *
 * getNodeConfig() caches its result in a module-level variable. We use
 * vi.resetModules() in beforeEach + dynamic imports in each test so every
 * test starts with _config = null, giving fresh resolution from env vars.
 *
 * Scenarios:
 *   Default values  — no env vars → correct hardcoded defaults
 *   Env overrides   — individual env vars are parsed and applied
 *   WS URL derive   — http→ws, https→wss, WS_URL override
 *   liveDispatch    — enabled by default, disabled with LIVE_DISPATCH=false
 *   Singleton cache — loadNodeConfig called once even after repeated calls
 *
 * Run: pnpm --filter @agentlink/node test
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as os from "os";

// ── Mocks (hoisted before any import) ────────────────────────────────────────
//
// The closure variable below persists across vi.resetModules() resets because
// vi.mock factories are registered once and re-invoked on each fresh import.
// Reassigning _mockLoadNodeConfig in beforeEach updates what all subsequent
// calls to loadNodeConfig() return.

let _mockLoadNodeConfig: ReturnType<typeof vi.fn>;

vi.mock("@agentlink/config", () => ({
  loadNodeConfig: () => _mockLoadNodeConfig(),
}));

vi.mock("@agentlink/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@agentlink/utils")>();
  return {
    ...actual,
    createLogger: () => ({
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }),
  };
});

// ── Base config returned by the mocked loadNodeConfig ─────────────────────────

const BASE_CONFIG = {
  controlPlaneUrl: "http://localhost:8000",
  configDir: "/tmp/agentlink-test",
  logLevel: "info",
  heartbeatIntervalMs: 30_000,
  installedAdapters: [],
};

// ── Env var management ────────────────────────────────────────────────────────

const MANAGED_ENV_VARS = [
  "DEVICE_NAME",
  "TASK_POLL_INTERVAL_MS",
  "MAX_CONCURRENT_TASKS",
  "WS_URL",
  "LIVE_DISPATCH",
  "DISCOVERY_INTERVAL_MS",
  "DISCOVERY_FORCE_REFRESH_EVERY",
];

let savedEnvVars: Record<string, string | undefined>;

beforeEach(() => {
  // Snapshot and clear all managed env vars so defaults take effect.
  savedEnvVars = Object.fromEntries(
    MANAGED_ENV_VARS.map((k) => [k, process.env[k]]),
  );
  MANAGED_ENV_VARS.forEach((k) => delete process.env[k]);

  // Reset module registry → next dynamic import gets _config = null.
  vi.resetModules();

  // Fresh mock return value for this test.
  _mockLoadNodeConfig = vi.fn().mockReturnValue({ ...BASE_CONFIG });
});

afterEach(() => {
  // Restore saved env vars.
  MANAGED_ENV_VARS.forEach((k) => {
    if (savedEnvVars[k] !== undefined) {
      process.env[k] = savedEnvVars[k];
    } else {
      delete process.env[k];
    }
  });
});

// ── Default values ────────────────────────────────────────────────────────────

describe("getNodeConfig — default values (no env vars set)", () => {
  it("deviceName defaults to os.hostname()", async () => {
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().deviceName).toBe(os.hostname());
  });

  it("taskPollIntervalMs defaults to 15 000", async () => {
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().taskPollIntervalMs).toBe(15_000);
  });

  it("maxConcurrentTasks defaults to 4", async () => {
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().maxConcurrentTasks).toBe(4);
  });

  it("discoveryIntervalMs defaults to 120 000", async () => {
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().discoveryIntervalMs).toBe(120_000);
  });

  it("discoveryForceRefreshEvery defaults to 10", async () => {
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().discoveryForceRefreshEvery).toBe(10);
  });

  it("liveDispatchEnabled is true when LIVE_DISPATCH is not set", async () => {
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().liveDispatchEnabled).toBe(true);
  });

  it("liveDispatchWsUrl derives ws:// from http:// controlPlaneUrl", async () => {
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().liveDispatchWsUrl).toBe("ws://localhost:8000");
  });
});

// ── Environment variable overrides ────────────────────────────────────────────

describe("getNodeConfig — environment variable overrides", () => {
  it("DEVICE_NAME overrides the default hostname", async () => {
    process.env.DEVICE_NAME = "my-test-device";
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().deviceName).toBe("my-test-device");
  });

  it("TASK_POLL_INTERVAL_MS is parsed to an integer", async () => {
    process.env.TASK_POLL_INTERVAL_MS = "5000";
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().taskPollIntervalMs).toBe(5_000);
  });

  it("MAX_CONCURRENT_TASKS is parsed to an integer", async () => {
    process.env.MAX_CONCURRENT_TASKS = "8";
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().maxConcurrentTasks).toBe(8);
  });

  it("LIVE_DISPATCH=false disables the live dispatch channel", async () => {
    process.env.LIVE_DISPATCH = "false";
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().liveDispatchEnabled).toBe(false);
  });

  it("WS_URL overrides the derived WebSocket URL", async () => {
    process.env.WS_URL = "ws://custom-host:9000";
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().liveDispatchWsUrl).toBe("ws://custom-host:9000");
  });

  it("DISCOVERY_INTERVAL_MS is parsed to an integer", async () => {
    process.env.DISCOVERY_INTERVAL_MS = "60000";
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().discoveryIntervalMs).toBe(60_000);
  });

  it("DISCOVERY_FORCE_REFRESH_EVERY=0 disables forced refreshes", async () => {
    process.env.DISCOVERY_FORCE_REFRESH_EVERY = "0";
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().discoveryForceRefreshEvery).toBe(0);
  });
});

// ── WS URL derivation ─────────────────────────────────────────────────────────

describe("getNodeConfig — WebSocket URL derivation", () => {
  it("https:// controlPlaneUrl produces wss:// ws URL", async () => {
    _mockLoadNodeConfig.mockReturnValue({
      ...BASE_CONFIG,
      controlPlaneUrl: "https://api.example.com",
    });
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().liveDispatchWsUrl).toBe("wss://api.example.com");
  });

  it("http:// controlPlaneUrl with path segment produces ws:// ws URL", async () => {
    _mockLoadNodeConfig.mockReturnValue({
      ...BASE_CONFIG,
      controlPlaneUrl: "http://localhost:8000/api/v1",
    });
    const { getNodeConfig } = await import("../config");
    expect(getNodeConfig().liveDispatchWsUrl).toBe("ws://localhost:8000/api/v1");
  });
});

// ── Singleton caching ─────────────────────────────────────────────────────────

describe("getNodeConfig — singleton caching", () => {
  it("returns the same object reference on repeated calls", async () => {
    const { getNodeConfig } = await import("../config");
    const first = getNodeConfig();
    const second = getNodeConfig();
    expect(first).toBe(second);
  });

  it("calls loadNodeConfig exactly once even after many getNodeConfig() calls", async () => {
    const { getNodeConfig } = await import("../config");
    getNodeConfig();
    getNodeConfig();
    getNodeConfig();
    expect(_mockLoadNodeConfig).toHaveBeenCalledTimes(1);
  });
});
