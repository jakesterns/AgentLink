/**
 * @agentlink/adapter-generic-rest — GenericRestAdapter
 *
 * Allows any HTTP/REST service to participate in the AgentLink network.
 *
 * Contract expected from the remote service:
 *
 *   POST {baseUrl}/execute
 *     Request:  { task_id, task_type, instruction, context, input_artifact_ids }
 *     Response: { output: string, artifact_type?: string, label?: string }
 *               OR on error: HTTP 4xx/5xx (body treated as error message)
 *
 *   GET {baseUrl}/health  (optional)
 *     Response: { status: "ok" | "degraded" | "offline" }
 *
 * Agent registration:
 *   Generic REST services have no standard discovery protocol.
 *   Declare agent capabilities explicitly via agentMetadata in config.
 *   If not set, discoverAgents() returns an empty list and the node
 *   must be targeted directly by node_id or target_agent_id.
 *
 *   TODO (Phase 7): Support GET /agent-card for auto-discovery.
 *
 * Protocol version: 0.1.0
 */

import {
  AdapterBase,
  AdapterError,
  AdapterHealth,
  Agent,
  AgentStatus,
  Artifact,
  ArtifactType,
  PrivacyClass,
  RuntimeType,
  Task,
} from "@agentlink/protocol";
import { createLogger, nowIso } from "@agentlink/utils";
import * as crypto from "crypto";

const logger = createLogger("adapter:generic-rest");

/** Configuration accepted by the generic REST adapter. */
export interface GenericRestAdapterConfig {
  /**
   * Base URL of the remote REST agent.
   * Example: "https://my-agent.example.com/api"
   * The adapter will POST to {baseUrl}/execute.
   */
  baseUrl: string;

  /**
   * Optional Bearer token for authentication with the remote service.
   */
  bearerToken?: string;

  /**
   * Manually declared agent metadata for this REST endpoint.
   * Required for the adapter to register an agent with the control plane.
   *
   * TODO (Phase 7): Support auto-discovery via GET /agent-card convention.
   */
  agentMetadata?: {
    agent_id?: string;
    display_name: string;
    description?: string;
    supported_task_categories?: string[];
  };

  /** Request timeout in ms. Default: 30000 */
  timeoutMs?: number;
}

/** Shape of the JSON response the remote service must return for a successful task. */
interface RestExecuteResponse {
  /** Primary output text/content. Required. */
  output: string;
  /** Optional artifact type hint. Defaults to "text". */
  artifact_type?: string;
  /** Optional human-readable label for the artifact. */
  label?: string;
}

export class GenericRestAdapter implements AdapterBase {
  readonly type = RuntimeType.GenericRest;
  readonly version = "0.1.0";

  private config: GenericRestAdapterConfig | null = null;
  private initialized = false;

  async initialize(config: unknown): Promise<void> {
    this.config = config as GenericRestAdapterConfig;
    this.initialized = true;
    logger.info("Generic REST adapter initialized", {
      baseUrl: this.config.baseUrl,
      hasToken: !!this.config.bearerToken,
      hasMetadata: !!this.config.agentMetadata,
    });
  }

  async discoverAgents(): Promise<Agent[]> {
    this.assertInitialized();
    const cfg = this.config!;

    if (!cfg.agentMetadata) {
      logger.debug("No agentMetadata configured — returning empty agent list");
      return [];
    }

    // Build a minimal Agent from the static config metadata.
    // The node will register this agent with the control plane.
    const agentId = cfg.agentMetadata.agent_id
      ?? `generic-rest-${Buffer.from(cfg.baseUrl).toString("base64url").slice(0, 16)}`;

    const agent: Agent = {
      agent_id: agentId,
      node_id: "",  // set to the enrolling node's ID by the node daemon
      display_name: cfg.agentMetadata.display_name,
      description: cfg.agentMetadata.description,
      runtime_type: RuntimeType.GenericRest,
      capabilities: [],
      input_modes: ["text"],
      output_modes: ["text"],
      supported_task_categories: cfg.agentMetadata.supported_task_categories ?? [],
      privacy_class: PrivacyClass.Internal,
      requires_approval: false,
      status: AgentStatus.Available,
      created_at: nowIso(),
      updated_at: nowIso(),
    };

    logger.debug("Discovered 1 agent from static config", { agent_id: agentId });
    return [agent];
  }

  async executeTask(task: Task): Promise<Artifact[]> {
    this.assertInitialized();
    const cfg = this.config!;

    const executeUrl = `${cfg.baseUrl}/execute`;
    const timeoutMs = cfg.timeoutMs ?? 30_000;

    logger.info("Executing task via generic REST", {
      task_id: task.task_id,
      task_type: task.task_type,
      url: executeUrl,
    });

    const requestBody = {
      task_id: task.task_id,
      task_type: task.task_type,
      instruction: task.payload.instruction,
      context: task.payload.context ?? {},
      input_artifact_ids: task.payload.input_artifact_ids ?? [],
    };

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (cfg.bearerToken) {
      headers["Authorization"] = `Bearer ${cfg.bearerToken}`;
    }

    let response: Response;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        response = await fetch(executeUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new AdapterError(
        "NETWORK_ERROR",
        `Request to ${executeUrl} failed: ${msg}`,
        RuntimeType.GenericRest,
        { task_id: task.task_id }
      );
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new AdapterError(
        "REMOTE_ERROR",
        `Remote agent returned HTTP ${response.status}: ${body.slice(0, 200)}`,
        RuntimeType.GenericRest,
        { task_id: task.task_id, http_status: response.status }
      );
    }

    let data: RestExecuteResponse;
    try {
      data = await response.json() as RestExecuteResponse;
    } catch (err) {
      throw new AdapterError(
        "INVALID_RESPONSE",
        "Remote agent response was not valid JSON",
        RuntimeType.GenericRest,
        { task_id: task.task_id }
      );
    }

    if (!data.output) {
      throw new AdapterError(
        "INVALID_RESPONSE",
        "Remote agent response missing required 'output' field",
        RuntimeType.GenericRest,
        { task_id: task.task_id, received: data }
      );
    }

    // Map the response to an Artifact.
    const artifactType = (data.artifact_type as ArtifactType | undefined) ?? ArtifactType.Text;
    const payload = String(data.output);
    const checksum = "sha256:" + crypto
      .createHash("sha256")
      .update(payload)
      .digest("hex");

    const artifact: Artifact = {
      artifact_id: crypto.randomUUID(),
      task_id: task.task_id,
      produced_by_node_id: "",  // filled in by task poller before submission
      artifact_type: artifactType,
      label: data.label ?? `${task.task_type} result`,
      payload,
      mime_type: artifactType === ArtifactType.Json ? "application/json" : "text/plain",
      size_bytes: Buffer.byteLength(payload, "utf8"),
      privacy_class: task.privacy_class as unknown as PrivacyClass,
      checksum,
      created_at: nowIso(),
    };

    logger.info("Task execution complete", {
      task_id: task.task_id,
      artifact_id: artifact.artifact_id,
      size_bytes: artifact.size_bytes,
    });

    return [artifact];
  }

  async getHealth(): Promise<AdapterHealth> {
    if (!this.initialized || !this.config) {
      return {
        status: AgentStatus.Offline,
        detail: "Adapter not initialized",
        checked_at: nowIso(),
      };
    }

    // Attempt GET /health; fall back gracefully if the endpoint is absent.
    try {
      const healthUrl = `${this.config.baseUrl}/health`;
      const response = await fetch(healthUrl, {
        signal: AbortSignal.timeout(5_000),
      });

      if (response.ok) {
        const data = await response.json() as { status?: string };
        const ok = data.status === "ok" || data.status === undefined;
        return {
          status: ok ? AgentStatus.Available : AgentStatus.Degraded,
          detail: data.status ?? "ok",
          checked_at: nowIso(),
        };
      }
    } catch {
      // Health endpoint absent or network error — report available anyway
      // since the service might not implement the optional /health path.
    }

    return {
      status: AgentStatus.Available,
      detail: "Health endpoint not reachable; assuming available",
      checked_at: nowIso(),
    };
  }

  async shutdown(): Promise<void> {
    logger.info("Generic REST adapter shutting down");
    this.initialized = false;
    this.config = null;
  }

  private assertInitialized(): void {
    if (!this.initialized || !this.config) {
      throw new AdapterError(
        "NOT_INITIALIZED",
        "Generic REST adapter has not been initialized. Call initialize() first.",
        RuntimeType.GenericRest
      );
    }
  }
}
