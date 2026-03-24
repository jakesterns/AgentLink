/**
 * @agentlink/protocol — Message
 *
 * A Message is the lowest-level communication object used for coordination,
 * state updates, negotiation, heartbeats, and task lifecycle events.
 *
 * Messages flow between nodes over the transport layer (WebSocket or relay).
 * All messages must carry a type, a correlation id for tracing, and
 * a well-defined payload structure.
 *
 * Protocol version: 0.1.0
 */

import { MessageType } from "./enums";
import { TaskRef, TaskError } from "./task";
import { ArtifactRef } from "./artifact";
import { PolicyDecision } from "./policy";

/**
 * The envelope that wraps every AgentLink protocol message.
 */
export interface Message<T = unknown> {
  /** Unique identifier for this message. */
  message_id: string;

  /** The type of this message, which determines the payload shape. */
  type: MessageType;

  /** The node_id of the sender. */
  from_node_id: string;

  /**
   * The node_id of the intended recipient.
   * May be absent for broadcast messages (e.g., heartbeats to control plane).
   */
  to_node_id?: string;

  /**
   * Correlation ID linking this message to a task or request chain.
   * All messages in the same operation chain share a correlation_id.
   */
  correlation_id: string;

  /** The typed payload for this message. */
  payload: T;

  /** ISO 8601 timestamp of message creation. */
  created_at: string;

  /**
   * Protocol version the sender is using.
   * Receivers must handle graceful degradation when versions differ.
   */
  protocol_version: string;
}

// ─────────────────────────────────────────────
// Typed payload shapes per MessageType
// ─────────────────────────────────────────────

/** Payload for MessageType.Request — initiate an action. */
export interface RequestPayload {
  /** The action being requested. */
  action: string;
  /** Action-specific parameters. */
  params?: Record<string, unknown>;
}

/** Payload for MessageType.Response — reply to a request. */
export interface ResponsePayload {
  success: boolean;
  data?: unknown;
  error?: { code: string; message: string };
}

/** Payload for MessageType.StatusUpdate — intermediate state change. */
export interface StatusUpdatePayload {
  task: TaskRef;
  message?: string;
  progress_percent?: number;
}

/** Payload for MessageType.ApprovalRequest — human approval needed. */
export interface ApprovalRequestPayload {
  task: TaskRef;
  policy_decision: PolicyDecision;
  /** Human-readable description of what requires approval. */
  description: string;
  /** ISO 8601 deadline by which approval must be given. */
  expires_at?: string;
}

/** Payload for MessageType.PolicyViolation — action blocked by policy. */
export interface PolicyViolationPayload {
  task?: TaskRef;
  policy_decision: PolicyDecision;
  blocked_action: string;
}

/** Payload for MessageType.ArtifactReady — artifact is available. */
export interface ArtifactReadyPayload {
  task: TaskRef;
  artifact: ArtifactRef;
}

/** Payload for MessageType.Heartbeat — periodic node presence signal. */
export interface HeartbeatPayload {
  node_id: string;
  status: string;
  agent_count: number;
  /** ISO 8601 timestamp. */
  timestamp: string;
}

/** Payload for MessageType.TaskProgress — streaming execution update. */
export interface TaskProgressPayload {
  task: TaskRef;
  chunk?: string;
  progress_percent?: number;
  message?: string;
}

/** Payload for MessageType.TaskResult — terminal result. */
export interface TaskResultPayload {
  task: TaskRef;
  artifacts: ArtifactRef[];
  error?: TaskError;
}

// ─────────────────────────────────────────────
// Convenience typed Message variants
// ─────────────────────────────────────────────

export type RequestMessage = Message<RequestPayload>;
export type ResponseMessage = Message<ResponsePayload>;
export type StatusUpdateMessage = Message<StatusUpdatePayload>;
export type ApprovalRequestMessage = Message<ApprovalRequestPayload>;
export type PolicyViolationMessage = Message<PolicyViolationPayload>;
export type ArtifactReadyMessage = Message<ArtifactReadyPayload>;
export type HeartbeatMessage = Message<HeartbeatPayload>;
export type TaskProgressMessage = Message<TaskProgressPayload>;
export type TaskResultMessage = Message<TaskResultPayload>;
