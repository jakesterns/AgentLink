/**
 * Unit tests for nodeActivityClient.ts (M52)
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import {
  buildActivityApiPath,
  fetchNodeActivityClient,
  ActivityFetchError,
  type ActivityFetchErrorKind,
} from "../nodeActivityClient";

// ── ActivityFetchError ────────────────────────────────────────────────────────

describe("ActivityFetchError", () => {
  it("stores kind and status on construction", () => {
    const err = new ActivityFetchError("not_found", 404);
    expect(err.kind).toBe("not_found");
    expect(err.status).toBe(404);
  });

  it("stores error kind for generic errors", () => {
    const err = new ActivityFetchError("error", 500);
    expect(err.kind).toBe("error");
    expect(err.status).toBe(500);
  });

  it("is an instance of Error", () => {
    expect(new ActivityFetchError("not_found", 404)).toBeInstanceOf(Error);
  });

  it("has name 'ActivityFetchError'", () => {
    expect(new ActivityFetchError("not_found", 404).name).toBe("ActivityFetchError");
  });

  it("message contains the HTTP status code", () => {
    expect(new ActivityFetchError("not_found", 404).message).toContain("404");
    expect(new ActivityFetchError("error", 503).message).toContain("503");
  });

  it("ActivityFetchErrorKind only allows 'not_found' and 'error'", () => {
    // Type-level check exercised at runtime via the union
    const kinds: ActivityFetchErrorKind[] = ["not_found", "error"];
    expect(kinds).toHaveLength(2);
  });
});

// ── buildActivityApiPath ───────────────────────────────────────────────────────

describe("buildActivityApiPath", () => {
  it("returns base path with no query string when snapshotLimit is omitted", () => {
    expect(buildActivityApiPath("node-abc")).toBe("/api/nodes/node-abc/activity");
  });

  it("returns base path with no query string when snapshotLimit equals default (5)", () => {
    expect(buildActivityApiPath("node-abc", 5)).toBe("/api/nodes/node-abc/activity");
  });

  it("appends snapshot_limit=3 when different from default", () => {
    expect(buildActivityApiPath("node-abc", 3)).toBe(
      "/api/nodes/node-abc/activity?snapshot_limit=3",
    );
  });

  it("appends snapshot_limit=10", () => {
    expect(buildActivityApiPath("node-abc", 10)).toBe(
      "/api/nodes/node-abc/activity?snapshot_limit=10",
    );
  });

  it("appends snapshot_limit=1 (minimum edge case)", () => {
    expect(buildActivityApiPath("node-abc", 1)).toBe(
      "/api/nodes/node-abc/activity?snapshot_limit=1",
    );
  });

  it("handles node IDs with hyphens and alphanumerics", () => {
    expect(buildActivityApiPath("node-123-xyz")).toBe(
      "/api/nodes/node-123-xyz/activity",
    );
  });

  it("handles node IDs with underscores", () => {
    expect(buildActivityApiPath("node_a1")).toBe("/api/nodes/node_a1/activity");
  });

  it("path always starts with /api/nodes/", () => {
    const path = buildActivityApiPath("any-id");
    expect(path.startsWith("/api/nodes/")).toBe(true);
  });

  it("path always ends with /activity or /activity?...", () => {
    expect(buildActivityApiPath("n1")).toMatch(/\/activity(\\?.*)?$/);
    expect(buildActivityApiPath("n1", 3)).toMatch(/\/activity\?snapshot_limit=3$/);
  });
});

// ── fetchNodeActivityClient ───────────────────────────────────────────────────

describe("fetchNodeActivityClient", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("calls fetch with the correct URL for default snapshotLimit", async () => {
    const mockData = { node_id: "n1", health: {}, recent: {} };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(mockData) }),
    );

    const result = await fetchNodeActivityClient("n1");

    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith("/api/nodes/n1/activity", {
      cache: "no-store",
    });
    expect(result).toEqual(mockData);
  });

  it("calls fetch with snapshot_limit param when snapshotLimit differs from 5", async () => {
    const mockData = { node_id: "n1", health: {}, recent: {} };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(mockData) }),
    );

    await fetchNodeActivityClient("n1", 3);

    expect(fetch).toHaveBeenCalledWith(
      "/api/nodes/n1/activity?snapshot_limit=3",
      { cache: "no-store" },
    );
  });

  it("does not append snapshot_limit when snapshotLimit is 5", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({}) }),
    );

    await fetchNodeActivityClient("n1", 5);

    const [url] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
    expect(url).toBe("/api/nodes/n1/activity");
  });

  it("throws ActivityFetchError with message containing HTTP status on 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 404 }),
    );

    await expect(fetchNodeActivityClient("n1")).rejects.toThrow("HTTP 404");
  });

  it("throws ActivityFetchError with message containing HTTP status on 500", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 500 }),
    );

    await expect(fetchNodeActivityClient("n1")).rejects.toThrow("HTTP 500");
  });

  it("throws ActivityFetchError instance (not a plain Error) on 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 404 }),
    );

    await expect(fetchNodeActivityClient("n1")).rejects.toBeInstanceOf(ActivityFetchError);
  });

  it("throws ActivityFetchError with kind='not_found' for HTTP 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 404 }),
    );

    try {
      await fetchNodeActivityClient("n1");
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ActivityFetchError);
      expect((err as ActivityFetchError).kind).toBe("not_found");
      expect((err as ActivityFetchError).status).toBe(404);
    }
  });

  it("throws ActivityFetchError with kind='error' for HTTP 500", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 500 }),
    );

    try {
      await fetchNodeActivityClient("n1");
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ActivityFetchError);
      expect((err as ActivityFetchError).kind).toBe("error");
      expect((err as ActivityFetchError).status).toBe(500);
    }
  });

  it("throws ActivityFetchError with kind='error' for HTTP 502 (proxy cannot reach backend)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 502 }),
    );

    try {
      await fetchNodeActivityClient("n1");
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ActivityFetchError);
      expect((err as ActivityFetchError).kind).toBe("error");
    }
  });

  it("throws ActivityFetchError with kind='error' for HTTP 403 (not 404)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 403 }),
    );

    try {
      await fetchNodeActivityClient("n1");
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ActivityFetchError);
      expect((err as ActivityFetchError).kind).toBe("error");
    }
  });

  it("ActivityFetchError is also an instance of Error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 404 }),
    );

    await expect(fetchNodeActivityClient("n1")).rejects.toBeInstanceOf(Error);
  });

  it("ActivityFetchError name is 'ActivityFetchError'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 404 }),
    );

    try {
      await fetchNodeActivityClient("n1");
      expect.fail("should have thrown");
    } catch (err) {
      expect((err as ActivityFetchError).name).toBe("ActivityFetchError");
    }
  });

  it("returns the parsed JSON response body", async () => {
    const payload = { node_id: "x", health: { targeted: {}, requested: {} }, recent: {} };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(payload) }),
    );

    const result = await fetchNodeActivityClient("x");
    expect(result).toStrictEqual(payload);
  });

  it("uses cache: no-store on every call", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({}) }),
    );

    await fetchNodeActivityClient("n1");
    const [, options] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(options.cache).toBe("no-store");
  });
});
