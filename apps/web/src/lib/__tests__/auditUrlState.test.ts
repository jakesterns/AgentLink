/**
 * Unit tests for auditUrlState.ts (M80)
 *
 * Covers:
 *   EMPTY_AUDIT_FILTERS       — zero-value shape
 *   hasActiveFilters          — truthy/falsy for each field and combinations
 *   serializeAuditFilters     — only non-empty fields produce params; URL key mapping
 *   deserializeAuditFilters   — safe fallbacks for absent/invalid params; round-trip
 *   _safeDate (via deserialize) — invalid date strings fall back to ""
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  type AuditFilters,
  EMPTY_AUDIT_FILTERS,
  hasActiveFilters,
  serializeAuditFilters,
  deserializeAuditFilters,
} from "../auditUrlState";

// ── EMPTY_AUDIT_FILTERS ───────────────────────────────────────────────────────

describe("EMPTY_AUDIT_FILTERS", () => {
  it("has action = empty string", () => {
    expect(EMPTY_AUDIT_FILTERS.action).toBe("");
  });

  it("has actorType = empty string", () => {
    expect(EMPTY_AUDIT_FILTERS.actorType).toBe("");
  });

  it("has resourceType = empty string", () => {
    expect(EMPTY_AUDIT_FILTERS.resourceType).toBe("");
  });

  it("has fromDt = empty string", () => {
    expect(EMPTY_AUDIT_FILTERS.fromDt).toBe("");
  });

  it("has toDt = empty string", () => {
    expect(EMPTY_AUDIT_FILTERS.toDt).toBe("");
  });

  it("has exactly five keys", () => {
    expect(Object.keys(EMPTY_AUDIT_FILTERS)).toHaveLength(5);
  });
});

// ── hasActiveFilters ──────────────────────────────────────────────────────────

describe("hasActiveFilters", () => {
  it("returns false for EMPTY_AUDIT_FILTERS", () => {
    expect(hasActiveFilters(EMPTY_AUDIT_FILTERS)).toBe(false);
  });

  it("returns true when action is set", () => {
    expect(hasActiveFilters({ ...EMPTY_AUDIT_FILTERS, action: "node_linked" })).toBe(true);
  });

  it("returns true when actorType is set", () => {
    expect(hasActiveFilters({ ...EMPTY_AUDIT_FILTERS, actorType: "node" })).toBe(true);
  });

  it("returns true when resourceType is set", () => {
    expect(hasActiveFilters({ ...EMPTY_AUDIT_FILTERS, resourceType: "task" })).toBe(true);
  });

  it("returns true when fromDt is set", () => {
    expect(hasActiveFilters({ ...EMPTY_AUDIT_FILTERS, fromDt: "2024-01-01T00:00" })).toBe(true);
  });

  it("returns true when toDt is set", () => {
    expect(hasActiveFilters({ ...EMPTY_AUDIT_FILTERS, toDt: "2024-12-31T23:59" })).toBe(true);
  });

  it("returns true when multiple fields are set", () => {
    expect(
      hasActiveFilters({
        action: "key_rotated",
        actorType: "operator",
        resourceType: "",
        fromDt: "",
        toDt: "",
      }),
    ).toBe(true);
  });

  it("returns false when all fields are explicitly empty strings", () => {
    const f: AuditFilters = {
      action: "",
      actorType: "",
      resourceType: "",
      fromDt: "",
      toDt: "",
    };
    expect(hasActiveFilters(f)).toBe(false);
  });
});

// ── serializeAuditFilters ─────────────────────────────────────────────────────

describe("serializeAuditFilters", () => {
  it("returns empty URLSearchParams for EMPTY_AUDIT_FILTERS", () => {
    const params = serializeAuditFilters(EMPTY_AUDIT_FILTERS);
    expect([...params.entries()]).toHaveLength(0);
  });

  it("sets 'action' param when action is non-empty", () => {
    const params = serializeAuditFilters({ ...EMPTY_AUDIT_FILTERS, action: "tool_executed" });
    expect(params.get("action")).toBe("tool_executed");
  });

  it("sets 'actor_type' param when actorType is non-empty", () => {
    const params = serializeAuditFilters({ ...EMPTY_AUDIT_FILTERS, actorType: "agent" });
    expect(params.get("actor_type")).toBe("agent");
  });

  it("sets 'resource_type' param when resourceType is non-empty", () => {
    const params = serializeAuditFilters({ ...EMPTY_AUDIT_FILTERS, resourceType: "node" });
    expect(params.get("resource_type")).toBe("node");
  });

  it("sets 'from_dt' param when fromDt is non-empty", () => {
    const params = serializeAuditFilters({
      ...EMPTY_AUDIT_FILTERS,
      fromDt: "2024-06-01T08:00",
    });
    expect(params.get("from_dt")).toBe("2024-06-01T08:00");
  });

  it("sets 'to_dt' param when toDt is non-empty", () => {
    const params = serializeAuditFilters({
      ...EMPTY_AUDIT_FILTERS,
      toDt: "2024-06-30T17:00",
    });
    expect(params.get("to_dt")).toBe("2024-06-30T17:00");
  });

  it("omits empty fields — only non-empty params appear", () => {
    const params = serializeAuditFilters({
      action: "node_linked",
      actorType: "",
      resourceType: "",
      fromDt: "",
      toDt: "",
    });
    expect([...params.keys()]).toEqual(["action"]);
  });

  it("includes all five params when all fields are non-empty", () => {
    const params = serializeAuditFilters({
      action: "node_linked",
      actorType: "node",
      resourceType: "agent",
      fromDt: "2024-01-01T00:00",
      toDt: "2024-12-31T23:59",
    });
    expect(params.get("action")).toBe("node_linked");
    expect(params.get("actor_type")).toBe("node");
    expect(params.get("resource_type")).toBe("agent");
    expect(params.get("from_dt")).toBe("2024-01-01T00:00");
    expect(params.get("to_dt")).toBe("2024-12-31T23:59");
    expect([...params.entries()]).toHaveLength(5);
  });

  it("returns a URLSearchParams instance", () => {
    expect(serializeAuditFilters(EMPTY_AUDIT_FILTERS)).toBeInstanceOf(URLSearchParams);
  });
});

// ── deserializeAuditFilters ───────────────────────────────────────────────────

describe("deserializeAuditFilters", () => {
  it("returns EMPTY_AUDIT_FILTERS shape for empty URLSearchParams", () => {
    const result = deserializeAuditFilters(new URLSearchParams());
    expect(result).toEqual(EMPTY_AUDIT_FILTERS);
  });

  it("reads 'action' param into action field", () => {
    const params = new URLSearchParams("action=artifact_transferred");
    expect(deserializeAuditFilters(params).action).toBe("artifact_transferred");
  });

  it("reads 'actor_type' param into actorType field", () => {
    const params = new URLSearchParams("actor_type=operator");
    expect(deserializeAuditFilters(params).actorType).toBe("operator");
  });

  it("reads 'resource_type' param into resourceType field", () => {
    const params = new URLSearchParams("resource_type=task");
    expect(deserializeAuditFilters(params).resourceType).toBe("task");
  });

  it("reads valid 'from_dt' param into fromDt field", () => {
    const params = new URLSearchParams("from_dt=2024-03-15T09:30");
    expect(deserializeAuditFilters(params).fromDt).toBe("2024-03-15T09:30");
  });

  it("reads valid 'to_dt' param into toDt field", () => {
    const params = new URLSearchParams("to_dt=2024-03-20T18:00");
    expect(deserializeAuditFilters(params).toDt).toBe("2024-03-20T18:00");
  });

  it("falls back to '' for absent action", () => {
    expect(deserializeAuditFilters(new URLSearchParams()).action).toBe("");
  });

  it("falls back to '' for absent actorType", () => {
    expect(deserializeAuditFilters(new URLSearchParams()).actorType).toBe("");
  });

  it("falls back to '' for absent resourceType", () => {
    expect(deserializeAuditFilters(new URLSearchParams()).resourceType).toBe("");
  });

  it("falls back to '' for absent from_dt", () => {
    expect(deserializeAuditFilters(new URLSearchParams()).fromDt).toBe("");
  });

  it("falls back to '' for absent to_dt", () => {
    expect(deserializeAuditFilters(new URLSearchParams()).toDt).toBe("");
  });

  // _safeDate validation — invalid date strings silently fall back to ""

  it("drops from_dt when value is not a valid date string", () => {
    const params = new URLSearchParams("from_dt=not-a-date");
    expect(deserializeAuditFilters(params).fromDt).toBe("");
  });

  it("drops to_dt when value is not a valid date string", () => {
    const params = new URLSearchParams("to_dt=2024-99-99T00:00");
    expect(deserializeAuditFilters(params).toDt).toBe("");
  });

  it("drops from_dt when value is an empty string param", () => {
    const params = new URLSearchParams("from_dt=");
    expect(deserializeAuditFilters(params).fromDt).toBe("");
  });

  it("accepts ISO 8601 UTC strings for date fields", () => {
    const params = new URLSearchParams(
      "from_dt=2024-01-01T00:00:00Z&to_dt=2024-12-31T23:59:59Z",
    );
    expect(deserializeAuditFilters(params).fromDt).toBe("2024-01-01T00:00:00Z");
    expect(deserializeAuditFilters(params).toDt).toBe("2024-12-31T23:59:59Z");
  });

  it("does not affect non-date fields when date fields are invalid", () => {
    const params = new URLSearchParams(
      "action=key_rotated&actor_type=node&from_dt=garbage&to_dt=also-garbage",
    );
    const result = deserializeAuditFilters(params);
    expect(result.action).toBe("key_rotated");
    expect(result.actorType).toBe("node");
    expect(result.fromDt).toBe("");
    expect(result.toDt).toBe("");
  });
});

// ── Round-trip: serialize → deserialize ───────────────────────────────────────

describe("serialize → deserialize round-trip", () => {
  it("EMPTY_AUDIT_FILTERS survives round-trip", () => {
    const params = serializeAuditFilters(EMPTY_AUDIT_FILTERS);
    expect(deserializeAuditFilters(params)).toEqual(EMPTY_AUDIT_FILTERS);
  });

  it("fully-populated filters survive round-trip", () => {
    const original: AuditFilters = {
      action: "policy_denied",
      actorType: "agent",
      resourceType: "task",
      fromDt: "2024-06-01T00:00",
      toDt: "2024-06-30T23:59",
    };
    const params = serializeAuditFilters(original);
    expect(deserializeAuditFilters(params)).toEqual(original);
  });

  it("partial filters (action only) survive round-trip", () => {
    const original: AuditFilters = {
      ...EMPTY_AUDIT_FILTERS,
      action: "node_disconnected",
    };
    expect(deserializeAuditFilters(serializeAuditFilters(original))).toEqual(original);
  });

  it("date-only filters survive round-trip", () => {
    const original: AuditFilters = {
      ...EMPTY_AUDIT_FILTERS,
      fromDt: "2024-01-01T08:00",
      toDt: "2024-01-31T20:00",
    };
    expect(deserializeAuditFilters(serializeAuditFilters(original))).toEqual(original);
  });
});
