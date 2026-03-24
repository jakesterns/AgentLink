/**
 * AgentLink Web — audit URL state helpers (M80)
 *
 * Pure, React-free helpers for encoding/decoding audit filter state to/from
 * URL search parameters.  Extracted for unit testability.
 *
 * Design contract:
 *   - Only filter state is persisted in the URL (action, actor_type,
 *     resource_type, from_dt, to_dt).
 *   - Cursor/pagination position is intentionally NOT persisted: refreshing
 *     or sharing a link always returns the operator to page 1 with the same
 *     filters, showing the latest events.  This avoids stale cursor links.
 *   - Invalid or missing URL params fall back to empty strings (safe defaults).
 *   - Empty strings produce no URL param (clean URLs with no active filters).
 *
 * Exports (M80):
 *   AuditFilters           — filter state shape
 *   EMPTY_AUDIT_FILTERS    — zero-value constant
 *   hasActiveFilters(f)    — true when any filter field is non-empty
 *   serializeAuditFilters  — AuditFilters → URLSearchParams
 *   deserializeAuditFilters — URLSearchParams → AuditFilters (safe fallbacks)
 */

// ── Types ─────────────────────────────────────────────────────────────────────

/**
 * All server-side filter dimensions for GET /audit/events.
 *
 * fromDt / toDt are stored in `datetime-local` format ("YYYY-MM-DDTHH:MM")
 * as produced by `<input type="datetime-local">`.  The load function converts
 * them to ISO 8601 UTC before sending to the API.
 */
export interface AuditFilters {
  action: string;
  actorType: string;
  resourceType: string;
  /** datetime-local format: "YYYY-MM-DDTHH:MM" */
  fromDt: string;
  /** datetime-local format: "YYYY-MM-DDTHH:MM" */
  toDt: string;
}

/** Zero-value filters — all fields empty, produces no URL params. */
export const EMPTY_AUDIT_FILTERS: AuditFilters = {
  action: "",
  actorType: "",
  resourceType: "",
  fromDt: "",
  toDt: "",
};

// ── Predicates ────────────────────────────────────────────────────────────────

/** True when at least one filter field is non-empty. */
export function hasActiveFilters(filters: AuditFilters): boolean {
  return Boolean(
    filters.action ||
      filters.actorType ||
      filters.resourceType ||
      filters.fromDt ||
      filters.toDt,
  );
}

// ── Serialization ─────────────────────────────────────────────────────────────

/**
 * Encode filter state into URLSearchParams.
 *
 * Only non-empty fields are included — absent filters produce no param,
 * keeping the URL clean when no filtering is active.
 */
export function serializeAuditFilters(filters: AuditFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.action) params.set("action", filters.action);
  if (filters.actorType) params.set("actor_type", filters.actorType);
  if (filters.resourceType) params.set("resource_type", filters.resourceType);
  if (filters.fromDt) params.set("from_dt", filters.fromDt);
  if (filters.toDt) params.set("to_dt", filters.toDt);
  return params;
}

/**
 * Decode filter state from URLSearchParams, falling back to empty strings
 * when params are absent or contain values that cannot be parsed safely.
 *
 * Date params are validated: a param whose value cannot be parsed as a Date
 * is silently dropped (returns "") to prevent broken `<input type="datetime-local">`
 * states that would crash `new Date(value).toISOString()` in the load function.
 */
export function deserializeAuditFilters(params: URLSearchParams): AuditFilters {
  return {
    action: params.get("action") ?? "",
    actorType: params.get("actor_type") ?? "",
    resourceType: params.get("resource_type") ?? "",
    fromDt: _safeDate(params.get("from_dt")),
    toDt: _safeDate(params.get("to_dt")),
  };
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/**
 * Return `value` if it parses as a valid date, otherwise return "".
 * Prevents corrupted URL date values from propagating to the UI.
 */
function _safeDate(value: string | null): string {
  if (!value) return "";
  const d = new Date(value);
  return isNaN(d.getTime()) ? "" : value;
}
