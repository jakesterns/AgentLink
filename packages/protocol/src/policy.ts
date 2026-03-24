/**
 * @agentlink/protocol — Policy
 *
 * A Policy defines what is permitted between nodes, agents, tools,
 * and artifact transfers. Policies are evaluated by the local node's
 * policy engine before any significant action is taken.
 *
 * Zero-trust by default: if no policy explicitly allows an action,
 * that action is denied. Policies are never implicitly inherited.
 *
 * Policy dimensions:
 *  - node visibility: which nodes are discoverable
 *  - agent visibility: which agents are shareable
 *  - tool usage: which tool categories can be invoked
 *  - execution mode: read-only vs. action-capable
 *  - artifact egress: what can leave a node
 *  - quotas: per-user or per-node rate limits
 *  - approval gates: actions that require human approval
 *  - time bounds: time-limited or session-scoped grants
 *
 * Protocol version: 0.1.0
 */

import { PolicyEffect, PrivacyClass, CapabilityCategory } from "./enums";

/**
 * A single policy rule that governs one dimension of access.
 */
export interface PolicyRule {
  /** Unique identifier for this rule. */
  rule_id: string;

  /** Human-readable description of what this rule governs. */
  description?: string;

  /** The subject of this rule: "node", "agent", "tool", "artifact", "task" */
  resource_type: string;

  /**
   * Optional specific resource IDs this rule applies to.
   * If empty, the rule applies to all resources of resource_type.
   */
  resource_ids?: string[];

  /**
   * Optional capability categories this rule applies to.
   * If empty, the rule applies regardless of capability.
   */
  capability_categories?: CapabilityCategory[];

  /** The decision this rule enforces. */
  effect: PolicyEffect;

  /**
   * Optional ISO 8601 expiry for time-bound grants.
   * After this time, the rule is treated as if it does not exist.
   */
  expires_at?: string;

  /** ISO 8601 creation timestamp. */
  created_at: string;
}

/**
 * A named policy set binding rules to a relationship between
 * a source node/user and a target node/user.
 */
export interface Policy {
  /** Unique identifier for this policy. */
  policy_id: string;

  /** Human-readable name. */
  name: string;

  /** Optional description of this policy's purpose. */
  description?: string;

  /** The node that this policy is applied on (the enforcing node). */
  node_id: string;

  /**
   * The principal this policy governs access from.
   * May be a node_id, owner_id, or org_id.
   */
  principal_id: string;

  /** Type of the principal: "node" | "user" | "org" */
  principal_type: string;

  /**
   * The maximum privacy class of resources that may be shared
   * under this policy. Resources with a higher privacy class
   * are automatically excluded regardless of rules.
   */
  max_privacy_class: PrivacyClass;

  /**
   * Whether this node's agents and capabilities are visible
   * to the principal at all. If false, discovery is blocked.
   */
  allow_discovery: boolean;

  /**
   * Whether tasks from the principal can trigger real actions
   * (tool calls, shell commands, etc.) or are limited to
   * read-only / inference operations.
   */
  allow_action_execution: boolean;

  /** The individual rules that make up this policy. */
  rules: PolicyRule[];

  /** Whether this policy is currently active. */
  enabled: boolean;

  /** ISO 8601 creation timestamp. */
  created_at: string;

  /** ISO 8601 timestamp of last modification. */
  updated_at: string;
}

/**
 * The result of evaluating a policy against a requested action.
 */
export interface PolicyDecision {
  /** The policy that was evaluated. */
  policy_id: string;

  /** The rule that produced this decision, if any. */
  rule_id?: string;

  /** The resulting effect. */
  effect: PolicyEffect;

  /**
   * Human-readable reason for the decision.
   * Useful for audit logs and user-facing approval requests.
   */
  reason: string;

  /**
   * Machine-readable denial code when effect is Deny.
   * Examples: "PRIVACY_CLASS_RESTRICTED", "TASK_TYPE_BLOCKED", "ANONYMOUS_HIGH_PRIORITY"
   */
  deny_code?: string;
}
