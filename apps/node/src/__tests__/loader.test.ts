/**
 * apps/node — adapter loader tests (M90)
 *
 * Verifies the non-fatal failure model: a missing, unknown, or broken adapter
 * never crashes the node. Only successfully loaded adapters are returned.
 *
 * Adapter packages are mocked so tests run without the real stub packages
 * needing to be built or installed.
 */

import { loadAdapters } from "../adapters/loader";

// ── Module mocks ──────────────────────────────────────────────────────────────
// Both known adapter packages are mocked with minimal AdapterBase-compatible
// objects. Per-test behaviour is controlled by the vi.fn() methods below.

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

vi.mock("@agentlink/adapter-openclaw", () => {
  class MockOpenClaw {
    type = "openclaw";
    version = "0.1.0";
    async executeTask() { return []; }
    async discoverAgents() { return []; }
  }
  // initialize on prototype so per-test prototype overrides work
  (MockOpenClaw.prototype as Record<string, unknown>).initialize = vi.fn().mockResolvedValue(undefined);
  return { OpenClawAdapter: MockOpenClaw };
});

vi.mock("@agentlink/adapter-generic-rest", () => {
  class MockGenericRest {
    type = "generic_rest";
    version = "0.1.0";
    async executeTask() { return []; }
    async discoverAgents() { return []; }
  }
  // initialize on prototype so per-test prototype overrides work
  (MockGenericRest.prototype as Record<string, unknown>).initialize = vi.fn().mockResolvedValue(undefined);
  return { GenericRestAdapter: MockGenericRest };
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("loadAdapters", () => {
  it("returns an empty array immediately when the input list is empty", async () => {
    const result = await loadAdapters([]);
    expect(result).toEqual([]);
  });

  it("skips unknown adapter names without throwing", async () => {
    const result = await loadAdapters(["not_a_real_adapter"]);
    expect(result).toEqual([]);
  });

  it("loads the openclaw adapter when listed", async () => {
    const adapters = await loadAdapters(["openclaw"]);
    expect(adapters).toHaveLength(1);
    expect(adapters[0].type).toBe("openclaw");
  });

  it("loads the generic_rest adapter when listed", async () => {
    const adapters = await loadAdapters(["generic_rest"]);
    expect(adapters).toHaveLength(1);
    expect(adapters[0].type).toBe("generic_rest");
  });

  it("loads multiple known adapters in one call", async () => {
    const adapters = await loadAdapters(["openclaw", "generic_rest"]);
    expect(adapters).toHaveLength(2);
    const types = adapters.map((a) => a.type);
    expect(types).toContain("openclaw");
    expect(types).toContain("generic_rest");
  });

  it("loads known adapters and skips unknown ones in a mixed list", async () => {
    const adapters = await loadAdapters(["openclaw", "mystery_adapter", "generic_rest"]);
    expect(adapters).toHaveLength(2);
    const types = adapters.map((a) => a.type);
    expect(types).toContain("openclaw");
    expect(types).toContain("generic_rest");
  });

  it("skips an adapter whose initialize() throws without affecting others", async () => {
    // Dynamically update the mock for openclaw to fail on this test.
    // Since vi.mock runs at module eval, we import the mocked constructor
    // and override initialize() on the instance prototype indirectly via a
    // fresh vi.fn() that rejects.
    const { OpenClawAdapter } = await import("@agentlink/adapter-openclaw");
    (OpenClawAdapter.prototype as Record<string, unknown>).initialize = vi
      .fn()
      .mockRejectedValueOnce(new Error("adapter init failed"));

    const adapters = await loadAdapters(["openclaw", "generic_rest"]);
    // openclaw failed; generic_rest should still load
    expect(adapters).toHaveLength(1);
    expect(adapters[0].type).toBe("generic_rest");

    // Restore so subsequent tests are unaffected
    (OpenClawAdapter.prototype as Record<string, unknown>).initialize = vi
      .fn()
      .mockResolvedValue(undefined);
  });

  it("returns an empty array when all adapters in the list fail to initialise", async () => {
    const { OpenClawAdapter } = await import("@agentlink/adapter-openclaw");
    const { GenericRestAdapter } = await import("@agentlink/adapter-generic-rest");
    (OpenClawAdapter.prototype as Record<string, unknown>).initialize = vi
      .fn()
      .mockRejectedValue(new Error("fail"));
    (GenericRestAdapter.prototype as Record<string, unknown>).initialize = vi
      .fn()
      .mockRejectedValue(new Error("fail"));

    const adapters = await loadAdapters(["openclaw", "generic_rest"]);
    expect(adapters).toEqual([]);

    // Restore
    (OpenClawAdapter.prototype as Record<string, unknown>).initialize = vi
      .fn()
      .mockResolvedValue(undefined);
    (GenericRestAdapter.prototype as Record<string, unknown>).initialize = vi
      .fn()
      .mockResolvedValue(undefined);
  });
});
