/**
 * @agentlink/protocol — Agent
 *
 * An Agent is a discoverable execution entity exposed through an adapter.
 * Agents are runtime-specific processes (OpenClaw agents, REST services,
 * LangGraph graphs, etc.) that have been mapped into AgentLink primitives
 * by their respective adapters.
 *
 * Adapters discover agents and produce AgentCard objects.
 * The AgentCard is the public-facing description visible to other nodes
 * within policy-permitted boundaries.
 *
 * Protocol version: 0.1.0
 */

import { AgentStatus, RuntimeType, PrivacyClass } from "./enums";
import { Capability } from "./capability";

/**
 * The full Agent record as registered with the control plane.
 */
export interface Agent {
  /** Stable identifier, typically derived from adapter + runtime-specific ID. */
  agent_id: string;

  /** The node this agent was discovered on. */
  node_id: string;

  /** Human-readable name. */
  display_name: string;

  /**
   * Role or function description.
   * Example: "Research assistant", "Code executor", "Data analyst"
   */
  role?: string;

  /** Longer description of what this agent does. */
  description?: string;

  /** The type of runtime this agent runs on. */
  runtime_type: RuntimeType;

  /** Capabilities this agent exposes. */
  capabilities: Capability[];

  /**
   * Input modalities this agent accepts.
   * Examples: ["text", "json", "image"]
   */
  input_modes: string[];

  /**
   * Output modalities this agent can produce.
   * Examples: ["text", "json", "markdown"]
   */
  output_modes: string[];

  /**
   * Categories of tasks this agent can handle.
   * Examples: ["research", "code", "analysis"]
   */
  supported_task_categories: string[];

  /** Privacy classification controlling who can see and use this agent. */
  privacy_class: PrivacyClass;

  /**
   * Whether tasks dispatched to this agent require explicit approval
   * before execution.
   */
  requires_approval: boolean;

  /** Current operational status. */
  status: AgentStatus;

  /** ISO 8601 creation timestamp. */
  created_at: string;

  /** ISO 8601 timestamp of last status update. */
  updated_at: string;
}

/**
 * A public-facing summary card for an agent.
 * Shared with remote nodes during capability discovery.
 * Must not include sensitive or private runtime details.
 */
export interface AgentCard {
  agent_id: string;
  node_id: string;
  display_name: string;
  role?: string;
  description?: string;
  runtime_type: RuntimeType;
  capabilities: Capability[];
  input_modes: string[];
  output_modes: string[];
  supported_task_categories: string[];
  requires_approval: boolean;
  status: AgentStatus;
  /**
   * ISO 8601 timestamp of when this agent was last confirmed present by
   * the node's discovery scheduler. Updated on every successful republish.
   * Null for agents that have never been re-discovered since the schema was added.
   */
  last_discovered_at?: string;
}
