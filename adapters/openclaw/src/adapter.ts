/**
 * @agentlink/adapter-openclaw — OpenClawAdapter
 *
 * Translates OpenClaw runtime agents and tasks into AgentLink primitives.
 *
 * This is the FIRST adapter implementation for AgentLink.
 * It demonstrates the adapter pattern and validates the AdapterBase contract.
 *
 * ─────────────────────────────────────────────
 * Current state: Phase 1 stub
 * ─────────────────────────────────────────────
 *
 * The adapter compiles and satisfies the AdapterBase interface.
 * All methods that require a live OpenClaw runtime are stubbed with
 * clear TODO markers.
 *
 * ─────────────────────────────────────────────
 * TODO (Phase 3 — Milestone 3): Implement discoverAgents()
 * ─────────────────────────────────────────────
 *
 * To implement discovery, we need to know:
 *  - OpenClaw API endpoint format (e.g., GET /agents or equivalent)
 *  - OpenClaw agent object schema
 *  - How OpenClaw identifies agent capabilities
 *  - Authentication mechanism (API key, local socket, etc.)
 *
 * Reference: When OpenClaw's API surface is available, implement:
 *  1. HTTP GET to OPENCLAW_BASE_URL/agents (or equivalent)
 *  2. Map each OpenClaw agent to an AgentLink Agent object
 *  3. Map OpenClaw capabilities to CapabilityCategory values
 *
 * ─────────────────────────────────────────────
 * TODO (Phase 3 — Milestone 5): Implement executeTask()
 * ─────────────────────────────────────────────
 *
 * To implement task execution, we need to know:
 *  - OpenClaw's task submission API
 *  - How to stream or poll for task progress
 *  - How OpenClaw returns results
 *  - How to map results into AgentLink Artifacts
 */

import {
  AdapterBase,
  AdapterError,
  AdapterHealth,
  Agent,
  AgentStatus,
  Artifact,
  RuntimeType,
  Task,
} from "@agentlink/protocol";
import { createLogger, nowIso } from "@agentlink/utils";

const logger = createLogger("adapter:openclaw");

/** Configuration accepted by the OpenClaw adapter. */
export interface OpenClawAdapterConfig {
  /**
   * Base URL of the local OpenClaw runtime.
   * Typically set via OPENCLAW_BASE_URL environment variable.
   * Example: "http://localhost:8080"
   */
  baseUrl: string;

  /**
   * Optional API key for OpenClaw authentication.
   * TODO (Phase 3): Load from node's secure credential store.
   */
  apiKey?: string;

  /**
   * How long to wait for an OpenClaw response before timing out (ms).
   * Default: 10000
   */
  timeoutMs?: number;
}

export class OpenClawAdapter implements AdapterBase {
  readonly type = RuntimeType.OpenClaw;
  readonly version = "0.1.0";

  private config: OpenClawAdapterConfig | null = null;
  private initialized = false;

  async initialize(config: unknown): Promise<void> {
    this.config = config as OpenClawAdapterConfig;
    this.initialized = true;

    logger.info("OpenClaw adapter initialized (stub)", {
      baseUrl: this.config.baseUrl,
    });

    // TODO (Phase 3): Verify connectivity to OpenClaw runtime on init.
    // Ping OPENCLAW_BASE_URL/health or equivalent to confirm reachability.
  }

  async discoverAgents(): Promise<Agent[]> {
    this.assertInitialized();

    logger.debug("discoverAgents called (stub — returning empty list)");

    // TODO (Phase 3): Implement OpenClaw agent discovery.
    // 1. GET {baseUrl}/agents (or OpenClaw-specific discovery endpoint)
    // 2. Map each OpenClaw agent to the AgentLink Agent interface
    // 3. Map OpenClaw capabilities to CapabilityCategory values
    // 4. Return the normalized array
    //
    // On error: throw AdapterError with code "DISCOVERY_FAILED"

    return [];
  }

  async executeTask(task: Task): Promise<Artifact[]> {
    this.assertInitialized();

    logger.info("executeTask called (stub — not yet implemented)", {
      task_id: task.task_id,
      task_type: task.task_type,
    });

    // TODO (Phase 3/5): Implement OpenClaw task execution.
    // 1. Translate task.payload.instruction into OpenClaw's input format
    // 2. POST to {baseUrl}/tasks or equivalent
    // 3. Poll or stream for progress (emit task_progress messages)
    // 4. Map the result into one or more Artifact objects
    // 5. Return the artifacts array
    //
    // On error: throw AdapterError with code "EXECUTION_FAILED"

    throw new AdapterError(
      "NOT_IMPLEMENTED",
      "OpenClaw task execution not yet implemented",
      RuntimeType.OpenClaw,
      { task_id: task.task_id }
    );
  }

  async getHealth(): Promise<AdapterHealth> {
    if (!this.initialized) {
      return {
        status: AgentStatus.Offline,
        detail: "Adapter not initialized",
        checked_at: nowIso(),
      };
    }

    // TODO (Phase 3): Actually ping the OpenClaw runtime health endpoint.
    // Return AgentStatus.Error if the runtime is unreachable.

    return {
      status: AgentStatus.Available,
      detail: "Stub health check — always reports available",
      checked_at: nowIso(),
    };
  }

  async shutdown(): Promise<void> {
    logger.info("OpenClaw adapter shutting down");
    this.initialized = false;
    // TODO (Phase 3): Clean up any open HTTP connections or subscriptions.
  }

  private assertInitialized(): void {
    if (!this.initialized || !this.config) {
      throw new AdapterError(
        "NOT_INITIALIZED",
        "OpenClaw adapter has not been initialized. Call initialize() first.",
        RuntimeType.OpenClaw
      );
    }
  }
}
