/**
 * Unit tests for apps/node enrollment (M2+)
 *
 * ensureEnrolled() hits the network. We stub global fetch and use real temp
 * directories so file I/O is exercised without a running control plane.
 *
 * Scenarios:
 *   Cache hit         — valid enrollment.json → returns cached state, no fetch
 *   Cache expired     — token_expires_at in the past → re-enrolls via API
 *   Cache node_id mismatch — cached node_id differs from identity → re-enrolls
 *   Fresh enroll      — no enrollment.json → POSTs to /nodes/enroll, saves state
 *   Request shape     — verifies payload fields sent to control plane
 *   Non-2xx response  — API returns 4xx → throws with status in message
 *   Network failure   — fetch rejects → throws with URL in message
 *
 * Run: pnpm --filter @agentlink/node test
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { ensureEnrolled } from "../enrollment";
import type { NodeIdentity } from "../identity";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const IDENTITY: NodeIdentity = {
  node_id: "test-node-id-123",
  public_key: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----\n",
  created_at: "2024-01-01T00:00:00.000Z",
  protocol_version: "0.1.0",
};

const CONTROL_PLANE_URL = "http://localhost:8000";
const DEVICE_NAME = "test-device";

// A token that won't expire for a century.
const FAR_FUTURE_EXPIRY = new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000).toISOString();
// A token that expired in the past.
const PAST_EXPIRY = new Date(Date.now() - 1000).toISOString();

const ENROLL_RESPONSE = {
  node_id: IDENTITY.node_id,
  enrollment_token: "jwt.token.value",
  token_expires_at: FAR_FUTURE_EXPIRY,
};

// ── Temp directory helpers ────────────────────────────────────────────────────

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-enrollment-test-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ── Helper: build a mock fetch that returns a successful enroll response ──────

function mockFetchSuccess(body: object = ENROLL_RESPONSE): void {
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

function mockFetchNetworkFailure(message: string): void {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error(message)));
}

// ── Cache hit ─────────────────────────────────────────────────────────────────

describe("ensureEnrolled — cache hit (valid enrollment.json)", () => {
  it("returns cached enrollment without calling fetch", async () => {
    const cached = {
      node_id: IDENTITY.node_id,
      token: "cached-jwt",
      enrolled_at: "2024-01-01T00:00:00.000Z",
      token_expires_at: FAR_FUTURE_EXPIRY,
    };
    fs.writeFileSync(
      path.join(tmpDir, "enrollment.json"),
      JSON.stringify(cached, null, 2),
      { encoding: "utf-8", mode: 0o600 }
    );

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);

    expect(result.node_id).toBe(IDENTITY.node_id);
    expect(result.token).toBe("cached-jwt");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns the full cached EnrollmentState shape", async () => {
    const cached = {
      node_id: IDENTITY.node_id,
      token: "cached-jwt",
      enrolled_at: "2024-01-01T00:00:00.000Z",
      token_expires_at: FAR_FUTURE_EXPIRY,
    };
    fs.writeFileSync(
      path.join(tmpDir, "enrollment.json"),
      JSON.stringify(cached, null, 2),
      { encoding: "utf-8", mode: 0o600 }
    );
    vi.stubGlobal("fetch", vi.fn());

    const result = await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);
    expect(result).toMatchObject(cached);
  });
});

// ── Cache expired → re-enroll ─────────────────────────────────────────────────

describe("ensureEnrolled — expired enrollment.json", () => {
  it("calls the control plane when the cached token is expired", async () => {
    const expired = {
      node_id: IDENTITY.node_id,
      token: "expired-jwt",
      enrolled_at: "2024-01-01T00:00:00.000Z",
      token_expires_at: PAST_EXPIRY,
    };
    fs.writeFileSync(
      path.join(tmpDir, "enrollment.json"),
      JSON.stringify(expired),
      { encoding: "utf-8", mode: 0o600 }
    );
    mockFetchSuccess();

    await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);

    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledOnce();
  });

  it("returns the new token from the API (not the expired one)", async () => {
    const expired = {
      node_id: IDENTITY.node_id,
      token: "expired-jwt",
      enrolled_at: "2024-01-01T00:00:00.000Z",
      token_expires_at: PAST_EXPIRY,
    };
    fs.writeFileSync(
      path.join(tmpDir, "enrollment.json"),
      JSON.stringify(expired),
      { encoding: "utf-8", mode: 0o600 }
    );
    mockFetchSuccess();

    const result = await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);
    expect(result.token).toBe(ENROLL_RESPONSE.enrollment_token);
  });
});

// ── Cache node_id mismatch → re-enroll ────────────────────────────────────────

describe("ensureEnrolled — node_id mismatch", () => {
  it("calls the control plane when cached node_id differs from identity", async () => {
    const mismatched = {
      node_id: "different-node-id",
      token: "some-jwt",
      enrolled_at: "2024-01-01T00:00:00.000Z",
      token_expires_at: FAR_FUTURE_EXPIRY,
    };
    fs.writeFileSync(
      path.join(tmpDir, "enrollment.json"),
      JSON.stringify(mismatched),
      { encoding: "utf-8", mode: 0o600 }
    );
    mockFetchSuccess();

    await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledOnce();
  });
});

// ── Fresh enrollment (no cached state) ────────────────────────────────────────

describe("ensureEnrolled — fresh enrollment (no enrollment.json)", () => {
  it("POSTs to /nodes/enroll", async () => {
    mockFetchSuccess();

    await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);

    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${CONTROL_PLANE_URL}/nodes/enroll`);
    expect(init.method).toBe("POST");
  });

  it("sends Content-Type: application/json header", async () => {
    mockFetchSuccess();

    await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("includes node_id in the request body", async () => {
    mockFetchSuccess();

    await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.node_id).toBe(IDENTITY.node_id);
  });

  it("includes device_name in the request body", async () => {
    mockFetchSuccess();

    await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.device_name).toBe(DEVICE_NAME);
  });

  it("includes public_key in the request body", async () => {
    mockFetchSuccess();

    await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);

    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.public_key).toBe(IDENTITY.public_key);
  });

  it("returns an EnrollmentState with token from API response", async () => {
    mockFetchSuccess();

    const result = await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);

    expect(result.node_id).toBe(IDENTITY.node_id);
    expect(result.token).toBe(ENROLL_RESPONSE.enrollment_token);
    expect(result.token_expires_at).toBe(ENROLL_RESPONSE.token_expires_at);
  });

  it("persists enrollment.json after successful enrollment", async () => {
    mockFetchSuccess();

    await ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME);

    const enrollmentPath = path.join(tmpDir, "enrollment.json");
    expect(fs.existsSync(enrollmentPath)).toBe(true);
    const saved = JSON.parse(fs.readFileSync(enrollmentPath, "utf-8"));
    expect(saved.token).toBe(ENROLL_RESPONSE.enrollment_token);
  });
});

// ── Error handling ─────────────────────────────────────────────────────────────

describe("ensureEnrolled — error handling", () => {
  it("throws when the control plane returns a non-2xx response", async () => {
    mockFetchError(409, "Node already exists with different public key");

    await expect(
      ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME)
    ).rejects.toThrow(/409/);
  });

  it("error message includes the HTTP status code", async () => {
    mockFetchError(500, "Internal Server Error");

    await expect(
      ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME)
    ).rejects.toThrow("500");
  });

  it("throws when fetch rejects (network failure)", async () => {
    mockFetchNetworkFailure("ECONNREFUSED");

    await expect(
      ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME)
    ).rejects.toThrow();
  });

  it("error message includes the control plane URL on network failure", async () => {
    mockFetchNetworkFailure("connection refused");

    await expect(
      ensureEnrolled(IDENTITY, tmpDir, CONTROL_PLANE_URL, DEVICE_NAME)
    ).rejects.toThrow(CONTROL_PLANE_URL);
  });
});
