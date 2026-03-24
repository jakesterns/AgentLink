/**
 * Unit tests for auditFreshness.ts (M80)
 *
 * Covers:
 *   FRESHNESS_POLL_INTERVAL_MS — constant shape/value assertions
 *   isFreshnessStale           — null anchor, null/missing polledId,
 *                                equal IDs, differing IDs, edge cases
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  FRESHNESS_POLL_INTERVAL_MS,
  isFreshnessStale,
} from "../auditFreshness";

// ── FRESHNESS_POLL_INTERVAL_MS ────────────────────────────────────────────────

describe("FRESHNESS_POLL_INTERVAL_MS", () => {
  it("is a positive integer", () => {
    expect(Number.isInteger(FRESHNESS_POLL_INTERVAL_MS)).toBe(true);
    expect(FRESHNESS_POLL_INTERVAL_MS).toBeGreaterThan(0);
  });

  it("equals 30 000 ms", () => {
    expect(FRESHNESS_POLL_INTERVAL_MS).toBe(30_000);
  });

  it("is at least 10 seconds (operators need time to read the page)", () => {
    expect(FRESHNESS_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(10_000);
  });

  it("is at most 5 minutes (keeps signal timely)", () => {
    expect(FRESHNESS_POLL_INTERVAL_MS).toBeLessThanOrEqual(300_000);
  });
});

// ── isFreshnessStale ──────────────────────────────────────────────────────────

describe("isFreshnessStale", () => {
  // Anchor guards

  it("returns false when anchorId is null (no baseline)", () => {
    expect(isFreshnessStale(null, "event-123")).toBe(false);
  });

  it("returns false when anchorId is null even if polledId is non-null", () => {
    expect(isFreshnessStale(null, "evt-999")).toBe(false);
  });

  // PolledId guards

  it("returns false when polledId is null (no events match filters)", () => {
    expect(isFreshnessStale("event-abc", null)).toBe(false);
  });

  it("returns false when polledId is undefined", () => {
    expect(isFreshnessStale("event-abc", undefined)).toBe(false);
  });

  it("returns false when polledId is empty string", () => {
    expect(isFreshnessStale("event-abc", "")).toBe(false);
  });

  // Both anchor and polled are present — equality

  it("returns false when anchorId equals polledId (no new events)", () => {
    expect(isFreshnessStale("event-abc", "event-abc")).toBe(false);
  });

  it("returns false when IDs are identical UUID strings", () => {
    const id = "550e8400-e29b-41d4-a716-446655440000";
    expect(isFreshnessStale(id, id)).toBe(false);
  });

  // Staleness detected

  it("returns true when polledId differs from anchorId", () => {
    expect(isFreshnessStale("event-old", "event-new")).toBe(true);
  });

  it("returns true when polledId is a newer UUID", () => {
    expect(
      isFreshnessStale(
        "550e8400-e29b-41d4-a716-000000000001",
        "550e8400-e29b-41d4-a716-000000000099",
      ),
    ).toBe(true);
  });

  it("returns true when only one character differs", () => {
    expect(isFreshnessStale("event-abc-1", "event-abc-2")).toBe(true);
  });

  it("returns true for any two distinct non-empty strings", () => {
    expect(isFreshnessStale("a", "b")).toBe(true);
  });

  // Both null

  it("returns false when both are null (no anchor, no polled)", () => {
    expect(isFreshnessStale(null, null)).toBe(false);
  });

  // Return type

  it("always returns a boolean", () => {
    expect(typeof isFreshnessStale("id-1", "id-2")).toBe("boolean");
    expect(typeof isFreshnessStale(null, null)).toBe("boolean");
    expect(typeof isFreshnessStale("id", "id")).toBe("boolean");
  });
});
