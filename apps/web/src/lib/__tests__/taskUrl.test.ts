/**
 * Unit tests for /tasks URL construction helpers (M34/M36/M39).
 *
 * These functions are pure — no React or Next.js needed.
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import {
  buildTasksUrl,
  sliceUrl,
  pageUrl,
  clearFilterUrl,
  TASK_PRESETS,
  activePresetId,
  taskDetailUrl,
  parseReturnTo,
  isActiveTask,
} from "../taskUrl";

// ── buildTasksUrl ─────────────────────────────────────────────────────────────

describe("buildTasksUrl", () => {
  it("returns /tasks for all-default params", () => {
    expect(buildTasksUrl({})).toBe("/tasks");
  });

  it("returns /tasks when slice is all", () => {
    expect(buildTasksUrl({ slice: "all" })).toBe("/tasks");
  });

  it("omits slice param for 'type' (task_type carries it implicitly)", () => {
    expect(buildTasksUrl({ slice: "type", taskType: "research" }))
      .toBe("/tasks?task_type=research");
  });

  it("includes slice param for non-default slices", () => {
    expect(buildTasksUrl({ slice: "failed" })).toBe("/tasks?slice=failed");
    expect(buildTasksUrl({ slice: "auto_retry" })).toBe("/tasks?slice=auto_retry");
    expect(buildTasksUrl({ slice: "manual_retry" })).toBe("/tasks?slice=manual_retry");
  });

  it("includes task_type when set", () => {
    const url = buildTasksUrl({ slice: "failed", taskType: "research" });
    expect(url).toBe("/tasks?slice=failed&task_type=research");
  });

  it("includes requester_user_id when set", () => {
    const url = buildTasksUrl({ slice: "failed", requesterUserId: "alice" });
    expect(url).toBe("/tasks?slice=failed&requester_user_id=alice");
  });

  it("includes all three: slice + task_type + requester", () => {
    const url = buildTasksUrl({
      slice: "failed",
      taskType: "research",
      requesterUserId: "alice",
    });
    expect(url).toBe("/tasks?slice=failed&task_type=research&requester_user_id=alice");
  });

  it("omits page=1 (canonical default)", () => {
    expect(buildTasksUrl({ slice: "failed", page: 1 })).toBe("/tasks?slice=failed");
  });

  it("includes page when > 1", () => {
    expect(buildTasksUrl({ slice: "failed", page: 3 }))
      .toBe("/tasks?slice=failed&page=3");
  });

  it("omits empty task_type", () => {
    expect(buildTasksUrl({ slice: "failed", taskType: "" })).toBe("/tasks?slice=failed");
    expect(buildTasksUrl({ slice: "failed", taskType: "   " })).toBe("/tasks?slice=failed");
  });

  it("omits empty requester_user_id", () => {
    expect(buildTasksUrl({ slice: "failed", requesterUserId: "" })).toBe("/tasks?slice=failed");
    expect(buildTasksUrl({ slice: "failed", requesterUserId: "  " })).toBe("/tasks?slice=failed");
  });

  it("trims whitespace from task_type and requester", () => {
    const url = buildTasksUrl({ taskType: " research ", requesterUserId: " alice " });
    expect(url).toBe("/tasks?task_type=research&requester_user_id=alice");
  });

  it("produces canonical all-recent URL with all filters active and page > 1", () => {
    const url = buildTasksUrl({
      slice: "failed",
      taskType: "research",
      requesterUserId: "alice",
      page: 2,
    });
    expect(url).toBe("/tasks?slice=failed&task_type=research&requester_user_id=alice&page=2");
  });

  // M44 node filter tests
  it("includes target_node_id when set", () => {
    const url = buildTasksUrl({ targetNodeId: "node-abc" });
    expect(url).toBe("/tasks?target_node_id=node-abc");
  });

  it("includes requester_node_id when set", () => {
    const url = buildTasksUrl({ requesterNodeId: "node-xyz" });
    expect(url).toBe("/tasks?requester_node_id=node-xyz");
  });

  it("includes both node filters simultaneously", () => {
    const url = buildTasksUrl({ targetNodeId: "node-abc", requesterNodeId: "node-xyz" });
    expect(url).toBe("/tasks?target_node_id=node-abc&requester_node_id=node-xyz");
  });

  it("composes all five secondary filters with a slice", () => {
    const url = buildTasksUrl({
      slice: "failed",
      taskType: "research",
      requesterUserId: "alice",
      targetNodeId: "node-abc",
      requesterNodeId: "node-xyz",
    });
    expect(url).toBe(
      "/tasks?slice=failed&task_type=research&requester_user_id=alice&target_node_id=node-abc&requester_node_id=node-xyz"
    );
  });

  it("omits empty target_node_id", () => {
    expect(buildTasksUrl({ targetNodeId: "" })).toBe("/tasks");
    expect(buildTasksUrl({ targetNodeId: "   " })).toBe("/tasks");
  });

  it("omits empty requester_node_id", () => {
    expect(buildTasksUrl({ requesterNodeId: "" })).toBe("/tasks");
  });
});

// ── sliceUrl ──────────────────────────────────────────────────────────────────

describe("sliceUrl", () => {
  it("returns /tasks for all slice (minimal canonical URL)", () => {
    expect(sliceUrl("all")).toBe("/tasks");
  });

  it("all slice clears task_type (prevents implicit type-slice confusion)", () => {
    expect(sliceUrl("all", "research")).toBe("/tasks");
    expect(sliceUrl("all", "research", "alice")).toBe("/tasks?requester_user_id=alice");
  });

  it("all slice preserves requester_user_id", () => {
    expect(sliceUrl("all", undefined, "alice")).toBe("/tasks?requester_user_id=alice");
  });

  it("failed slice preserves task_type (M34 compose requirement)", () => {
    expect(sliceUrl("failed", "research")).toBe("/tasks?slice=failed&task_type=research");
  });

  it("failed slice preserves requester_user_id", () => {
    expect(sliceUrl("failed", undefined, "alice"))
      .toBe("/tasks?slice=failed&requester_user_id=alice");
  });

  it("failed slice preserves both task_type and requester_user_id", () => {
    const url = sliceUrl("failed", "research", "alice");
    expect(url).toBe("/tasks?slice=failed&task_type=research&requester_user_id=alice");
  });

  it("auto_retry slice preserves task_type", () => {
    expect(sliceUrl("auto_retry", "research"))
      .toBe("/tasks?slice=auto_retry&task_type=research");
  });

  it("manual_retry slice preserves task_type", () => {
    expect(sliceUrl("manual_retry", "research"))
      .toBe("/tasks?slice=manual_retry&task_type=research");
  });

  it("type slice uses task_type param without explicit slice", () => {
    expect(sliceUrl("type", "research")).toBe("/tasks?task_type=research");
    expect(sliceUrl("type", "research", "alice"))
      .toBe("/tasks?task_type=research&requester_user_id=alice");
  });

  it("slice switches reset page (no page param in sliceUrl output)", () => {
    // sliceUrl never adds page — it always resets to page 1
    const url = sliceUrl("failed", "research", "alice");
    expect(url).not.toContain("page=");
  });

  // M44: node filter preservation through slice navigation
  it("preserves targetNodeId across slice navigation", () => {
    const url = sliceUrl("failed", undefined, undefined, "node-abc");
    expect(url).toBe("/tasks?slice=failed&target_node_id=node-abc");
  });

  it("preserves requesterNodeId across slice navigation", () => {
    const url = sliceUrl("failed", undefined, undefined, undefined, "node-xyz");
    expect(url).toBe("/tasks?slice=failed&requester_node_id=node-xyz");
  });

  it("all slice preserves targetNodeId (unlike taskType which is cleared)", () => {
    const url = sliceUrl("all", "research", undefined, "node-abc");
    expect(url).toBe("/tasks?target_node_id=node-abc");
    expect(url).not.toContain("task_type");
  });

  it("all slice preserves requesterNodeId", () => {
    const url = sliceUrl("all", undefined, undefined, undefined, "node-xyz");
    expect(url).toBe("/tasks?requester_node_id=node-xyz");
  });
});

// ── pageUrl ───────────────────────────────────────────────────────────────────

describe("pageUrl", () => {
  it("omits page param for page 1", () => {
    expect(pageUrl("failed", 1, "research")).toBe("/tasks?slice=failed&task_type=research");
  });

  it("includes page param for page > 1", () => {
    expect(pageUrl("failed", 2, "research")).toBe("/tasks?slice=failed&task_type=research&page=2");
  });

  it("preserves all active filters across page navigation", () => {
    const url = pageUrl("failed", 3, "research", "alice");
    expect(url).toBe("/tasks?slice=failed&task_type=research&requester_user_id=alice&page=3");
  });

  it("produces canonical URL when navigating back to page 1", () => {
    const url = pageUrl("failed", 1, "research", "alice");
    expect(url).toBe("/tasks?slice=failed&task_type=research&requester_user_id=alice");
    expect(url).not.toContain("page=");
  });

  it("all slice pagination preserves requester but not task_type (M34 all semantics)", () => {
    // When on "all" slice with requester filter, pagination preserves requester
    const url = pageUrl("all", 2, undefined, "alice");
    expect(url).toBe("/tasks?requester_user_id=alice&page=2");
  });
});

// ── clearFilterUrl ────────────────────────────────────────────────────────────

describe("clearFilterUrl", () => {
  it("clears task_type by omitting it from opts", () => {
    const url = clearFilterUrl("failed", { requesterUserId: "alice" });
    expect(url).toBe("/tasks?slice=failed&requester_user_id=alice");
    expect(url).not.toContain("task_type");
  });

  it("clears requester_user_id by omitting it from opts", () => {
    const url = clearFilterUrl("failed", { taskType: "research" });
    expect(url).toBe("/tasks?slice=failed&task_type=research");
    expect(url).not.toContain("requester_user_id");
  });

  it("preserves active slice when clearing a secondary filter", () => {
    expect(clearFilterUrl("auto_retry", { taskType: "research" }))
      .toBe("/tasks?slice=auto_retry&task_type=research");
  });

  it("returns /tasks when all filters cleared on all slice", () => {
    expect(clearFilterUrl("all", {})).toBe("/tasks");
  });

  it("falls back to all slice when clearing task_type on type slice", () => {
    // "type" slice without task_type has no meaning — fall back to "all"
    const url = clearFilterUrl("type", { requesterUserId: "alice" });
    expect(url).toBe("/tasks?requester_user_id=alice");
    expect(url).not.toContain("slice=type");
  });

  it("preserves task_type when clearing requester_user_id on type slice", () => {
    const url = clearFilterUrl("type", { taskType: "research" });
    expect(url).toBe("/tasks?task_type=research");
  });

  it("clearing both filters from failed slice yields /tasks?slice=failed", () => {
    expect(clearFilterUrl("failed", {})).toBe("/tasks?slice=failed");
  });

  it("page is always reset (no page param carried through)", () => {
    const url = clearFilterUrl("failed", { taskType: "research" });
    expect(url).not.toContain("page=");
  });

  // M44: node filter preservation in clearFilterUrl
  it("preserves targetNodeId when clearing taskType", () => {
    const url = clearFilterUrl("failed", { requesterUserId: "alice", targetNodeId: "node-abc" });
    expect(url).toBe("/tasks?slice=failed&requester_user_id=alice&target_node_id=node-abc");
    expect(url).not.toContain("task_type");
  });

  it("preserves requesterNodeId when clearing taskType", () => {
    const url = clearFilterUrl("failed", { requesterNodeId: "node-xyz" });
    expect(url).toBe("/tasks?slice=failed&requester_node_id=node-xyz");
  });

  it("clears targetNodeId by omitting it from opts", () => {
    const url = clearFilterUrl("failed", { taskType: "research", requesterNodeId: "node-xyz" });
    expect(url).not.toContain("target_node_id");
    expect(url).toContain("requester_node_id=node-xyz");
  });

  it("clears requesterNodeId by omitting it from opts", () => {
    const url = clearFilterUrl("failed", { taskType: "research", targetNodeId: "node-abc" });
    expect(url).not.toContain("requester_node_id");
    expect(url).toContain("target_node_id=node-abc");
  });
});

// ── Cross-cutting URL normalization ───────────────────────────────────────────

describe("URL normalization cross-cutting", () => {
  it("no stale slice param leaks when switching between slice tabs", () => {
    // Going from failed → all should not carry slice=failed
    const toAll = sliceUrl("all", undefined, undefined);
    expect(toAll).toBe("/tasks");
    expect(toAll).not.toContain("slice=");
  });

  it("no stale page param leaks when switching slice tabs", () => {
    // Switching slices always resets page (sliceUrl never emits page)
    const url = sliceUrl("auto_retry", "research", "alice");
    expect(url).not.toContain("page=");
  });

  it("no stale page param leaks when applying filter (form submit resets page)", () => {
    // buildTasksUrl without page param → no page in URL
    const url = buildTasksUrl({ slice: "failed", taskType: "research" });
    expect(url).not.toContain("page=");
  });

  it("pagination URLs contain no extra params beyond slice+filters+page (no node filters)", () => {
    const url = pageUrl("failed", 2, "research", "alice");
    const params = new URLSearchParams(url.split("?")[1]);
    const keys = [...params.keys()].sort();
    expect(keys).toEqual(["page", "requester_user_id", "slice", "task_type"]);
  });

  it("pagination URLs include node filter params when present (M44)", () => {
    const url = pageUrl("failed", 2, "research", "alice", "node-abc", "node-xyz");
    const params = new URLSearchParams(url.split("?")[1]);
    const keys = [...params.keys()].sort();
    expect(keys).toEqual(["page", "requester_node_id", "requester_user_id", "slice", "target_node_id", "task_type"]);
  });

  it("type slice URL never contains redundant slice param", () => {
    const urls = [
      buildTasksUrl({ slice: "type", taskType: "research" }),
      sliceUrl("type", "research"),
    ];
    for (const url of urls) {
      expect(url).not.toContain("slice=");
      expect(url).toContain("task_type=research");
    }
  });
});

// ── TASK_PRESETS ───────────────────────────────────────────────────────────────

describe("TASK_PRESETS", () => {
  it("all preset ids are unique", () => {
    const ids = TASK_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("all preset URLs start with /tasks", () => {
    for (const p of TASK_PRESETS) {
      expect(p.url).toMatch(/^\/tasks/);
    }
  });

  it("no preset URL contains a page param (presets never pin a page)", () => {
    for (const p of TASK_PRESETS) {
      expect(p.url).not.toContain("page=");
    }
  });

  it("no preset URL contains requester_user_id (presets are requester-agnostic)", () => {
    for (const p of TASK_PRESETS) {
      expect(p.url).not.toContain("requester_user_id");
    }
  });

  it("failed preset → /tasks?slice=failed (no extra params)", () => {
    const p = TASK_PRESETS.find((x) => x.id === "failed")!;
    expect(p.url).toBe("/tasks?slice=failed");
  });

  it("auto_retry preset → /tasks?slice=auto_retry", () => {
    const p = TASK_PRESETS.find((x) => x.id === "auto_retry")!;
    expect(p.url).toBe("/tasks?slice=auto_retry");
  });

  it("manual_retry preset → /tasks?slice=manual_retry", () => {
    const p = TASK_PRESETS.find((x) => x.id === "manual_retry")!;
    expect(p.url).toBe("/tasks?slice=manual_retry");
  });

  it("failed_research preset composes slice + task_type correctly", () => {
    const p = TASK_PRESETS.find((x) => x.id === "failed_research")!;
    expect(p.url).toBe("/tasks?slice=failed&task_type=research");
  });

  it("auto_retry_research preset composes slice + task_type correctly", () => {
    const p = TASK_PRESETS.find((x) => x.id === "auto_retry_research")!;
    expect(p.url).toBe("/tasks?slice=auto_retry&task_type=research");
  });

  it("slice-only preset URLs contain no task_type param", () => {
    const sliceOnly = ["failed", "auto_retry", "manual_retry"];
    for (const id of sliceOnly) {
      const p = TASK_PRESETS.find((x) => x.id === id)!;
      expect(p.url).not.toContain("task_type");
    }
  });

  it("each preset URL is the canonical output of buildTasksUrl (no manual string building)", () => {
    // Verify round-trip: each preset URL, when parsed and rebuilt, is identical.
    for (const p of TASK_PRESETS) {
      const raw = p.url.replace("/tasks", "").replace("?", "");
      const params = raw ? new URLSearchParams(raw) : new URLSearchParams();
      const rebuilt = buildTasksUrl({
        slice: params.get("slice") ?? "all",
        taskType: params.get("task_type") ?? undefined,
        requesterUserId: params.get("requester_user_id") ?? undefined,
      });
      expect(rebuilt).toBe(p.url);
    }
  });
});

// ── activePresetId ─────────────────────────────────────────────────────────────

describe("activePresetId", () => {
  it("returns 'failed' when slice=failed with no secondary filters", () => {
    expect(activePresetId("failed")).toBe("failed");
  });

  it("returns 'auto_retry' for auto_retry slice", () => {
    expect(activePresetId("auto_retry")).toBe("auto_retry");
  });

  it("returns 'manual_retry' for manual_retry slice", () => {
    expect(activePresetId("manual_retry")).toBe("manual_retry");
  });

  it("returns 'failed_research' when slice=failed + taskType=research", () => {
    expect(activePresetId("failed", "research")).toBe("failed_research");
  });

  it("returns 'auto_retry_research' when slice=auto_retry + taskType=research", () => {
    expect(activePresetId("auto_retry", "research")).toBe("auto_retry_research");
  });

  it("returns null for 'all' slice (no matching preset)", () => {
    expect(activePresetId("all")).toBeNull();
  });

  it("returns null when requester filter is active (no requester presets)", () => {
    expect(activePresetId("failed", undefined, "alice")).toBeNull();
  });

  it("returns null when failed + unknown task_type (no matching preset)", () => {
    expect(activePresetId("failed", "data_analysis")).toBeNull();
  });

  it("returns null for 'type' slice (activated by task_type alone — no matching preset)", () => {
    expect(activePresetId("type", "research")).toBeNull();
  });

  it("no cross-contamination: failed+research ≠ failed (different presets)", () => {
    expect(activePresetId("failed", "research")).not.toBe("failed");
    expect(activePresetId("failed")).not.toBe("failed_research");
  });

  it("page does not affect preset detection (activePresetId has no page param)", () => {
    // A user on page 3 of 'failed' still has the 'failed' preset active.
    // activePresetId never accepts page — it always compares page-free URLs.
    expect(activePresetId("failed")).toBe("failed");
  });

  it("returns null when targetNodeId filter is active (node filters are not presets)", () => {
    expect(activePresetId("failed", undefined, undefined, "node-abc")).toBeNull();
  });

  it("returns null when requesterNodeId filter is active", () => {
    expect(activePresetId("all", undefined, undefined, undefined, "node-xyz")).toBeNull();
  });

  it("returns first matching preset when multiple presets have same URL (invariant: IDs are unique)", () => {
    // This is a consistency guard — no two presets should ever share a URL.
    const urls = TASK_PRESETS.map((p) => p.url);
    expect(new Set(urls).size).toBe(urls.length);
  });
});

// ── taskDetailUrl (M39) ────────────────────────────────────────────────────────

describe("taskDetailUrl", () => {
  it("returns bare /tasks/[id] when no returnTo given", () => {
    expect(taskDetailUrl("abc-123")).toBe("/tasks/abc-123");
  });

  it("returns bare /tasks/[id] when returnTo is undefined", () => {
    expect(taskDetailUrl("abc-123", undefined)).toBe("/tasks/abc-123");
  });

  it("returns bare /tasks/[id] when returnTo is empty string", () => {
    expect(taskDetailUrl("abc-123", "")).toBe("/tasks/abc-123");
  });

  it("embeds returnTo as encoded query param", () => {
    const url = taskDetailUrl("abc-123", "/tasks?slice=failed");
    expect(url).toBe("/tasks/abc-123?return_to=%2Ftasks%3Fslice%3Dfailed");
  });

  it("encodes multi-param returnTo correctly", () => {
    const returnTo = "/tasks?slice=failed&task_type=research";
    const url = taskDetailUrl("abc-123", returnTo);
    expect(url).toContain("return_to=");
    // Decoded return_to should round-trip back to the original
    const encoded = url.split("return_to=")[1];
    expect(decodeURIComponent(encoded)).toBe(returnTo);
  });

  it("encodes plain /tasks as returnTo", () => {
    const url = taskDetailUrl("abc-123", "/tasks");
    expect(url).toBe("/tasks/abc-123?return_to=%2Ftasks");
  });

  it("task ID with dashes and special chars is preserved as path segment", () => {
    const id = "task-uuid-12345";
    expect(taskDetailUrl(id)).toBe(`/tasks/${id}`);
    expect(taskDetailUrl(id, "/tasks")).toMatch(new RegExp(`^/tasks/${id}`));
  });
});

// ── parseReturnTo (M39) ────────────────────────────────────────────────────────

describe("parseReturnTo", () => {
  it("returns /tasks for null", () => {
    expect(parseReturnTo(null)).toBe("/tasks");
  });

  it("returns /tasks for undefined", () => {
    expect(parseReturnTo(undefined)).toBe("/tasks");
  });

  it("returns /tasks for empty string", () => {
    expect(parseReturnTo("")).toBe("/tasks");
  });

  it("accepts /tasks (bare list URL)", () => {
    expect(parseReturnTo("/tasks")).toBe("/tasks");
  });

  it("accepts /tasks?slice=failed", () => {
    expect(parseReturnTo("/tasks?slice=failed")).toBe("/tasks?slice=failed");
  });

  it("accepts complex /tasks filter URL", () => {
    const raw = "/tasks?slice=failed&task_type=research&requester_user_id=alice&page=3";
    expect(parseReturnTo(raw)).toBe(raw);
  });

  it("accepts URL-encoded return_to that decodes to /tasks params", () => {
    // Simulates a value that came through encodeURIComponent in taskDetailUrl
    // and was then decoded by Next.js before being passed to parseReturnTo.
    expect(parseReturnTo("/tasks?page=2")).toBe("/tasks?page=2");
  });

  it("rejects /tasks/[id] sub-route (must return to list, not another detail)", () => {
    expect(parseReturnTo("/tasks/some-task-uuid")).toBe("/tasks");
  });

  it("rejects /tasks/ (trailing slash — path !== /tasks)", () => {
    expect(parseReturnTo("/tasks/")).toBe("/tasks");
  });

  it("rejects external absolute URL (no open redirect)", () => {
    expect(parseReturnTo("https://evil.com/tasks")).toBe("/tasks");
  });

  it("rejects protocol-relative URL", () => {
    expect(parseReturnTo("//evil.com/tasks")).toBe("/tasks");
  });

  it("rejects javascript: scheme", () => {
    expect(parseReturnTo("javascript:alert(1)")).toBe("/tasks");
  });

  it("rejects a different internal route like /nodes", () => {
    expect(parseReturnTo("/nodes")).toBe("/tasks");
  });

  it("rejects path traversal attempt", () => {
    // URL() normalizes /tasks/../admin to /admin
    expect(parseReturnTo("/tasks/../admin")).toBe("/tasks");
  });

  it("strips fragment (hash) from return URL", () => {
    // Fragments are not part of the query string; parsed URL discards them.
    const result = parseReturnTo("/tasks?slice=failed#section");
    expect(result).toBe("/tasks?slice=failed");
  });
});

// ── isActiveTask (M39) ────────────────────────────────────────────────────────

describe("isActiveTask", () => {
  it("pending is active (should refresh)", () => {
    expect(isActiveTask("pending")).toBe(true);
  });

  it("routing is active", () => {
    expect(isActiveTask("routing")).toBe(true);
  });

  it("approved is active", () => {
    expect(isActiveTask("approved")).toBe(true);
  });

  it("executing is active", () => {
    expect(isActiveTask("executing")).toBe(true);
  });

  it("streaming is active", () => {
    expect(isActiveTask("streaming")).toBe(true);
  });

  it("cancel_requested is active (awaiting cooperative stop)", () => {
    expect(isActiveTask("cancel_requested")).toBe(true);
  });

  it("completed is terminal (no refresh)", () => {
    expect(isActiveTask("completed")).toBe(false);
  });

  it("failed is terminal", () => {
    expect(isActiveTask("failed")).toBe(false);
  });

  it("cancelled is terminal", () => {
    expect(isActiveTask("cancelled")).toBe(false);
  });

  it("denied is terminal", () => {
    expect(isActiveTask("denied")).toBe(false);
  });

  it("unknown status refreshes conservatively", () => {
    // Future statuses default to active to avoid missing an in-progress update.
    expect(isActiveTask("unknown_future_status")).toBe(true);
  });
});
