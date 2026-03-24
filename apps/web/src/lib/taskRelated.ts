/**
 * AgentLink — task relationship helpers (M43)
 *
 * Pure functions for building a deduplicated list of related nodes from a
 * task's routing and execution identity fields.  Designed to support the
 * "Related Nodes" summary section on the task detail page.
 *
 * Design properties:
 *  - Pure: same inputs always produce the same output.
 *  - No I/O: accepts pre-fetched identity strings only.
 *  - Deduplicating: if a node plays multiple roles (e.g. target === executor),
 *    a single entry is returned with all roles listed together.
 *  - Defensive: "unknown" and empty strings are silently filtered out so
 *    the fallback value used by the detail page never creates a broken link.
 */

// ── Types ─────────────────────────────────────────────────────────────────────

/**
 * A deduplicated node entry with one or more role labels.
 *
 * Roles are appended in the order they were first encountered:
 *   "Requester" → "Target" → "Executor"
 *
 * When a node fills multiple roles (e.g. a node that targets itself),
 * all applicable roles are listed.
 */
export interface RelatedNodeEntry {
  /** The node's stable identifier. */
  nodeId: string;
  /**
   * Ordered list of role labels for this node in this task.
   * Possible values: "Requester", "Target", "Executor".
   */
  roles: string[];
}

// ── Main helper ───────────────────────────────────────────────────────────────

/**
 * Build a deduplicated list of related nodes from a task's routing fields
 * and its artifact-producer IDs.
 *
 * Inputs:
 *  - `requesterNodeId`  — the node that submitted the task (always present).
 *  - `targetNodeId`     — the node requested to execute (optional).
 *  - `executorNodeIds`  — `produced_by_node_id` values from task artifacts
 *                         (may be empty; "unknown" values are filtered).
 *
 * Each unique node_id appears exactly once in the result, with all roles
 * it played merged into a single `RelatedNodeEntry`.  Entries are ordered
 * by first appearance: Requester, then Target, then Executors.
 */
export function getRelatedNodes({
  requesterNodeId,
  targetNodeId,
  executorNodeIds,
}: {
  requesterNodeId: string;
  targetNodeId?: string | null;
  executorNodeIds: string[];
}): RelatedNodeEntry[] {
  // Map from node_id → collected roles, preserving insertion order.
  const roleMap = new Map<string, string[]>();

  function addRole(nodeId: string | null | undefined, role: string) {
    if (!nodeId || nodeId === "unknown") return;
    const existing = roleMap.get(nodeId);
    if (existing) {
      if (!existing.includes(role)) existing.push(role);
    } else {
      roleMap.set(nodeId, [role]);
    }
  }

  addRole(requesterNodeId, "Requester");
  addRole(targetNodeId, "Target");
  for (const id of executorNodeIds) {
    addRole(id, "Executor");
  }

  return Array.from(roleMap.entries()).map(([nodeId, roles]) => ({ nodeId, roles }));
}
