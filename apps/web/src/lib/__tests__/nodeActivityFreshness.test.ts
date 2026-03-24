/**
 * Unit tests for nodeActivityFreshness.ts (M50/M53/M54/M55/M58)
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  REFRESH_INTERVAL_MS,
  STALE_THRESHOLD_MS,
  LIVE_ANNOUNCEMENT_CLEAR_MS,
  formatRefreshedAge,
  shouldAutoRefreshNodeActivity,
  getActivityRefreshState,
  formatActivityStatusLabel,
  getActivityRefreshDotColor,
  getRefreshButtonLabel,
  getRefreshButtonAriaLabel,
  getActivityStatusAnnouncement,
  shouldAnnounceActivityTransition,
  getTransitionAnnouncementText,
  getCoordinatedAnnouncement,
  type NodeActivityHealthSummary,
  type ActivityRefreshState,
  type ActivityPollErrorKind,
} from "../nodeActivityFreshness";

// ── REFRESH_INTERVAL_MS ───────────────────────────────────────────────────────

describe("REFRESH_INTERVAL_MS", () => {
  it("is a positive integer", () => {
    expect(typeof REFRESH_INTERVAL_MS).toBe("number");
    expect(Number.isInteger(REFRESH_INTERVAL_MS)).toBe(true);
    expect(REFRESH_INTERVAL_MS).toBeGreaterThan(0);
  });

  it("is between 5 and 60 seconds (operator-friendly cadence)", () => {
    expect(REFRESH_INTERVAL_MS).toBeGreaterThanOrEqual(5_000);
    expect(REFRESH_INTERVAL_MS).toBeLessThanOrEqual(60_000);
  });

  it("equals 10 000 ms by default", () => {
    expect(REFRESH_INTERVAL_MS).toBe(10_000);
  });
});

// ── formatRefreshedAge ────────────────────────────────────────────────────────

describe("formatRefreshedAge", () => {
  const BASE = 1_700_000_000_000; // fixed epoch anchor for determinism

  it('returns "just now" for 0 ms elapsed', () => {
    expect(formatRefreshedAge(BASE, BASE)).toBe("just now");
  });

  it('returns "just now" for 1 s elapsed', () => {
    expect(formatRefreshedAge(BASE, BASE + 1_000)).toBe("just now");
  });

  it('returns "just now" for exactly 4 s elapsed', () => {
    expect(formatRefreshedAge(BASE, BASE + 4_000)).toBe("just now");
  });

  it('returns "5s ago" for exactly 5 s elapsed', () => {
    expect(formatRefreshedAge(BASE, BASE + 5_000)).toBe("5s ago");
  });

  it('returns "10s ago" for 10 s elapsed', () => {
    expect(formatRefreshedAge(BASE, BASE + 10_000)).toBe("10s ago");
  });

  it('returns "30s ago" for 30 s elapsed', () => {
    expect(formatRefreshedAge(BASE, BASE + 30_000)).toBe("30s ago");
  });

  it('returns "59s ago" for 59 s elapsed', () => {
    expect(formatRefreshedAge(BASE, BASE + 59_000)).toBe("59s ago");
  });

  it('returns "1m ago" for exactly 60 s elapsed', () => {
    expect(formatRefreshedAge(BASE, BASE + 60_000)).toBe("1m ago");
  });

  it('returns "2m ago" for 120 s elapsed', () => {
    expect(formatRefreshedAge(BASE, BASE + 120_000)).toBe("2m ago");
  });

  it('returns "5m ago" for 5 min elapsed', () => {
    expect(formatRefreshedAge(BASE, BASE + 300_000)).toBe("5m ago");
  });

  it("defaults now to Date.now() when not provided (smoke test)", () => {
    const recentTs = Date.now() - 2_000; // 2 seconds ago
    const result = formatRefreshedAge(recentTs);
    // Should be "just now" since < 5 s
    expect(result).toBe("just now");
  });

  it("clamps negative diff to zero (lastRefreshedAt in the future)", () => {
    // If clock skew makes timestamp appear to be in the future, should show "just now"
    expect(formatRefreshedAge(BASE + 5_000, BASE)).toBe("just now");
  });
});

// ── shouldAutoRefreshNodeActivity ─────────────────────────────────────────────

describe("shouldAutoRefreshNodeActivity", () => {
  function makeHealth(
    targetedActive = 0,
    targetedRetry  = 0,
    requestedActive = 0,
    requestedRetry  = 0,
  ): NodeActivityHealthSummary {
    return {
      targeted:  { active: targetedActive,  awaiting_retry: targetedRetry  },
      requested: { active: requestedActive, awaiting_retry: requestedRetry },
    };
  }

  it("returns false when all counts are zero (settled node)", () => {
    expect(shouldAutoRefreshNodeActivity(makeHealth(0, 0, 0, 0))).toBe(false);
  });

  it("returns true when targeted.active > 0", () => {
    expect(shouldAutoRefreshNodeActivity(makeHealth(1, 0, 0, 0))).toBe(true);
  });

  it("returns true when targeted.awaiting_retry > 0", () => {
    expect(shouldAutoRefreshNodeActivity(makeHealth(0, 2, 0, 0))).toBe(true);
  });

  it("returns true when requested.active > 0", () => {
    expect(shouldAutoRefreshNodeActivity(makeHealth(0, 0, 3, 0))).toBe(true);
  });

  it("returns true when requested.awaiting_retry > 0", () => {
    expect(shouldAutoRefreshNodeActivity(makeHealth(0, 0, 0, 1))).toBe(true);
  });

  it("returns true when multiple fields are non-zero", () => {
    expect(shouldAutoRefreshNodeActivity(makeHealth(1, 1, 1, 1))).toBe(true);
  });

  it("returns false when only failed counts are present (no live work)", () => {
    // The health summary only exposes active + awaiting_retry — other buckets
    // (failed, completed, cancelled) are not part of the gating decision.
    // This test documents that settled-but-failed nodes don't trigger polling.
    const health: NodeActivityHealthSummary = {
      targeted:  { active: 0, awaiting_retry: 0 },
      requested: { active: 0, awaiting_retry: 0 },
    };
    expect(shouldAutoRefreshNodeActivity(health)).toBe(false);
  });

  it("returns true with only targeted.active=1 and everything else 0", () => {
    expect(shouldAutoRefreshNodeActivity(makeHealth(1))).toBe(true);
  });

  it("returns true with only requested.awaiting_retry=1", () => {
    expect(shouldAutoRefreshNodeActivity(makeHealth(0, 0, 0, 1))).toBe(true);
  });
});

// ── STALE_THRESHOLD_MS ────────────────────────────────────────────────────────

describe("STALE_THRESHOLD_MS", () => {
  it("is a positive integer", () => {
    expect(typeof STALE_THRESHOLD_MS).toBe("number");
    expect(Number.isInteger(STALE_THRESHOLD_MS)).toBe(true);
    expect(STALE_THRESHOLD_MS).toBeGreaterThan(0);
  });

  it("is greater than REFRESH_INTERVAL_MS (must cover at least one missed poll)", () => {
    expect(STALE_THRESHOLD_MS).toBeGreaterThan(REFRESH_INTERVAL_MS);
  });

  it("equals 30 000 ms (3 × REFRESH_INTERVAL_MS)", () => {
    expect(STALE_THRESHOLD_MS).toBe(30_000);
  });
});

// ── LIVE_ANNOUNCEMENT_CLEAR_MS ────────────────────────────────────────────────

describe("LIVE_ANNOUNCEMENT_CLEAR_MS", () => {
  it("is a positive integer", () => {
    expect(typeof LIVE_ANNOUNCEMENT_CLEAR_MS).toBe("number");
    expect(Number.isInteger(LIVE_ANNOUNCEMENT_CLEAR_MS)).toBe(true);
    expect(LIVE_ANNOUNCEMENT_CLEAR_MS).toBeGreaterThan(0);
  });

  it("is at least 3 000 ms (long enough for screen readers to complete a short announcement)", () => {
    expect(LIVE_ANNOUNCEMENT_CLEAR_MS).toBeGreaterThanOrEqual(3_000);
  });

  it("is at most 30 000 ms (clears well before going stale)", () => {
    // A live-region should not retain text for longer than the stale threshold —
    // that would mean the same stale message is re-read on the next focus event.
    expect(LIVE_ANNOUNCEMENT_CLEAR_MS).toBeLessThanOrEqual(30_000);
  });

  it("equals 7 000 ms", () => {
    expect(LIVE_ANNOUNCEMENT_CLEAR_MS).toBe(7_000);
  });

  it("is less than STALE_THRESHOLD_MS (region clears before stale escalation)", () => {
    expect(LIVE_ANNOUNCEMENT_CLEAR_MS).toBeLessThan(STALE_THRESHOLD_MS);
  });
});

// ── getActivityRefreshState ───────────────────────────────────────────────────

describe("getActivityRefreshState", () => {
  const BASE = 1_700_000_000_000; // fixed epoch anchor for determinism
  const RECENT = BASE;                            // just refreshed
  const OLD    = BASE - STALE_THRESHOLD_MS - 1;  // one ms beyond stale threshold

  // Helpers to keep tests readable
  function state(overrides: {
    isFetching?: boolean;
    isActive?: boolean;
    lastSuccessAt?: number;
    lastPollErrorKind?: ActivityPollErrorKind | null;
    now?: number;
  }) {
    return getActivityRefreshState({
      isFetching: false,
      isActive: true,
      lastSuccessAt: RECENT,
      lastPollErrorKind: null,
      now: BASE,
      ...overrides,
    });
  }

  // ── refreshing (highest priority) ──────────────────────────────────────────

  it('returns "refreshing" when isFetching is true', () => {
    expect(state({ isFetching: true })).toBe("refreshing");
  });

  it('returns "refreshing" even when data is stale', () => {
    expect(state({ isFetching: true, lastSuccessAt: OLD, now: BASE })).toBe("refreshing");
  });

  it('returns "refreshing" even when lastPollErrorKind is "error"', () => {
    expect(state({ isFetching: true, lastPollErrorKind: "error" })).toBe("refreshing");
  });

  it('returns "refreshing" even when lastPollErrorKind is "not_found"', () => {
    expect(state({ isFetching: true, lastPollErrorKind: "not_found" })).toBe("refreshing");
  });

  // ── removed (second priority, M54) ──────────────────────────────────────────

  it('returns "removed" when lastPollErrorKind is "not_found"', () => {
    expect(state({ lastPollErrorKind: "not_found" })).toBe("removed");
  });

  it('returns "removed" regardless of isActive when lastPollErrorKind is "not_found"', () => {
    expect(state({ isActive: false, lastPollErrorKind: "not_found" })).toBe("removed");
    expect(state({ isActive: true,  lastPollErrorKind: "not_found" })).toBe("removed");
  });

  it('returns "removed" even when data is stale (removed > stale priority)', () => {
    expect(state({ isActive: true, lastSuccessAt: OLD, now: BASE, lastPollErrorKind: "not_found" })).toBe("removed");
  });

  it('does NOT return "removed" when lastPollErrorKind is "error" (only not_found triggers removed)', () => {
    expect(state({ lastPollErrorKind: "error" })).not.toBe("removed");
  });

  it('does NOT return "removed" when lastPollErrorKind is null', () => {
    expect(state({ lastPollErrorKind: null })).not.toBe("removed");
  });

  // ── stale ───────────────────────────────────────────────────────────────────

  it('returns "stale" for active node when age > STALE_THRESHOLD_MS', () => {
    expect(state({ isActive: true, lastSuccessAt: OLD, now: BASE })).toBe("stale");
  });

  it('returns "stale" when stale even if lastPollErrorKind is null', () => {
    expect(state({ isActive: true, lastSuccessAt: OLD, now: BASE, lastPollErrorKind: null })).toBe("stale");
  });

  it('returns "stale" when stale even if lastPollErrorKind is "error" (stale takes precedence over failed)', () => {
    expect(state({ isActive: true, lastSuccessAt: OLD, now: BASE, lastPollErrorKind: "error" })).toBe("stale");
  });

  it('does NOT return "stale" at exactly the threshold (> not >=)', () => {
    // age === STALE_THRESHOLD_MS exactly should not yet be stale
    const atThreshold = BASE - STALE_THRESHOLD_MS;
    expect(state({ isActive: true, lastSuccessAt: atThreshold, now: BASE })).not.toBe("stale");
  });

  it('does NOT return "stale" for settled nodes even when age > threshold', () => {
    // Settled nodes intentionally stop polling; their age growing is expected
    expect(state({ isActive: false, lastSuccessAt: OLD, now: BASE })).toBe("settled");
  });

  // ── failed ──────────────────────────────────────────────────────────────────

  it('returns "failed" for active node when lastPollErrorKind is "error" and data is still recent', () => {
    expect(state({ isActive: true, lastSuccessAt: RECENT, lastPollErrorKind: "error" })).toBe("failed");
  });

  it('does NOT return "failed" for settled nodes even when lastPollErrorKind is "error"', () => {
    expect(state({ isActive: false, lastPollErrorKind: "error" })).toBe("settled");
  });

  // ── settled ─────────────────────────────────────────────────────────────────

  it('returns "settled" when isActive is false, no errors, data recent', () => {
    expect(state({ isActive: false })).toBe("settled");
  });

  it('returns "settled" for settled nodes regardless of lastPollErrorKind', () => {
    expect(state({ isActive: false, lastPollErrorKind: "error" })).toBe("settled");
    expect(state({ isActive: false, lastPollErrorKind: null  })).toBe("settled");
  });

  // ── live ────────────────────────────────────────────────────────────────────

  it('returns "live" for healthy active node with recent data and no errors', () => {
    expect(state({ isActive: true, lastSuccessAt: RECENT, lastPollErrorKind: null })).toBe("live");
  });

  it('returns "live" when age is exactly at stale threshold (boundary)', () => {
    const atThreshold = BASE - STALE_THRESHOLD_MS;
    expect(state({ isActive: true, lastSuccessAt: atThreshold, lastPollErrorKind: null })).toBe("live");
  });

  // ── now defaults to Date.now() ───────────────────────────────────────────────

  it("uses Date.now() when now is not provided (smoke test)", () => {
    const justNow = Date.now();
    const result = getActivityRefreshState({
      isFetching: false,
      isActive: true,
      lastSuccessAt: justNow,
      lastPollErrorKind: null,
    });
    expect(result).toBe("live");
  });
});

// ── formatActivityStatusLabel ─────────────────────────────────────────────────

describe("formatActivityStatusLabel", () => {
  it('returns "Refreshing…" for refreshing state', () => {
    expect(formatActivityStatusLabel("refreshing", "just now")).toBe("Refreshing\u2026");
  });

  it("returns live label containing age", () => {
    expect(formatActivityStatusLabel("live", "8s ago")).toBe(
      "Live activity \u00b7 refreshed 8s ago",
    );
  });

  it("returns settled label containing age", () => {
    expect(formatActivityStatusLabel("settled", "42s ago")).toBe(
      "Activity settled \u00b7 refreshed 42s ago",
    );
  });

  it("returns failed label with data-from wording containing age", () => {
    expect(formatActivityStatusLabel("failed", "24s ago")).toBe(
      "Refresh failed \u00b7 showing last successful data from 24s ago",
    );
  });

  it("returns stale label with last-successful-refresh wording containing age", () => {
    expect(formatActivityStatusLabel("stale", "2m ago")).toBe(
      "Activity stale \u00b7 last successful refresh 2m ago",
    );
  });

  it('returns "Node unavailable · showing last successful data from Xm ago" for removed with cached data', () => {
    expect(formatActivityStatusLabel("removed", "3m ago", true)).toBe(
      "Node unavailable \u00b7 showing last successful data from 3m ago",
    );
  });

  it('returns "Node unavailable" for removed with no cached data', () => {
    expect(formatActivityStatusLabel("removed", "3m ago", false)).toBe("Node unavailable");
  });

  it("removed defaults to hasCachedData=true when third arg omitted", () => {
    // Default hasCachedData=true means the age clause is included
    expect(formatActivityStatusLabel("removed", "5s ago")).toContain("5s ago");
  });

  it("refreshing label ignores the age argument", () => {
    // age is irrelevant when a fetch is in flight
    expect(formatActivityStatusLabel("refreshing", "5m ago")).toBe("Refreshing\u2026");
  });

  it("all non-refreshing, non-removed-without-cache states embed the age string verbatim", () => {
    const states: ActivityRefreshState[] = ["live", "settled", "failed", "stale"];
    const marker = "MARKER";
    for (const s of states) {
      expect(formatActivityStatusLabel(s, marker)).toContain(marker);
    }
  });

  it("removed with cached data embeds the age string verbatim", () => {
    expect(formatActivityStatusLabel("removed", "MARKER", true)).toContain("MARKER");
  });

  it("removed without cached data does NOT embed the age string", () => {
    expect(formatActivityStatusLabel("removed", "MARKER", false)).not.toContain("MARKER");
  });
});

// ── getActivityRefreshDotColor ────────────────────────────────────────────────

describe("getActivityRefreshDotColor", () => {
  it("returns a hex color string for every state", () => {
    const states: ActivityRefreshState[] = ["refreshing", "live", "settled", "failed", "stale", "removed"];
    for (const s of states) {
      const color = getActivityRefreshDotColor(s);
      expect(color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it("returns green (#22c55e) for live state", () => {
    expect(getActivityRefreshDotColor("live")).toBe("#22c55e");
  });

  it("returns gray (#6b7280) for settled state", () => {
    expect(getActivityRefreshDotColor("settled")).toBe("#6b7280");
  });

  it("returns amber (#f59e0b) for refreshing state", () => {
    expect(getActivityRefreshDotColor("refreshing")).toBe("#f59e0b");
  });

  it("returns amber (#f59e0b) for failed state (warning, not alarm)", () => {
    expect(getActivityRefreshDotColor("failed")).toBe("#f59e0b");
  });

  it("returns red (#ef4444) for stale state (escalated concern)", () => {
    expect(getActivityRefreshDotColor("stale")).toBe("#ef4444");
  });

  it("returns red (#ef4444) for removed state (node unavailable)", () => {
    expect(getActivityRefreshDotColor("removed")).toBe("#ef4444");
  });

  it("refreshing and failed share the same amber color (both are warning-level)", () => {
    expect(getActivityRefreshDotColor("refreshing")).toBe(
      getActivityRefreshDotColor("failed"),
    );
  });

  it("stale and removed share the same red color (both are high-concern)", () => {
    expect(getActivityRefreshDotColor("stale")).toBe(
      getActivityRefreshDotColor("removed"),
    );
  });

  it("live and settled are distinct colors", () => {
    expect(getActivityRefreshDotColor("live")).not.toBe(
      getActivityRefreshDotColor("settled"),
    );
  });

  it("stale is a different color from failed (escalated vs warning)", () => {
    expect(getActivityRefreshDotColor("stale")).not.toBe(
      getActivityRefreshDotColor("failed"),
    );
  });
});

// ── getRefreshButtonLabel ─────────────────────────────────────────────────────

describe("getRefreshButtonLabel", () => {
  it('returns "Refresh now" for live state', () => {
    expect(getRefreshButtonLabel("live")).toBe("Refresh now");
  });

  it('returns "Refresh now" for refreshing state', () => {
    expect(getRefreshButtonLabel("refreshing")).toBe("Refresh now");
  });

  it('returns "Refresh now" for settled state', () => {
    expect(getRefreshButtonLabel("settled")).toBe("Refresh now");
  });

  it('returns "Retry" for failed state', () => {
    expect(getRefreshButtonLabel("failed")).toBe("Retry");
  });

  it('returns "Retry" for stale state', () => {
    expect(getRefreshButtonLabel("stale")).toBe("Retry");
  });

  it('returns "Retry" for removed state', () => {
    expect(getRefreshButtonLabel("removed")).toBe("Retry");
  });

  it('returns "Refresh now" for all healthy/neutral states', () => {
    const healthyStates: ActivityRefreshState[] = ["live", "refreshing", "settled"];
    for (const s of healthyStates) {
      expect(getRefreshButtonLabel(s)).toBe("Refresh now");
    }
  });

  it('returns "Retry" for all error/degraded states', () => {
    const errorStates: ActivityRefreshState[] = ["failed", "stale", "removed"];
    for (const s of errorStates) {
      expect(getRefreshButtonLabel(s)).toBe("Retry");
    }
  });

  it("returns a non-empty string for every state", () => {
    const allStates: ActivityRefreshState[] = ["refreshing", "live", "settled", "failed", "stale", "removed"];
    for (const s of allStates) {
      expect(getRefreshButtonLabel(s).length).toBeGreaterThan(0);
    }
  });
});

// ── getRefreshButtonAriaLabel ─────────────────────────────────────────────────

describe("getRefreshButtonAriaLabel", () => {
  it('returns "Refresh node activity now" for live state', () => {
    expect(getRefreshButtonAriaLabel("live")).toBe("Refresh node activity now");
  });

  it('returns "Refresh node activity now" for refreshing state', () => {
    expect(getRefreshButtonAriaLabel("refreshing")).toBe("Refresh node activity now");
  });

  it('returns "Refresh node activity now" for settled state', () => {
    expect(getRefreshButtonAriaLabel("settled")).toBe("Refresh node activity now");
  });

  it('returns "Retry node activity refresh" for failed state', () => {
    expect(getRefreshButtonAriaLabel("failed")).toBe("Retry node activity refresh");
  });

  it('returns "Retry node activity refresh" for stale state', () => {
    expect(getRefreshButtonAriaLabel("stale")).toBe("Retry node activity refresh");
  });

  it('returns "Retry node activity refresh" for removed state', () => {
    expect(getRefreshButtonAriaLabel("removed")).toBe("Retry node activity refresh");
  });

  it("returns a non-empty string for every state", () => {
    const allStates: ActivityRefreshState[] = ["refreshing", "live", "settled", "failed", "stale", "removed"];
    for (const s of allStates) {
      expect(getRefreshButtonAriaLabel(s).length).toBeGreaterThan(0);
    }
  });

  it("aria label differs from the visible button label (adds scope context)", () => {
    // aria-label should provide more context than the terse visible label
    const allStates: ActivityRefreshState[] = ["refreshing", "live", "settled", "failed", "stale", "removed"];
    for (const s of allStates) {
      expect(getRefreshButtonAriaLabel(s)).not.toBe(getRefreshButtonLabel(s));
    }
  });

  it("healthy states share the same aria label", () => {
    expect(getRefreshButtonAriaLabel("live")).toBe(getRefreshButtonAriaLabel("refreshing"));
    expect(getRefreshButtonAriaLabel("live")).toBe(getRefreshButtonAriaLabel("settled"));
  });

  it("error/degraded states share the same aria label", () => {
    expect(getRefreshButtonAriaLabel("failed")).toBe(getRefreshButtonAriaLabel("stale"));
    expect(getRefreshButtonAriaLabel("failed")).toBe(getRefreshButtonAriaLabel("removed"));
  });

  it("aria labels for healthy vs error states are distinct", () => {
    expect(getRefreshButtonAriaLabel("live")).not.toBe(getRefreshButtonAriaLabel("failed"));
  });

  it("all aria labels contain the word 'node' for context scoping", () => {
    const allStates: ActivityRefreshState[] = ["refreshing", "live", "settled", "failed", "stale", "removed"];
    for (const s of allStates) {
      expect(getRefreshButtonAriaLabel(s).toLowerCase()).toContain("node");
    }
  });
});

// ── getActivityStatusAnnouncement ─────────────────────────────────────────────

describe("getActivityStatusAnnouncement", () => {
  it('returns empty string for "refreshing" (too frequent to announce)', () => {
    expect(getActivityStatusAnnouncement("refreshing")).toBe("");
  });

  it('returns empty string for "live" (normal poll success — not announced)', () => {
    expect(getActivityStatusAnnouncement("live")).toBe("");
  });

  it('returns non-empty string for "settled"', () => {
    expect(getActivityStatusAnnouncement("settled").length).toBeGreaterThan(0);
  });

  it('returns non-empty string for "failed"', () => {
    expect(getActivityStatusAnnouncement("failed").length).toBeGreaterThan(0);
  });

  it('returns non-empty string for "stale"', () => {
    expect(getActivityStatusAnnouncement("stale").length).toBeGreaterThan(0);
  });

  it('returns non-empty string for "removed"', () => {
    expect(getActivityStatusAnnouncement("removed").length).toBeGreaterThan(0);
  });

  it('"settled" announcement contains "settled"', () => {
    expect(getActivityStatusAnnouncement("settled").toLowerCase()).toContain("settled");
  });

  it('"failed" announcement contains "failed"', () => {
    expect(getActivityStatusAnnouncement("failed").toLowerCase()).toContain("failed");
  });

  it('"stale" announcement contains "stale"', () => {
    expect(getActivityStatusAnnouncement("stale").toLowerCase()).toContain("stale");
  });

  it('"removed" announcement contains "unavailable"', () => {
    expect(getActivityStatusAnnouncement("removed").toLowerCase()).toContain("unavailable");
  });

  it("all four announced states have distinct text", () => {
    const announced = ["settled", "failed", "stale", "removed"] as ActivityRefreshState[];
    const texts = announced.map(getActivityStatusAnnouncement);
    const unique = new Set(texts);
    expect(unique.size).toBe(4);
  });

  it("only refreshing and live return empty string", () => {
    const silent: ActivityRefreshState[] = ["refreshing", "live"];
    const noisy: ActivityRefreshState[] = ["settled", "failed", "stale", "removed"];
    for (const s of silent) expect(getActivityStatusAnnouncement(s)).toBe("");
    for (const s of noisy)  expect(getActivityStatusAnnouncement(s)).not.toBe("");
  });
});

// ── shouldAnnounceActivityTransition ─────────────────────────────────────────

describe("shouldAnnounceActivityTransition", () => {
  // ── "refreshing" as next: never announced ───────────────────────────────────

  it('returns false when next is "refreshing" regardless of prev', () => {
    const allStates: ActivityRefreshState[] = ["live", "settled", "failed", "stale", "removed", "refreshing"];
    for (const s of allStates) {
      expect(shouldAnnounceActivityTransition(s, "refreshing")).toBe(false);
    }
  });

  // ── identical prev and next: no announcement ────────────────────────────────

  it('returns false when prev === next for all stable states', () => {
    const allStates: ActivityRefreshState[] = ["live", "settled", "failed", "stale", "removed"];
    for (const s of allStates) {
      expect(shouldAnnounceActivityTransition(s, s)).toBe(false);
    }
  });

  // ── error/degraded states: always announced ──────────────────────────────────

  it('returns true for any → "failed"', () => {
    const origins: ActivityRefreshState[] = ["live", "settled", "stale", "removed"];
    for (const s of origins) {
      expect(shouldAnnounceActivityTransition(s, "failed")).toBe(true);
    }
  });

  it('returns true for any → "stale"', () => {
    const origins: ActivityRefreshState[] = ["live", "settled", "failed", "removed"];
    for (const s of origins) {
      expect(shouldAnnounceActivityTransition(s, "stale")).toBe(true);
    }
  });

  it('returns true for any → "removed"', () => {
    const origins: ActivityRefreshState[] = ["live", "settled", "failed", "stale"];
    for (const s of origins) {
      expect(shouldAnnounceActivityTransition(s, "removed")).toBe(true);
    }
  });

  // ── "settled" transitions ────────────────────────────────────────────────────

  it('returns false for "settled" → "settled" (manual refresh no-op)', () => {
    expect(shouldAnnounceActivityTransition("settled", "settled")).toBe(false);
  });

  it('returns true for "live" → "settled" (node completed all active tasks)', () => {
    expect(shouldAnnounceActivityTransition("live", "settled")).toBe(true);
  });

  it('returns true for "failed" → "settled" (recovered and now settled)', () => {
    expect(shouldAnnounceActivityTransition("failed", "settled")).toBe(true);
  });

  it('returns true for "stale" → "settled" (recovered and now settled)', () => {
    expect(shouldAnnounceActivityTransition("stale", "settled")).toBe(true);
  });

  it('returns true for "removed" → "settled" (recovered and now settled)', () => {
    expect(shouldAnnounceActivityTransition("removed", "settled")).toBe(true);
  });

  // ── "live" transitions ───────────────────────────────────────────────────────

  it('returns false for "live" → "live" (normal healthy poll cycle)', () => {
    expect(shouldAnnounceActivityTransition("live", "live")).toBe(false);
  });

  it('returns true for "failed" → "live" (retry succeeded)', () => {
    expect(shouldAnnounceActivityTransition("failed", "live")).toBe(true);
  });

  it('returns true for "stale" → "live" (recovered from stale)', () => {
    expect(shouldAnnounceActivityTransition("stale", "live")).toBe(true);
  });

  it('returns true for "removed" → "live" (node came back)', () => {
    expect(shouldAnnounceActivityTransition("removed", "live")).toBe(true);
  });

  it('returns true for "settled" → "live" (node gained new active tasks)', () => {
    expect(shouldAnnounceActivityTransition("settled", "live")).toBe(true);
  });

  // ── churn suppression ────────────────────────────────────────────────────────

  it('settled → refreshing → settled produces no announcement', () => {
    // Simulate component behavior: skip update while "refreshing" is active,
    // so prevStable stays "settled" when evaluating next "settled".
    // This test verifies the pure function logic for both steps.
    expect(shouldAnnounceActivityTransition("settled", "refreshing")).toBe(false); // skipped
    expect(shouldAnnounceActivityTransition("settled", "settled")).toBe(false);    // suppressed
  });

  it('live → refreshing → live produces no announcement', () => {
    expect(shouldAnnounceActivityTransition("live", "refreshing")).toBe(false); // skipped
    expect(shouldAnnounceActivityTransition("live", "live")).toBe(false);       // suppressed
  });
});

// ── getTransitionAnnouncementText ─────────────────────────────────────────────

describe("getTransitionAnnouncementText", () => {
  // ── suppressed transitions: empty string ────────────────────────────────────

  it('returns empty string for all → "refreshing"', () => {
    const allStates: ActivityRefreshState[] = ["live", "settled", "failed", "stale", "removed"];
    for (const s of allStates) {
      expect(getTransitionAnnouncementText(s, "refreshing")).toBe("");
    }
  });

  it('returns empty string for "live" → "live" (poll cycle)', () => {
    expect(getTransitionAnnouncementText("live", "live")).toBe("");
  });

  it('returns empty string for "settled" → "settled" (manual refresh no-op)', () => {
    expect(getTransitionAnnouncementText("settled", "settled")).toBe("");
  });

  // ── "live" recovery: positive confirmation text ─────────────────────────────

  it('returns "Node activity up to date" for "failed" → "live" recovery', () => {
    expect(getTransitionAnnouncementText("failed", "live")).toBe("Node activity up to date");
  });

  it('returns "Node activity up to date" for "stale" → "live" recovery', () => {
    expect(getTransitionAnnouncementText("stale", "live")).toBe("Node activity up to date");
  });

  it('returns "Node activity up to date" for "removed" → "live" recovery', () => {
    expect(getTransitionAnnouncementText("removed", "live")).toBe("Node activity up to date");
  });

  it('returns "Node activity up to date" for "settled" → "live"', () => {
    expect(getTransitionAnnouncementText("settled", "live")).toBe("Node activity up to date");
  });

  it('"live" recovery text contains "up to date"', () => {
    expect(getTransitionAnnouncementText("failed", "live")).toContain("up to date");
  });

  // ── non-live announced transitions: delegate to getActivityStatusAnnouncement ─

  it('matches getActivityStatusAnnouncement for "failed" destination', () => {
    expect(getTransitionAnnouncementText("live", "failed")).toBe(
      getActivityStatusAnnouncement("failed"),
    );
  });

  it('matches getActivityStatusAnnouncement for "stale" destination', () => {
    expect(getTransitionAnnouncementText("live", "stale")).toBe(
      getActivityStatusAnnouncement("stale"),
    );
  });

  it('matches getActivityStatusAnnouncement for "removed" destination', () => {
    expect(getTransitionAnnouncementText("live", "removed")).toBe(
      getActivityStatusAnnouncement("removed"),
    );
  });

  it('matches getActivityStatusAnnouncement for "settled" from non-settled origin', () => {
    expect(getTransitionAnnouncementText("live", "settled")).toBe(
      getActivityStatusAnnouncement("settled"),
    );
    expect(getTransitionAnnouncementText("failed", "settled")).toBe(
      getActivityStatusAnnouncement("settled"),
    );
  });

  // ── return value consistency ─────────────────────────────────────────────────

  it('returns empty string whenever shouldAnnounceActivityTransition returns false', () => {
    // Spot-check: if the gate says no, the text must be empty.
    const suppressedPairs: [ActivityRefreshState, ActivityRefreshState][] = [
      ["live",    "live"],
      ["settled", "settled"],
      ["live",    "refreshing"],
      ["settled", "refreshing"],
      ["failed",  "refreshing"],
    ];
    for (const [p, n] of suppressedPairs) {
      expect(shouldAnnounceActivityTransition(p, n)).toBe(false);
      expect(getTransitionAnnouncementText(p, n)).toBe("");
    }
  });

  it('returns non-empty string whenever shouldAnnounceActivityTransition returns true', () => {
    const announcedPairs: [ActivityRefreshState, ActivityRefreshState][] = [
      ["live",    "failed"],
      ["live",    "stale"],
      ["live",    "removed"],
      ["live",    "settled"],
      ["failed",  "live"],
      ["settled", "live"],
    ];
    for (const [p, n] of announcedPairs) {
      expect(shouldAnnounceActivityTransition(p, n)).toBe(true);
      expect(getTransitionAnnouncementText(p, n).length).toBeGreaterThan(0);
    }
  });
});

// ── getCoordinatedAnnouncement ────────────────────────────────────────────────

describe("getCoordinatedAnnouncement", () => {
  const SNAPSHOT = "Recent targeted tasks updated: 1 new task";
  const FAILED_TEXT = "Node activity refresh failed";
  const STALE_TEXT = "Node activity data is stale";
  const REMOVED_TEXT = "Node unavailable";
  const RECOVERY_TEXT = "Node activity up to date";
  const SETTLED_TEXT = "Node activity settled";

  // ── Rule 1: HIGH-priority degraded states ────────────────────────────────

  it("failed state: activity text wins over snapshot text", () => {
    expect(getCoordinatedAnnouncement(FAILED_TEXT, SNAPSHOT, "failed"))
      .toBe(FAILED_TEXT);
  });

  it("stale state: activity text wins over snapshot text", () => {
    expect(getCoordinatedAnnouncement(STALE_TEXT, SNAPSHOT, "stale"))
      .toBe(STALE_TEXT);
  });

  it("removed state: activity text wins over snapshot text", () => {
    expect(getCoordinatedAnnouncement(REMOVED_TEXT, SNAPSHOT, "removed"))
      .toBe(REMOVED_TEXT);
  });

  it("failed state with no snapshot: returns activity text", () => {
    expect(getCoordinatedAnnouncement(FAILED_TEXT, "", "failed"))
      .toBe(FAILED_TEXT);
  });

  it("stale state with no snapshot: returns activity text", () => {
    expect(getCoordinatedAnnouncement(STALE_TEXT, "", "stale"))
      .toBe(STALE_TEXT);
  });

  it("removed state with no activity text: returns empty (degraded but no text)", () => {
    // If coordinator is called with empty activityText in removed state,
    // there's nothing high-priority to emit — fallthrough to rule 3/4
    expect(getCoordinatedAnnouncement("", SNAPSHOT, "removed"))
      .toBe(SNAPSHOT);
  });

  // ── Rule 2: Snapshot beats low-priority live/settled transitions ──────────

  it("live state with snapshot and activity text: snapshot wins", () => {
    expect(getCoordinatedAnnouncement(RECOVERY_TEXT, SNAPSHOT, "live"))
      .toBe(SNAPSHOT);
  });

  it("settled state with snapshot and activity text: snapshot wins", () => {
    expect(getCoordinatedAnnouncement(SETTLED_TEXT, SNAPSHOT, "settled"))
      .toBe(SNAPSHOT);
  });

  it("live state with snapshot, no activity text: returns snapshot", () => {
    expect(getCoordinatedAnnouncement("", SNAPSHOT, "live"))
      .toBe(SNAPSHOT);
  });

  it("settled state with snapshot, no activity text: returns snapshot", () => {
    expect(getCoordinatedAnnouncement("", SNAPSHOT, "settled"))
      .toBe(SNAPSHOT);
  });

  // ── Rule 3: Activity-state-only fallback ─────────────────────────────────

  it("recovery with no snapshot: returns activity text", () => {
    expect(getCoordinatedAnnouncement(RECOVERY_TEXT, "", "live"))
      .toBe(RECOVERY_TEXT);
  });

  it("settled transition with no snapshot: returns activity text", () => {
    expect(getCoordinatedAnnouncement(SETTLED_TEXT, "", "settled"))
      .toBe(SETTLED_TEXT);
  });

  // ── Rule 4: Both empty → silence ─────────────────────────────────────────

  it("no-change refresh: both empty, returns empty string", () => {
    expect(getCoordinatedAnnouncement("", "", "live")).toBe("");
    expect(getCoordinatedAnnouncement("", "", "settled")).toBe("");
    expect(getCoordinatedAnnouncement("", "", "failed")).toBe("");
  });

  it("returns a string for any combination of inputs", () => {
    const states: ActivityRefreshState[] = ["live", "settled", "failed", "stale", "removed", "refreshing"];
    for (const s of states) {
      expect(typeof getCoordinatedAnnouncement("", "", s)).toBe("string");
      expect(typeof getCoordinatedAnnouncement("activity", "", s)).toBe("string");
      expect(typeof getCoordinatedAnnouncement("", "snapshot", s)).toBe("string");
      expect(typeof getCoordinatedAnnouncement("activity", "snapshot", s)).toBe("string");
    }
  });

  // ── Invariants ────────────────────────────────────────────────────────────

  it("degraded-state result is always the activity text, never the snapshot text", () => {
    const degraded: ActivityRefreshState[] = ["failed", "stale", "removed"];
    for (const state of degraded) {
      const result = getCoordinatedAnnouncement("activity-text", "snapshot-text", state);
      expect(result).toBe("activity-text");
      expect(result).not.toBe("snapshot-text");
    }
  });

  it("non-degraded state with both texts returns snapshot, not activity text", () => {
    const nonDegraded: ActivityRefreshState[] = ["live", "settled"];
    for (const state of nonDegraded) {
      const result = getCoordinatedAnnouncement("activity-text", "snapshot-text", state);
      expect(result).toBe("snapshot-text");
      expect(result).not.toBe("activity-text");
    }
  });

  it("result is always one of the two inputs or empty string", () => {
    const activity = "Activity text";
    const snapshot = "Snapshot text";
    const states: ActivityRefreshState[] = ["live", "settled", "failed", "stale", "removed"];
    for (const s of states) {
      const result = getCoordinatedAnnouncement(activity, snapshot, s);
      expect([activity, snapshot, ""]).toContain(result);
    }
  });
});
