/**
 * apps/web — taskRouting utility tests (M42)
 *
 * Tests the pure budget/routing hint formatting helpers in
 * src/lib/taskRouting.ts without requiring any browser/DOM environment.
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  humanizeBudgetKey,
  formatBudgetValue,
  getBudgetHintEntries,
} from "../taskRouting";

// ── humanizeBudgetKey ─────────────────────────────────────────────────────────

describe("humanizeBudgetKey", () => {
  it("converts simple snake_case to Title Case", () => {
    expect(humanizeBudgetKey("priority_cap")).toBe("Priority Cap");
  });

  it("strips _usd suffix and appends (USD)", () => {
    expect(humanizeBudgetKey("max_cost_usd")).toBe("Max Cost (USD)");
  });

  it("strips _ms suffix and appends (ms)", () => {
    expect(humanizeBudgetKey("max_latency_ms")).toBe("Max Latency (ms)");
  });

  it("strips _tokens suffix and appends (tokens)", () => {
    expect(humanizeBudgetKey("max_tokens")).toBe("Max Tokens (tokens)");
  });

  it("strips _chars suffix and appends (chars)", () => {
    expect(humanizeBudgetKey("max_chars")).toBe("Max Chars (chars)");
  });

  it("strips _bytes suffix and appends (bytes)", () => {
    expect(humanizeBudgetKey("max_payload_bytes")).toBe("Max Payload (bytes)");
  });

  it("handles a single-word key with no suffix", () => {
    expect(humanizeBudgetKey("timeout")).toBe("Timeout");
  });

  it("handles multi-word key with no suffix", () => {
    expect(humanizeBudgetKey("retry_budget")).toBe("Retry Budget");
  });

  it("handles key with leading/trailing underscores gracefully", () => {
    // filter(Boolean) drops empty segments
    const result = humanizeBudgetKey("_budget_");
    expect(result).toBe("Budget");
  });

  it("does not apply _usd to a key that merely contains 'usd' in the middle", () => {
    // "usd_limit" does not end with "_usd"
    const result = humanizeBudgetKey("usd_limit");
    expect(result).toBe("Usd Limit");
  });
});

// ── formatBudgetValue ─────────────────────────────────────────────────────────

describe("formatBudgetValue — _usd", () => {
  it("formats a small USD amount with two decimals", () => {
    expect(formatBudgetValue("max_cost_usd", 0.25)).toBe("$0.25");
  });

  it("formats a whole USD amount with .00", () => {
    expect(formatBudgetValue("budget_usd", 5)).toBe("$5.00");
  });

  it("formats a fractional USD amount correctly", () => {
    expect(formatBudgetValue("cost_usd", 0.005)).toBe("$0.01");
  });
});

describe("formatBudgetValue — _ms", () => {
  it("appends 'ms' suffix for millisecond values", () => {
    expect(formatBudgetValue("max_latency_ms", 500)).toBe("500 ms");
  });

  it("locale-formats large ms values", () => {
    const result = formatBudgetValue("timeout_ms", 30000);
    expect(result).toContain("ms");
    expect(result).toContain("30");
  });
});

describe("formatBudgetValue — _tokens", () => {
  it("appends 'tokens' suffix", () => {
    expect(formatBudgetValue("max_tokens", 12000)).toBe("12,000 tokens");
  });

  it("formats small token count without comma", () => {
    expect(formatBudgetValue("min_tokens", 100)).toBe("100 tokens");
  });
});

describe("formatBudgetValue — _chars", () => {
  it("appends 'chars' suffix", () => {
    expect(formatBudgetValue("max_chars", 8000)).toBe("8,000 chars");
  });
});

describe("formatBudgetValue — _bytes", () => {
  it("formats bytes < 1 024 as 'N B'", () => {
    expect(formatBudgetValue("max_bytes", 512)).toBe("512 B");
  });

  it("formats bytes in KB range", () => {
    expect(formatBudgetValue("max_bytes", 2048)).toBe("2.0 KB");
  });

  it("formats bytes in MB range", () => {
    expect(formatBudgetValue("max_bytes", 1_048_576)).toBe("1.00 MB");
  });

  it("formats exactly 1 024 bytes as KB", () => {
    expect(formatBudgetValue("max_bytes", 1024)).toBe("1.0 KB");
  });
});

describe("formatBudgetValue — generic numbers", () => {
  it("locale-formats a plain number key", () => {
    const result = formatBudgetValue("priority_cap", 7);
    expect(result).toBe("7");
  });

  it("locale-formats a large plain number", () => {
    const result = formatBudgetValue("limit", 1000000);
    // Locale may vary but should contain the digits
    expect(result).toMatch(/1[,.]?000[,.]?000/);
  });
});

describe("formatBudgetValue — non-number fallbacks", () => {
  it("returns 'null' for null", () => {
    expect(formatBudgetValue("key", null)).toBe("null");
  });

  it("returns '—' for undefined", () => {
    expect(formatBudgetValue("key", undefined)).toBe("—");
  });

  it("returns 'true' for boolean true", () => {
    expect(formatBudgetValue("enabled", true)).toBe("true");
  });

  it("returns string verbatim when short", () => {
    expect(formatBudgetValue("region", "us-east-1")).toBe("us-east-1");
  });

  it("truncates long strings with ellipsis", () => {
    const long = "x".repeat(250);
    const result = formatBudgetValue("hint", long);
    expect(result.endsWith("…")).toBe(true);
  });
});

// ── getBudgetHintEntries ──────────────────────────────────────────────────────

describe("getBudgetHintEntries", () => {
  it("returns [] for null", () => {
    expect(getBudgetHintEntries(null)).toEqual([]);
  });

  it("returns [] for undefined", () => {
    expect(getBudgetHintEntries(undefined)).toEqual([]);
  });

  it("returns [] for empty object", () => {
    expect(getBudgetHintEntries({})).toEqual([]);
  });

  it("filters out null values", () => {
    const entries = getBudgetHintEntries({ max_cost_usd: null, max_tokens: 1000 });
    expect(entries).toHaveLength(1);
    expect(entries[0].key).toBe("max_tokens");
  });

  it("filters out undefined values", () => {
    const entries = getBudgetHintEntries({ timeout_ms: undefined, max_tokens: 500 });
    expect(entries).toHaveLength(1);
    expect(entries[0].key).toBe("max_tokens");
  });

  it("returns correct label and value for a USD hint", () => {
    const entries = getBudgetHintEntries({ max_cost_usd: 0.25 });
    expect(entries).toHaveLength(1);
    expect(entries[0].label).toBe("Max Cost (USD)");
    expect(entries[0].value).toBe("$0.25");
  });

  it("returns correct label and value for a token hint", () => {
    const entries = getBudgetHintEntries({ max_tokens: 12000 });
    expect(entries[0].label).toBe("Max Tokens (tokens)");
    expect(entries[0].value).toBe("12,000 tokens");
  });

  it("handles a mixed hints object with multiple entries", () => {
    const hints = {
      max_cost_usd: 0.5,
      max_tokens: 8000,
      region: "us-west-2",
    };
    const entries = getBudgetHintEntries(hints);
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.key)).toEqual(["max_cost_usd", "max_tokens", "region"]);
  });

  it("preserves key insertion order", () => {
    const hints = { z_hint: 1, a_hint: 2, m_hint: 3 };
    const keys = getBudgetHintEntries(hints).map((e) => e.key);
    expect(keys).toEqual(["z_hint", "a_hint", "m_hint"]);
  });

  it("exposes the raw key alongside label and value", () => {
    const entries = getBudgetHintEntries({ max_tokens: 100 });
    expect(entries[0].key).toBe("max_tokens");
    expect(entries[0].label).toBeDefined();
    expect(entries[0].value).toBeDefined();
  });
});
