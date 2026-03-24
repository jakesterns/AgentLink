/**
 * @agentlink/protocol — Capability
 *
 * A Capability is a structured declaration of what a node or agent
 * can do. Capabilities are published to the control plane and used
 * by the routing engine to select appropriate execution targets.
 *
 * Capabilities must be versioned. When the shape of a capability
 * changes in a backwards-incompatible way, bump the version field.
 *
 * Protocol version: 0.1.0
 */

import { CapabilityCategory } from "./enums";

/**
 * A single declared capability of a node or agent.
 *
 * Adapters are responsible for mapping runtime-specific capabilities
 * into this normalized form. Core protocol code must never import
 * adapter-specific types.
 */
export interface Capability {
  /** Unique identifier for this capability declaration. */
  capability_id: string;

  /** The structured category this capability belongs to. */
  category: CapabilityCategory;

  /**
   * Human-readable name.
   * Example: "Local LLM Inference (Llama 3.1 70B)"
   */
  display_name: string;

  /** Optional description of what this capability provides. */
  description?: string;

  /**
   * Semantic version of this capability's interface.
   * Increment when the input/output contract changes.
   */
  version: string;

  /**
   * Arbitrary metadata for adapter-specific capability details.
   * Examples: supported model names, max tokens, supported file types.
   * Core protocol code must not rely on the contents of this field.
   */
  metadata?: Record<string, unknown>;
}

/**
 * A summary of capabilities declared by a node or agent.
 * Used in heartbeats and discovery responses.
 */
export interface CapabilitySummary {
  capabilities: Capability[];
  /** ISO 8601 timestamp of the last time the capability list was refreshed. */
  last_updated: string;
}
