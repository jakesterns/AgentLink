/**
 * @agentlink/protocol — AuditEvent
 *
 * An AuditEvent is a structured, immutable record of a meaningful
 * system action. Audit events are the backbone of AgentLink's
 * observability and accountability guarantees.
 *
 * Every significant action — node links, permission grants,
 * task executions, artifact transfers, policy denials — must
 * produce an audit event. Audit events must not be deleted or
 * modified after creation.
 *
 * Audit events are captured locally on the node and optionally
 * forwarded to the control plane for central querying.
 *
 * Protocol version: 0.1.0
 */

import { AuditAction } from "./enums";

/**
 * A single immutable audit event record.
 */
export interface AuditEvent {
  /** Globally unique identifier for this event. */
  event_id: string;

  /** The action that was taken or attempted. */
  action: AuditAction;

  /** The node_id where this event was generated. */
  node_id: string;

  /**
   * The actor who initiated the action.
   * May be a node_id, user_id, or system identifier ("system").
   */
  actor_id: string;

  /**
   * The type of actor who initiated the action.
   * "node"     — enrolled node (claimed/completed/failed a task)
   * "user"     — end-user who submitted a task (identified by requester_user_id)
   * "operator" — human operator acting via the operator session API (M7+)
   * "system"   — internal control-plane process (e.g. stale-node detector, cleanup)
   */
  actor_type: "node" | "user" | "operator" | "system";

  /**
   * The resource affected by this action.
   * May be a node_id or task_id depending on resource_type.
   */
  resource_id?: string;

  /**
   * The type of resource affected by this action (M28: constrained to emitted values).
   * "task" — task lifecycle events (created, claimed, completed, failed, retried, cancelled, etc.)
   * "node" — node and agent inventory events (linked, connected, disconnected, agent_exposed)
   * Absent for system events with no associated resource.
   */
  resource_type?: "task" | "node" | "org" | "membership" | "invite" | "trust_link";

  /**
   * Whether the action succeeded or was blocked.
   * "success" | "denied" | "error"
   */
  outcome: "success" | "denied" | "error";

  /**
   * Optional human-readable description of the event.
   * Should be meaningful to non-technical users reviewing audit logs.
   */
  description?: string;

  /**
   * Optional structured metadata for the event.
   * Provides additional context without inflating required fields.
   * Example: { policy_id: "...", reason: "..." }
   */
  metadata?: Record<string, unknown>;

  /** ISO 8601 timestamp when the event occurred. */
  occurred_at: string;

  /**
   * Optional correlation ID linking this event to a task or
   * request chain for trace reconstruction.
   */
  correlation_id?: string;
}

/**
 * M30/M75/M78 — paginated response envelope for GET /audit/events.
 *
 * `total` is the count of rows matching the current filters before
 * limit/offset/cursor — use it for accurate "page N of M" display.
 *
 * Pagination modes
 * ────────────────
 * Offset mode (M30, active when no cursor):
 *   The caller advances pages by incrementing `offset` by `limit` (or by
 *   using the `page` convenience param, M77).
 *   `next_cursor` is always `null` in offset mode.
 *
 * Keyset/cursor mode (M78, active when `cursor` is provided):
 *   Pass `cursor` from a previous `AuditEventPage.next_cursor` as the
 *   `cursor` query parameter.  The server applies a compound WHERE predicate
 *   on `(occurred_at, event_id)` instead of OFFSET, eliminating insertion drift.
 *   `next_cursor` is non-null when more rows exist past the current page.
 *   When `null`, no further rows exist in the current filter set.
 *
 * Keyset ordering contract (M73/M78):
 *   The cursor encodes a position in the `(occurred_at DESC, event_id DESC)`
 *   ordering.  Both fields are immutable after insertion — a stable, unique key.
 *
 * Backward compatibility:
 *   `next_cursor` is optional.  Callers that do not read it continue to work
 *   unchanged with offset mode.  A `null` value means "no cursor — use offset
 *   pagination or you are on the last page".
 */
export interface AuditEventPage {
  events: AuditEvent[];
  /** Total matching rows (before limit/offset/cursor). */
  total: number;
  /** The limit used for this page. */
  limit: number;
  /**
   * The offset used for this page.
   * Always `0` in keyset/cursor mode (not meaningful there).
   */
  offset: number;
  /**
   * Opaque keyset cursor pointing to the next page (M75/M78).
   *
   * Non-null in keyset mode when more rows exist past the current page.
   * Encodes the sort position `(occurred_at, event_id)` of the last event
   * on this page in `occurred_at DESC, event_id DESC` order.
   * Pass this as the `cursor` query parameter on the next request instead
   * of computing `offset + limit`.
   *
   * `null` means: no further pages in the current filter set, or the current
   * page was returned via offset mode.  Both are safe to treat as "no cursor".
   */
  next_cursor?: string | null;
}

/**
 * Query parameters for filtering audit events (M16/M76/M77/M78).
 * Used by the control plane API and local node log queries.
 *
 * Pagination modes
 * ────────────────
 * Offset mode (M30, active when no cursor):
 *   Use `limit` + `offset`, or the `page` convenience param (M77).
 *
 * Keyset mode (M78, active when `cursor` is present):
 *   Pass `cursor` from a previous `AuditEventPage.next_cursor`.
 *   The server uses a compound WHERE predicate instead of OFFSET,
 *   eliminating insertion drift between page reads.
 *   `offset` is ignored; `page_size` / `limit` continue to set page size.
 *
 * Mixed-mode guardrail (M77 — enforced at the router):
 *   `cursor` and `page` cannot be combined → HTTP 400.
 *   `cursor` + `offset` (without `page`) is accepted — offset is ignored.
 *   Empty/whitespace `cursor` is treated as absent.
 *   An invalid (undecoded) `cursor` returns HTTP 400.
 */
export interface AuditEventQuery {
  node_id?: string;
  actor_id?: string;
  resource_id?: string;
  actions?: AuditAction[];
  outcomes?: Array<"success" | "denied" | "error">;
  /** ISO 8601 lower bound (inclusive). */
  from?: string;
  /** ISO 8601 upper bound (exclusive). */
  to?: string;
  limit?: number;
  offset?: number;
  /**
   * 1-based page number convenience param (M77).
   *
   * Server computes `offset = (page - 1) * effective_limit`.
   * Takes precedence over raw `offset`.
   * Cannot be combined with `cursor` → HTTP 400 (mixed-mode guardrail, M77).
   */
  page?: number;
  /**
   * Opaque keyset cursor from a previous AuditEventPage.next_cursor (M78 — active).
   *
   * When present, keyset mode runs: the server decodes the cursor into a sort
   * position `(occurred_at, event_id)` and applies a compound WHERE predicate
   * instead of OFFSET.  This eliminates insertion drift between page reads.
   * `AuditEventPage.next_cursor` will be non-null when more rows exist.
   *
   * Cannot be combined with `page` → HTTP 400 (mixed-mode guardrail, M77).
   * An invalid or tampered cursor returns HTTP 400.
   *
   * Mode selection: cursor present → keyset mode (offset ignored).
   *                 cursor absent  → offset mode (offset honoured).
   */
  cursor?: string;
}
