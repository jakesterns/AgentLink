/**
 * @agentlink/utils — unit tests (M90)
 *
 * Covers all exported helpers with non-trivial logic.
 * No external dependencies; tests run in an isolated Node environment.
 *
 * Tested surface:
 *   generateId   — UUID v4 format and uniqueness
 *   nowIso       — valid ISO 8601 output
 *   isExpired    — past/future/boundary handling
 *   safeJsonParse — valid/invalid JSON, does not throw
 *   withRetry    — success, retry on failure, exhaustion, attempt count
 *   createLogger — correct interface, does not throw
 */

import {
  generateId,
  nowIso,
  isExpired,
  safeJsonParse,
  withRetry,
  createLogger,
} from "../index";

// ── generateId ───────────────────────────────────────────────────────────────

describe("generateId", () => {
  it("returns a string in UUID v4 format", () => {
    const id = generateId();
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
  });

  it("returns a different value on each call", () => {
    expect(generateId()).not.toBe(generateId());
  });
});

// ── nowIso ────────────────────────────────────────────────────────────────────

describe("nowIso", () => {
  it("returns a valid ISO 8601 string", () => {
    const ts = nowIso();
    expect(() => new Date(ts)).not.toThrow();
    expect(new Date(ts).toISOString()).toBe(ts);
  });

  it("returns a timestamp close to the current time", () => {
    const before = Date.now();
    const ts = nowIso();
    const after = Date.now();
    const parsed = new Date(ts).getTime();
    expect(parsed).toBeGreaterThanOrEqual(before);
    expect(parsed).toBeLessThanOrEqual(after);
  });
});

// ── isExpired ─────────────────────────────────────────────────────────────────

describe("isExpired", () => {
  it("returns true for a timestamp well in the past", () => {
    expect(isExpired("2000-01-01T00:00:00.000Z")).toBe(true);
  });

  it("returns false for a timestamp far in the future", () => {
    expect(isExpired("2099-01-01T00:00:00.000Z")).toBe(false);
  });

  it("returns true for a timestamp 1 second in the past", () => {
    const past = new Date(Date.now() - 1000).toISOString();
    expect(isExpired(past)).toBe(true);
  });

  it("returns false for a timestamp 1 hour in the future", () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect(isExpired(future)).toBe(false);
  });
});

// ── safeJsonParse ─────────────────────────────────────────────────────────────

describe("safeJsonParse", () => {
  it("parses a valid JSON object", () => {
    expect(safeJsonParse('{"a":1,"b":"two"}')).toEqual({ a: 1, b: "two" });
  });

  it("parses a valid JSON array", () => {
    expect(safeJsonParse("[1,2,3]")).toEqual([1, 2, 3]);
  });

  it("parses a JSON primitive string", () => {
    expect(safeJsonParse('"hello"')).toBe("hello");
  });

  it("returns null for invalid JSON", () => {
    expect(safeJsonParse("not json")).toBeNull();
  });

  it("returns null for an empty string", () => {
    expect(safeJsonParse("")).toBeNull();
  });

  it("returns null for truncated JSON", () => {
    expect(safeJsonParse('{"a":1')).toBeNull();
  });

  it("does not throw regardless of input", () => {
    expect(() => safeJsonParse("{{{bad}}}")).not.toThrow();
    expect(() => safeJsonParse("undefined")).not.toThrow();
  });
});

// ── withRetry ─────────────────────────────────────────────────────────────────
//
// Uses baseDelayMs=0 so sleep(0) runs in the next macrotask tick, keeping
// tests fast without needing fake timers or async timer advancement.

describe("withRetry", () => {
  it("returns the value on the first successful attempt", async () => {
    const fn = vi.fn().mockResolvedValue("ok");
    const result = await withRetry(fn, 3, 0);
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries after failure and returns on the second attempt", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValue("ok");
    const result = await withRetry(fn, 3, 0);
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("retries up to maxAttempts and throws the last error when all fail", async () => {
    const err = new Error("always fails");
    const fn = vi.fn().mockRejectedValue(err);
    await expect(withRetry(fn, 3, 0)).rejects.toThrow("always fails");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does not retry when maxAttempts=1", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("fail"));
    await expect(withRetry(fn, 1, 0)).rejects.toThrow("fail");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("succeeds on the last allowed attempt", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("fail"))
      .mockRejectedValueOnce(new Error("fail"))
      .mockResolvedValue("finally");
    const result = await withRetry(fn, 3, 0);
    expect(result).toBe("finally");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("propagates the last error when the second of two attempts fails", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("first"))
      .mockRejectedValueOnce(new Error("second"));
    await expect(withRetry(fn, 2, 0)).rejects.toThrow("second");
  });

  it("passes through non-Error rejection values", async () => {
    const fn = vi.fn().mockRejectedValue("string-rejection");
    await expect(withRetry(fn, 1, 0)).rejects.toBe("string-rejection");
  });
});

// ── createLogger ──────────────────────────────────────────────────────────────

describe("createLogger", () => {
  it("returns an object with debug, info, warn, and error methods", () => {
    const logger = createLogger("test:context");
    expect(typeof logger.debug).toBe("function");
    expect(typeof logger.info).toBe("function");
    expect(typeof logger.warn).toBe("function");
    expect(typeof logger.error).toBe("function");
  });

  it("does not throw when calling any log method", () => {
    const logger = createLogger("test:context");
    expect(() => logger.debug("debug message")).not.toThrow();
    expect(() => logger.info("info message")).not.toThrow();
    expect(() => logger.warn("warn message")).not.toThrow();
    expect(() => logger.error("error message")).not.toThrow();
  });

  it("accepts an optional data argument without throwing", () => {
    const logger = createLogger("test:context");
    expect(() => logger.info("with data", { key: "value", n: 42 })).not.toThrow();
    expect(() => logger.error("with error obj", new Error("test"))).not.toThrow();
  });

  it("produces different logger instances per context", () => {
    const a = createLogger("ctx-a");
    const b = createLogger("ctx-b");
    // Each call returns a new logger object
    expect(a).not.toBe(b);
  });
});
