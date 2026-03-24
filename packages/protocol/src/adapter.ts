/**
 * @agentlink/protocol — AdapterBase
 *
 * The AdapterBase interface is the contract that every AgentLink adapter
 * must implement. Adapters translate external runtime concepts
 * (OpenClaw agents, REST services, LangGraph graphs, etc.) into
 * normalized AgentLink primitives.
 *
 * Key design rules:
 *  - Adapters must be isolated. Adapter failures must not crash the node.
 *  - Adapters must not import from other adapters.
 *  - Adapters must not leak runtime-specific types into protocol code.
 *  - Adapters must declare their capabilities and runtime type.
 *  - All adapter errors must be structured (use AdapterError).
 *
 * To implement a new adapter:
 *  1. Create a package under adapters/<runtime-name>/
 *  2. Implement the AdapterBase interface
 *  3. Export the adapter class as the default export
 *  4. Register the adapter in the node's adapter loader
 *
 * See docs/adapters/adapter-guide.md for detailed instructions.
 *
 * Protocol version: 0.1.0
 */

import { RuntimeType, AgentStatus } from "./enums";
import { Agent } from "./agent";
import { Task } from "./task";
import { Artifact } from "./artifact";

/**
 * The interface every AgentLink adapter must implement.
 *
 * Adapters are loaded by the node daemon at startup.
 * The node calls initialize() once, then polls for agents
 * and dispatches tasks as needed.
 */
export interface AdapterBase {
  /** The runtime type this adapter supports. */
  readonly type: RuntimeType;

  /**
   * Semantic version of this adapter implementation.
   * Separate from the protocol version.
   */
  readonly version: string;

  /**
   * Initialize the adapter with its configuration.
   * Called once at node startup before any other method.
   *
   * @param config - Adapter-specific configuration object.
   *   Shape is defined by the adapter. Must not include secrets — use
   *   environment variables or the node's secure credential store.
   *
   * @throws AdapterError if initialization fails.
   */
  initialize(config: unknown): Promise<void>;

  /**
   * Discover agents available through this adapter's runtime.
   * Called periodically by the node to refresh agent registry.
   *
   * @returns Array of normalized Agent objects.
   * @throws AdapterError if discovery fails.
   */
  discoverAgents(): Promise<Agent[]>;

  /**
   * Execute a task using this adapter's runtime.
   * Called by the node after routing and policy approval.
   *
   * @param task - The normalized task envelope.
   * @returns Array of produced Artifacts.
   * @throws AdapterError if execution fails.
   */
  executeTask(task: Task): Promise<Artifact[]>;

  /**
   * Report the current health of the adapter and its runtime.
   *
   * @returns Health status and optional detail message.
   */
  getHealth(): Promise<AdapterHealth>;

  /**
   * Gracefully shut down the adapter.
   * Called when the node is stopping or when the adapter is being unloaded.
   */
  shutdown(): Promise<void>;

  /**
   * Optional: request cancellation of a running task.
   *
   * Only implement this if the underlying runtime supports safe mid-execution
   * interruption (e.g. an HTTP DELETE to an external service, cancelling an
   * async job, closing a streaming connection).
   *
   * If not implemented, cancellation is cooperative: the node checks task
   * status before and after execution and submits a cancelled result if a
   * cancel_requested signal is observed.
   *
   * Implementations must be idempotent and must not throw if the task has
   * already finished.
   *
   * @param taskId - The task_id to cancel.
   */
  cancelTask?(taskId: string): Promise<void>;
}

/**
 * Health report returned by an adapter.
 */
export interface AdapterHealth {
  /** The adapter's own reported status. */
  status: AgentStatus;
  /** Human-readable detail, especially useful when status is Error or Offline. */
  detail?: string;
  /** ISO 8601 timestamp of the health check. */
  checked_at: string;
}

/**
 * Structured error thrown by adapter implementations.
 * Node code must catch AdapterError and handle adapter failures gracefully.
 */
export class AdapterError extends Error {
  /** Machine-readable error code. */
  readonly code: string;

  /** The adapter type that produced this error. */
  readonly adapterType: RuntimeType;

  /** Optional additional context. */
  readonly detail?: unknown;

  constructor(
    code: string,
    message: string,
    adapterType: RuntimeType,
    detail?: unknown
  ) {
    super(message);
    this.name = "AdapterError";
    this.code = code;
    this.adapterType = adapterType;
    this.detail = detail;
  }
}
