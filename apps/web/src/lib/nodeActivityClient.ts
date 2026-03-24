/**
 * AgentLink — client-side node activity fetch helpers (M52/M54)
 *
 * Provides a browser-safe path to fetch node activity data through the
 * Next.js API proxy at /api/nodes/{id}/activity.  The backend's API_URL is
 * a server-only environment variable; this module never references it.
 *
 * buildActivityApiPath()      — constructs the relative proxy URL
 * ActivityFetchErrorKind      — error classification from a failed fetch (M54)
 * ActivityFetchError          — typed error carrying kind + HTTP status (M54)
 * fetchNodeActivityClient()   — fetches NodeActivity via the proxy; throws
 *                               ActivityFetchError on non-OK responses
 */

import type { NodeActivity } from "@agentlink/protocol";

// ── Error classification (M54) ────────────────────────────────────────────────

/**
 * Coarse classification of a failed node-activity fetch.
 *
 *  not_found — the proxy returned HTTP 404; the node may have been removed
 *  error     — any other failure (5xx, network timeout, proxy error, etc.)
 */
export type ActivityFetchErrorKind = "not_found" | "error";

/**
 * Typed error thrown by fetchNodeActivityClient when the fetch fails.
 *
 * Carries the HTTP status code and a classified `kind` so callers can
 * distinguish node-removal (404) from transient failures without
 * re-parsing the error message string.
 */
export class ActivityFetchError extends Error {
  public readonly kind: ActivityFetchErrorKind;
  public readonly status: number;

  constructor(kind: ActivityFetchErrorKind, status: number) {
    super(`Activity fetch failed (HTTP ${status})`);
    this.name = "ActivityFetchError";
    this.kind = kind;
    this.status = status;
  }
}

// ── URL helpers ───────────────────────────────────────────────────────────────

/**
 * Build the relative proxy URL for client-side node activity requests.
 *
 * The snapshot_limit param is omitted when it equals the server default (5)
 * to keep URLs clean in the common case.
 *
 * @param nodeId        Node identifier
 * @param snapshotLimit Number of recent tasks per direction (default 5)
 */
export function buildActivityApiPath(
  nodeId: string,
  snapshotLimit?: number,
): string {
  const base = `/api/nodes/${nodeId}/activity`;
  if (snapshotLimit !== undefined && snapshotLimit !== 5) {
    return `${base}?snapshot_limit=${snapshotLimit}`;
  }
  return base;
}

// ── Fetch ─────────────────────────────────────────────────────────────────────

/**
 * Fetch NodeActivity data through the Next.js proxy route.
 *
 * Uses `cache: "no-store"` so every poll always reflects the latest server
 * state rather than a stale browser cache entry.
 *
 * @throws {ActivityFetchError} with kind="not_found" on HTTP 404
 * @throws {ActivityFetchError} with kind="error" on any other non-OK response
 */
export async function fetchNodeActivityClient(
  nodeId: string,
  snapshotLimit?: number,
): Promise<NodeActivity> {
  const url = buildActivityApiPath(nodeId, snapshotLimit);
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    const kind: ActivityFetchErrorKind = res.status === 404 ? "not_found" : "error";
    throw new ActivityFetchError(kind, res.status);
  }
  return res.json() as Promise<NodeActivity>;
}
