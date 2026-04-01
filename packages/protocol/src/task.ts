/**
 * @agentlink/protocol — Task
 *
 * A Task is a routable unit of work dispatched through the AgentLink network.
 *
 * Task lifecycle (full state machine):
 *   pending → routing → approved → executing → streaming → completed
 *                                ↓                        ↓
 *                             failed                  cancelled
 *
 * M5 active transitions (HTTP polling + approval gate):
 *   [create+route] → agent.requires_approval=true  → pending_approval
 *                  → agent.requires_approval=false → pending
 *   pending_approval ──[POST /approve]──► pending
 *   pending_approval ──[POST /reject] ──► failed
 *   pending          ──[POST /claim]  ──► executing
 *   executing        ──[POST /result] ──► completed | failed
 *
 * Deferred states (reserved — not entered in M5):
 *   routing   — Phase 6: async routing queue
 *   approved  — Phase 6: policy approval (richer model)
 *   streaming — Phase 6: SSE partial result streaming
 *   cancelled — Phase 6: deadline expiry / explicit cancel
 *
 * Tasks flow from a requester node through the routing layer to a target node.
 * The target node's adapter translates the task into a runtime-specific call.
 * Results are returned as Artifacts.
 *
 * Protocol version: 0.1.0
 */

import { TaskStatus, PrivacyClass } from "./enums";
import { Artifact, ArtifactRef } from "./artifact";
import { PolicyDecision } from "./policy";

/**
 * The normalized task envelope used for all routing and execution.
 */
export interface Task {
  /** Globally unique task identifier. */
  task_id: string;

  /** Organization this task belongs to (Phase 4). */
  org_id?: string;

  /**
   * Categorizes the type of work.
   * Examples: "research", "code_generation", "data_analysis", "image_generation"
   * Used by the routing engine for capability matching.
   */
  task_type: string;

  /** The node_id of the node that originated this task. */
  requester_node_id: string;

  /** The user_id who initiated this task. */
  requester_user_id: string;

  /**
   * Optional specific target node for this task.
   * If set, routing skips capability-based selection and targets this node.
   */
  target_node_id?: string;

  /**
   * Optional specific agent on the target node.
   * If set, the task is routed directly to this agent.
   */
  target_agent_id?: string;

  /**
   * The task input payload.
   * Structure is task_type-dependent. Adapters translate this
   * into their runtime's native input format.
   */
  payload: TaskPayload;

  /** Privacy classification controlling where this task can be routed. */
  privacy_class: PrivacyClass;

  /**
   * Execution priority hint.
   * 0 = lowest, 10 = highest. Default: 5.
   */
  priority: number;

  /**
   * Optional budget or resource hints passed to the routing engine.
   * Example: { max_cost_usd: 0.05, max_latency_ms: 5000 }
   */
  budget_hints?: Record<string, unknown>;

  /** Current lifecycle status. */
  status: TaskStatus;

  /**
   * Policy decision made at routing time.
   * Present after policy evaluation, absent while status is pending.
   */
  policy_decision?: PolicyDecision;

  /**
   * References to artifacts produced by this task.
   * Populated as execution progresses.
   */
  artifacts: ArtifactRef[];

  /**
   * Structured error detail if the task reached a failed state.
   */
  error?: TaskError;

  /** ISO 8601 creation timestamp. */
  created_at: string;

  /** ISO 8601 timestamp of last status transition. */
  updated_at: string;

  /**
   * Optional deadline after which the task should be cancelled
   * if not yet completed. ISO 8601 timestamp.
   */
  deadline?: string;

  // ── M18 retry metadata ───────────────────────────────────────────────────

  /**
   * Number of times this task has been claimed (pending → executing).
   * Starts at 0; incremented on each claim.
   */
  attempt_count?: number;

  /**
   * Maximum number of execution attempts allowed.
   * If attempt_count reaches max_attempts and the failure is transient,
   * the task transitions to failed (exhausted) instead of requeueing.
   * Default: 1 (no retry).
   */
  max_attempts?: number;

  /**
   * Classification of the most recent failure.
   * "transient" — error is likely recoverable; retry may succeed.
   * "terminal"  — error is permanent; no retry will be attempted.
   * Absent while pending / executing / completed.
   */
  last_failure_class?: "transient" | "terminal";

  /**
   * M19 — earliest time at which this task may be claimed again after a
   * transient failure requeue. ISO 8601 timestamp (UTC).
   * Present only on pending tasks that have been requeued at least once.
   * The node poll endpoint will not surface this task until retry_after <= now.
   */
  retry_after?: string;

  /**
   * M24 — optional human-readable note left by the operator when performing
   * a manual action (retry or cancellation). Records the note from the most
   * recent operator action; absent when no note was supplied.
   */
  operator_note?: string;

  /**
   * M25 — requeue provenance: indicates what caused the most recent requeue
   * of this task into pending status.
   *
   * "automatic" — the control plane requeued after a transient failure
   *               (M18 auto-retry path).
   * "manual"    — an operator explicitly requeued via POST /tasks/{id}/retry
   *               (M23 manual retry path).
   *
   * Present only while the task is pending or executing after a requeue.
   * Cleared to absent when the task reaches a terminal outcome
   * (completed, failed, cancelled) or is cancelled while waiting.
   *
   * Absent (undefined / null) for tasks that have never been requeued,
   * and for tasks created before M25.
   */
  retry_origin?: "automatic" | "manual";
}

/**
 * The structured input payload of a Task.
 * Content format is task_type-dependent.
 */
export interface TaskPayload {
  /**
   * The primary instruction or prompt for the task.
   * M29: maximum 8 000 characters. The API returns 422 for longer values.
   */
  instruction: string;

  /**
   * Optional structured context for the task.
   * Adapters may use this for additional input parameters.
   */
  context?: Record<string, unknown>;

  /**
   * Optional references to input artifacts (e.g., files, datasets)
   * that should be made available to the executing agent.
   */
  input_artifact_ids?: string[];
}

/** Structured error detail for a failed task. */
export interface TaskError {
  /** Machine-readable error code. */
  code: string;
  /** Human-readable error message. */
  message: string;
  /** Optional additional detail for debugging. */
  detail?: unknown;
}

/**
 * A lightweight task reference used in audit events and message payloads.
 */
export interface TaskRef {
  task_id: string;
  task_type: string;
  requester_node_id: string;
  status: TaskStatus;
  created_at: string;
}

/**
 * Request body posted by a node when submitting a task result.
 * Posted to POST /tasks/{task_id}/result.
 */
export interface TaskResultRequest {
  /**
   * Terminal status after execution.
   * "completed" if the task finished successfully, "failed" on error.
   */
  status: "completed" | "failed" | "cancelled";

  /**
   * Artifacts produced during execution.
   * Empty array for tasks that produce no output.
   */
  artifacts: Artifact[];

  /**
   * Structured error, present only when status is "failed".
   */
  error?: TaskError;

  /**
   * M18 — failure classification, present only when status is "failed".
   *
   * "transient" — the error is likely transient (network timeout, rate limit,
   *               adapter crash). The control plane will requeue the task for
   *               retry if attempt_count < max_attempts.
   *
   * "terminal"  — the error is permanent (invalid input, auth failure,
   *               unsupported operation). No retry will be attempted.
   *
   * Adapter errors with an error code starting "TRANSIENT_" are automatically
   * classified as transient by the node daemon. All other errors default to
   * terminal when this field is omitted.
   */
  failure_class?: "transient" | "terminal";
}

/**
 * M18 — Request body for POST /tasks (task creation).
 * Allows callers to opt in to bounded retry by setting max_attempts > 1.
 */
export interface CreateTaskRequest {
  task_type: string;
  target_node_id?: string;
  target_agent_id?: string;
  payload: TaskPayload;
  priority?: number;
  deadline?: string;
  requester_user_id?: string;
  /**
   * Maximum number of execution attempts before a transient failure becomes
   * terminal. Default: 1 (standard no-retry behaviour).
   * Set to 2 or more to enable automatic retry on transient failures.
   */
  max_attempts?: number;
}

/**
 * Acknowledgement returned when a node successfully claims a pending task.
 * Returned by POST /tasks/{task_id}/claim.
 */
export interface TaskClaimAck {
  task_id: string;
  status: TaskStatus;
  /** The node_id that claimed this task (should match the authenticated node). */
  node_id: string;
}

/**
 * M31 — Paginated task list response envelope.
 *
 * Returned by GET /tasks. Includes the page of tasks plus the total count
 * of matching rows (before limit/offset), enabling accurate page indicators
 * and "has next page" logic without a second request.
 */
export interface TaskPage {
  tasks: Task[];
  /** Total matching rows (before limit/offset). */
  total: number;
  /** The limit used for this page (capped at 200 server-side). */
  limit: number;
  /** The offset used for this page. */
  offset: number;
}

/**
 * Request body for POST /tasks/{task_id}/approve or /reject.
 * Sent by a human operator via the dashboard or API.
 */
export interface TaskApprovalRequest {
  /**
   * Optional human-readable reason for the approval or rejection.
   * M29: maximum 1 000 characters. The API returns 422 for longer values.
   */
  reason?: string;
}

/**
 * Response from POST /tasks/{task_id}/approve or /reject.
 */
export interface TaskApprovalAck {
  task_id: string;
  /** New status after the decision: "pending" (approved) or "failed" (rejected). */
  status: TaskStatus;
  /** Echo of the provided reason, if any. */
  reason?: string;
}
