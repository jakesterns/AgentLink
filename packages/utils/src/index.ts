/**
 * @agentlink/utils
 *
 * Shared utility functions used across AgentLink apps and adapters.
 *
 * Guidelines:
 *  - Only add a utility here if it is used in 2+ packages.
 *  - Keep each utility small and focused.
 *  - Do not add utilities that belong in a specific app's domain.
 */

import { randomUUID } from "crypto";

// ─────────────────────────────────────────────
// ID generation
// ─────────────────────────────────────────────

/**
 * Generate a new globally unique ID.
 * Uses Node.js crypto.randomUUID for RFC 4122 v4 UUIDs.
 */
export function generateId(): string {
  return randomUUID();
}

// ─────────────────────────────────────────────
// Timestamps
// ─────────────────────────────────────────────

/**
 * Return the current time as an ISO 8601 string.
 */
export function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Return true if an ISO 8601 timestamp is in the past.
 */
export function isExpired(isoTimestamp: string): boolean {
  return new Date(isoTimestamp).getTime() < Date.now();
}

// ─────────────────────────────────────────────
// Safe JSON
// ─────────────────────────────────────────────

/**
 * Parse JSON safely, returning null on failure instead of throwing.
 */
export function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────
// Retry
// ─────────────────────────────────────────────

/**
 * Retry an async operation up to maxAttempts times with exponential backoff.
 *
 * @param fn - The operation to retry.
 * @param maxAttempts - Maximum number of attempts (default: 3).
 * @param baseDelayMs - Initial delay in ms, doubles each attempt (default: 500).
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 3,
  baseDelayMs = 500
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await sleep(baseDelayMs * Math.pow(2, attempt - 1));
      }
    }
  }
  throw lastError;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─────────────────────────────────────────────
// Logging (minimal structured logger stub)
// ─────────────────────────────────────────────

type LogLevel = "debug" | "info" | "warn" | "error";

/**
 * Minimal structured logger.
 * TODO (Phase 2): Replace with a proper structured logging library
 * (e.g., pino) with configurable transports and log levels.
 */
export function createLogger(context: string) {
  function log(level: LogLevel, message: string, data?: unknown) {
    const entry = {
      level,
      context,
      message,
      timestamp: nowIso(),
      ...(data !== undefined ? { data } : {}),
    };
    const output = JSON.stringify(entry);
    if (level === "error" || level === "warn") {
      process.stderr.write(output + "\n");
    } else {
      process.stdout.write(output + "\n");
    }
  }

  return {
    debug: (message: string, data?: unknown) => log("debug", message, data),
    info: (message: string, data?: unknown) => log("info", message, data),
    warn: (message: string, data?: unknown) => log("warn", message, data),
    error: (message: string, data?: unknown) => log("error", message, data),
  };
}
