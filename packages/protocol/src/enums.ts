/**
 * @agentlink/protocol — enums
 *
 * All shared enumerations used across AgentLink domain models.
 * Adapters, API handlers, and node runtime code must all use
 * these values — do not define equivalent enums elsewhere.
 *
 * When adding a new value, bump the protocol version and add
 * a compatibility note.
 *
 * Protocol version: 0.1.0
 */

/** Lifecycle states of an installed AgentLink node. */
export enum NodeStatus {
  /** Node is connected and healthy. */
  Online = "online",
  /** Node is not reachable. */
  Offline = "offline",
  /** Node is reachable but reporting degraded health. */
  Degraded = "degraded",
  /** Node has started the enrollment flow but is not yet confirmed. */
  Enrolling = "enrolling",
}

/** Lifecycle states of a discoverable agent. */
export enum AgentStatus {
  /** Agent is ready to accept tasks. */
  Available = "available",
  /** Agent is currently executing a task. */
  Busy = "busy",
  /** Agent is not reachable by its adapter. */
  Offline = "offline",
  /** Agent is reachable but reporting an internal error. */
  Error = "error",
}

/**
 * Full lifecycle of a Task from creation to terminal state.
 *
 * M4 active transitions (HTTP polling, no policy engine):
 *   Pending ──claim──► Executing ──result──► Completed
 *                                └──result──► Failed
 *
 * Deferred states (reserved — not entered in M4):
 *   Routing   — Phase 5: async routing queue
 *   Approved  — Phase 5: policy approval flow
 *   Streaming — Phase 5: SSE partial result streaming
 *   Cancelled — Phase 5: deadline expiry / explicit cancel
 */
export enum TaskStatus {
  /**
   * Task has been routed to an agent that requires human approval.
   * Cannot be claimed until approved via POST /tasks/{id}/approve.
   */
  PendingApproval = "pending_approval",
  /** Task has been created and routed; waiting to be claimed by the target node. */
  Pending = "pending",
  /** [Phase 6] Task is being evaluated by the async routing engine. */
  Routing = "routing",
  /** [Phase 5] Task has been approved by policy and is queued for execution. */
  Approved = "approved",
  /** Task is actively executing on the target node. */
  Executing = "executing",
  /** Operator has requested cancellation of an executing task. Node must acknowledge. */
  CancelRequested = "cancel_requested",
  /** [Phase 5] Task is executing and streaming partial results. */
  Streaming = "streaming",
  /** Task completed successfully. */
  Completed = "completed",
  /** Task failed with an error. */
  Failed = "failed",
  /** [Phase 5] Task was cancelled before or during execution. */
  Cancelled = "cancelled",
  /** Task was blocked by policy before execution; recorded for audit purposes. */
  Denied = "denied",
}

/** Types of messages exchanged over the AgentLink protocol. */
export enum MessageType {
  /** Outbound request to initiate an action. */
  Request = "request",
  /** Response to a prior request. */
  Response = "response",
  /** Intermediate state update for a long-running operation. */
  StatusUpdate = "status_update",
  /** A policy boundary was crossed — approval is required. */
  ApprovalRequest = "approval_request",
  /** A policy violation was detected and action was blocked. */
  PolicyViolation = "policy_violation",
  /** An artifact produced by a task is ready to be retrieved. */
  ArtifactReady = "artifact_ready",
  /** Periodic presence signal from a node. */
  Heartbeat = "heartbeat",
  /** Incremental progress event during task execution. */
  TaskProgress = "task_progress",
  /** Terminal result from a completed task. */
  TaskResult = "task_result",
}

/** MIME-like types for produced Artifacts. */
export enum ArtifactType {
  Text = "text",
  Json = "json",
  Markdown = "markdown",
  Image = "image",
  LogBundle = "log_bundle",
  Archive = "archive",
  Dataset = "dataset",
  /** A URI pointing to secure external storage rather than inline data. */
  Uri = "uri",
}

/** Policy decision effect. */
export enum PolicyEffect {
  Allow = "allow",
  Deny = "deny",
  RequireApproval = "require_approval",
}

/** Meaningful system actions captured in AuditEvents. */
export enum AuditAction {
  NodeLinked = "node_linked",
  PermissionGranted = "permission_granted",
  AgentExposed = "agent_exposed",
  // Task lifecycle (M6/M7)
  TaskAccepted = "task_accepted",
  TaskCreated = "task_created",
  TaskClaimed = "task_claimed",
  TaskCompleted = "task_completed",
  TaskFailed = "task_failed",
  TaskCancelled = "task_cancelled",
  TaskCancelRequested = "task_cancel_requested",
  // Retry lifecycle (M18/M23)
  TaskRetried = "task_retried",
  TaskRetryExhausted = "task_retry_exhausted",
  TaskManuallyRetried = "task_manually_retried",
  // Tool + artifact
  ToolExecuted = "tool_executed",
  ArtifactTransferred = "artifact_transferred",
  // Policy
  PolicyDenied = "policy_denied",
  // Approval gate (M5)
  ApprovalRequested = "approval_requested",
  ApprovalGranted = "approval_granted",
  ApprovalDenied = "approval_denied",
  // Infrastructure
  KeyRotated = "key_rotated",
  NodeConnected = "node_connected",
  NodeDisconnected = "node_disconnected",
  InviteSent = "invite_sent",
  InviteAccepted = "invite_accepted",
  InviteRevoked = "invite_revoked",
  InviteFailed = "invite_failed",
  MemberAdded = "member_added",
  MemberRemoved = "member_removed",
  MemberRoleChanged = "member_role_changed",
  OrgCreated = "org_created",
  TrustLinkCreated = "trust_link_created",
  TrustLinkRevoked = "trust_link_revoked",
}

/** Organization membership roles — ordered by privilege level. */
export enum OrgRole {
  Owner = "owner",
  Admin = "admin",
  Operator = "operator",
  Viewer = "viewer",
}

/** Lifecycle states for organization invitations. */
export enum InviteStatus {
  Pending = "pending",
  Accepted = "accepted",
  Revoked = "revoked",
  Expired = "expired",
}

/** Lifecycle states for peer trust links. */
export enum TrustLinkStatus {
  Active = "active",
  Revoked = "revoked",
}

/** Structured categories of capabilities a node or agent can declare. */
export enum CapabilityCategory {
  ExecuteCode = "execute_code",
  BrowserResearch = "browser_research",
  LocalLlmInference = "local_llm_inference",
  GpuAcceleration = "gpu_acceleration",
  SqlQuery = "sql_query",
  FileProcessing = "file_processing",
  WebhookDispatch = "webhook_dispatch",
  VectorSearch = "vector_search",
  ImageGeneration = "image_generation",
  ShellTooling = "shell_tooling",
  Custom = "custom",
}

/** Identifies the external runtime type behind an adapter. */
export enum RuntimeType {
  OpenClaw = "openclaw",
  GenericRest = "generic_rest",
  GenericWebSocket = "generic_websocket",
  LangGraph = "langgraph",
  Custom = "custom",
}

/**
 * Privacy classification for a node, agent, task, or artifact.
 * Controls what can be shared with remote peers.
 */
export enum PrivacyClass {
  /** Freely shareable with any linked node. */
  Public = "public",
  /** Shareable within an org or trusted circle, not externally. */
  Internal = "internal",
  /** Requires explicit per-peer approval before sharing. */
  Confidential = "confidential",
  /** Never leaves the originating node. */
  Restricted = "restricted",
}
