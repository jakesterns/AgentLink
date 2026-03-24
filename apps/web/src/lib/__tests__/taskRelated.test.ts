/**
 * apps/web — taskRelated utility tests (M43)
 *
 * Tests the pure node-relationship helper in src/lib/taskRelated.ts
 * without requiring any browser/DOM environment.
 *
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import { getRelatedNodes, type RelatedNodeEntry } from "../taskRelated";

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Extract just the nodeId values from the result list. */
function ids(entries: RelatedNodeEntry[]) {
  return entries.map((e) => e.nodeId);
}

/** Find the entry for a given nodeId, assert it exists. */
function entry(entries: RelatedNodeEntry[], nodeId: string): RelatedNodeEntry {
  const found = entries.find((e) => e.nodeId === nodeId);
  if (!found) throw new Error(`No entry for ${nodeId}`);
  return found;
}

// ── getRelatedNodes ───────────────────────────────────────────────────────────

describe("getRelatedNodes — basic cases", () => {
  it("returns a single Requester entry when only requester is present", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      executorNodeIds: [],
    });
    expect(result).toHaveLength(1);
    expect(result[0].nodeId).toBe("node-req");
    expect(result[0].roles).toEqual(["Requester"]);
  });

  it("returns two entries for distinct requester and target", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      targetNodeId: "node-tgt",
      executorNodeIds: [],
    });
    expect(result).toHaveLength(2);
    expect(ids(result)).toEqual(["node-req", "node-tgt"]);
  });

  it("assigns Requester role to the requester entry", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      targetNodeId: "node-tgt",
      executorNodeIds: [],
    });
    expect(entry(result, "node-req").roles).toEqual(["Requester"]);
  });

  it("assigns Target role to the target entry", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      targetNodeId: "node-tgt",
      executorNodeIds: [],
    });
    expect(entry(result, "node-tgt").roles).toEqual(["Target"]);
  });

  it("assigns Executor role to executor-only nodes", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      executorNodeIds: ["node-exec"],
    });
    expect(result).toHaveLength(2);
    expect(entry(result, "node-exec").roles).toEqual(["Executor"]);
  });
});

describe("getRelatedNodes — role deduplication", () => {
  it("merges Requester + Target into one entry when they are the same node", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-self",
      targetNodeId: "node-self",
      executorNodeIds: [],
    });
    expect(result).toHaveLength(1);
    expect(result[0].nodeId).toBe("node-self");
    expect(result[0].roles).toContain("Requester");
    expect(result[0].roles).toContain("Target");
  });

  it("merges Target + Executor when the target executed the task", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      targetNodeId: "node-tgt",
      executorNodeIds: ["node-tgt"],
    });
    expect(result).toHaveLength(2);
    const tgt = entry(result, "node-tgt");
    expect(tgt.roles).toContain("Target");
    expect(tgt.roles).toContain("Executor");
    // Target role assigned before Executor role
    expect(tgt.roles.indexOf("Target")).toBeLessThan(tgt.roles.indexOf("Executor"));
  });

  it("merges all three roles when one node is requester, target, and executor", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-all",
      targetNodeId: "node-all",
      executorNodeIds: ["node-all"],
    });
    expect(result).toHaveLength(1);
    const e = result[0];
    expect(e.roles).toContain("Requester");
    expect(e.roles).toContain("Target");
    expect(e.roles).toContain("Executor");
  });

  it("deduplicates duplicate executor IDs", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      executorNodeIds: ["node-exec", "node-exec", "node-exec"],
    });
    expect(result).toHaveLength(2);
    expect(entry(result, "node-exec").roles).toEqual(["Executor"]);
  });
});

describe("getRelatedNodes — filtering", () => {
  it("excludes 'unknown' executor node IDs", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      executorNodeIds: ["unknown", "unknown"],
    });
    expect(result).toHaveLength(1);
    expect(ids(result)).toEqual(["node-req"]);
  });

  it("excludes empty-string executor node IDs", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      executorNodeIds: ["", "node-exec"],
    });
    expect(result).toHaveLength(2);
    expect(ids(result)).not.toContain("");
  });

  it("handles undefined targetNodeId gracefully", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      targetNodeId: undefined,
      executorNodeIds: [],
    });
    expect(result).toHaveLength(1);
    expect(result[0].nodeId).toBe("node-req");
  });

  it("handles null targetNodeId gracefully", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      targetNodeId: null,
      executorNodeIds: [],
    });
    expect(result).toHaveLength(1);
  });

  it("filters empty string targetNodeId", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      targetNodeId: "",
      executorNodeIds: [],
    });
    expect(result).toHaveLength(1);
    expect(ids(result)).not.toContain("");
  });
});

describe("getRelatedNodes — ordering", () => {
  it("orders entries: Requester first, then Target, then Executor", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      targetNodeId: "node-tgt",
      executorNodeIds: ["node-exec"],
    });
    expect(ids(result)).toEqual(["node-req", "node-tgt", "node-exec"]);
  });

  it("handles multiple distinct executor nodes in insertion order", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      executorNodeIds: ["node-a", "node-b", "node-c"],
    });
    expect(ids(result)).toEqual(["node-req", "node-a", "node-b", "node-c"]);
  });

  it("executor that matches requester comes first (requester position preserved)", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      executorNodeIds: ["node-req"],
    });
    expect(result).toHaveLength(1);
    expect(result[0].nodeId).toBe("node-req");
    expect(result[0].roles).toEqual(["Requester", "Executor"]);
  });
});

describe("getRelatedNodes — empty executors list", () => {
  it("handles an empty executorNodeIds array", () => {
    const result = getRelatedNodes({
      requesterNodeId: "node-req",
      targetNodeId: "node-tgt",
      executorNodeIds: [],
    });
    expect(result).toHaveLength(2);
  });
});
