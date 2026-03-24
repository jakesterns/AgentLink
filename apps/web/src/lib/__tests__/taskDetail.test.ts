/**
 * Unit tests for task row detail helpers (M37).
 *
 * All functions are pure — no React or Next.js needed.
 * Run: pnpm --filter @agentlink/web test
 */

import { describe, it, expect } from "vitest";
import type { Task } from "@agentlink/protocol";
import {
  getTaskDetailSections,
  formatAbsoluteTime,
  truncate,
  FAILURE_CLASS_COLOR,
  RETRY_ORIGIN_COLOR,
} from "../taskDetail";

// ── Test fixtures ──────────────────────────────────────────────────────────────

/** Minimal valid task — no failure context, no retry, no note. */
const BASE_TASK: Task = {
  task_id: "task-abc-123",
  task_type: "research",
  requester_node_id: "node-001",
  requester_user_id: "alice",
  payload: { instruction: "do research" },
  privacy_class: "internal" as never,
  priority: 5,
  status: "completed" as never,
  artifacts: [],
  created_at: "2026-01-15T10:00:00Z",
  updated_at: "2026-01-15T10:05:00Z",
};

/** Failed task with full failure + retry context. */
const FAILED_TASK: Task = {
  ...BASE_TASK,
  status: "failed" as never,
  last_failure_class: "terminal",
  attempt_count: 3,
  max_attempts: 5,
  error: {
    code: "ADAPTER_AUTH_FAILURE",
    message: "Authentication failed: invalid API key",
  },
};

/** Pending task queued for auto-retry. */
const RETRY_TASK: Task = {
  ...BASE_TASK,
  status: "pending" as never,
  last_failure_class: "transient",
  retry_origin: "automatic",
  attempt_count: 2,
  max_attempts: 5,
  retry_after: "2026-01-15T10:10:00Z",
};

/** Task with operator note. */
const NOTED_TASK: Task = {
  ...FAILED_TASK,
  operator_note: "Checked logs — API key expired. Rotated and manually requeued.",
};

// ── truncate ───────────────────────────────────────────────────────────────────

describe("truncate", () => {
  it("returns string unchanged when at or below maxLen", () => {
    expect(truncate("hello", 10)).toBe("hello");
    expect(truncate("hello", 5)).toBe("hello");
  });

  it("appends … when string exceeds maxLen", () => {
    expect(truncate("hello world", 5)).toBe("hello…");
  });

  it("trims trailing whitespace before appending …", () => {
    expect(truncate("hello    ", 6)).toBe("hello…");
  });

  it("handles empty string", () => {
    expect(truncate("", 5)).toBe("");
  });
});

// ── formatAbsoluteTime ────────────────────────────────────────────────────────

describe("formatAbsoluteTime", () => {
  it("returns a non-empty string for a valid ISO timestamp", () => {
    const result = formatAbsoluteTime("2026-01-15T10:00:00Z");
    expect(typeof result).toBe("string");
    expect(result.length).toBeGreaterThan(0);
  });

  it("includes the year", () => {
    const result = formatAbsoluteTime("2026-01-15T10:00:00Z");
    expect(result).toContain("2026");
  });
});

// ── FAILURE_CLASS_COLOR ───────────────────────────────────────────────────────

describe("FAILURE_CLASS_COLOR", () => {
  it("has a color for 'terminal'", () => {
    expect(FAILURE_CLASS_COLOR["terminal"]).toBeTruthy();
  });

  it("has a color for 'transient'", () => {
    expect(FAILURE_CLASS_COLOR["transient"]).toBeTruthy();
  });

  it("terminal and transient have different colors", () => {
    expect(FAILURE_CLASS_COLOR["terminal"]).not.toBe(FAILURE_CLASS_COLOR["transient"]);
  });
});

// ── RETRY_ORIGIN_COLOR ────────────────────────────────────────────────────────

describe("RETRY_ORIGIN_COLOR", () => {
  it("has a color for 'automatic'", () => {
    expect(RETRY_ORIGIN_COLOR["automatic"]).toBeTruthy();
  });

  it("has a color for 'manual'", () => {
    expect(RETRY_ORIGIN_COLOR["manual"]).toBeTruthy();
  });

  it("automatic and manual have different colors", () => {
    expect(RETRY_ORIGIN_COLOR["automatic"]).not.toBe(RETRY_ORIGIN_COLOR["manual"]);
  });
});

// ── getTaskDetailSections — core section ──────────────────────────────────────

describe("getTaskDetailSections — core section", () => {
  it("always returns at least one section", () => {
    const sections = getTaskDetailSections(BASE_TASK);
    expect(sections.length).toBeGreaterThanOrEqual(1);
  });

  it("first section has no title (primary identity section)", () => {
    const [core] = getTaskDetailSections(BASE_TASK);
    expect(core.title).toBeUndefined();
  });

  it("core section includes task_id", () => {
    const [core] = getTaskDetailSections(BASE_TASK);
    const field = core.fields.find((f) => f.label === "Task ID");
    expect(field?.value).toBe("task-abc-123");
  });

  it("task_id field is marked mono", () => {
    const [core] = getTaskDetailSections(BASE_TASK);
    const field = core.fields.find((f) => f.label === "Task ID");
    expect(field?.mono).toBe(true);
  });

  it("core section includes status", () => {
    const [core] = getTaskDetailSections(BASE_TASK);
    const field = core.fields.find((f) => f.label === "Status");
    expect(field?.value).toBe("completed");
  });

  it("core section includes requester_user_id", () => {
    const [core] = getTaskDetailSections(BASE_TASK);
    const field = core.fields.find((f) => f.label === "Requester");
    expect(field?.value).toBe("alice");
  });

  it("core section shows '—' when requester_user_id is absent", () => {
    const task = { ...BASE_TASK, requester_user_id: undefined as unknown as string };
    const [core] = getTaskDetailSections(task);
    const field = core.fields.find((f) => f.label === "Requester");
    expect(field?.value).toBe("—");
  });

  it("core section includes created_at", () => {
    const [core] = getTaskDetailSections(BASE_TASK);
    const field = core.fields.find((f) => f.label === "Created");
    expect(field?.value).toContain("2026");
  });

  it("core section includes updated_at when it differs from created_at", () => {
    const [core] = getTaskDetailSections(BASE_TASK); // updated differs
    const field = core.fields.find((f) => f.label === "Updated");
    expect(field).toBeDefined();
    expect(field?.value).toContain("2026");
  });

  it("core section omits updated_at when equal to created_at", () => {
    const task = { ...BASE_TASK, updated_at: BASE_TASK.created_at };
    const [core] = getTaskDetailSections(task);
    const field = core.fields.find((f) => f.label === "Updated");
    expect(field).toBeUndefined();
  });

  it("core section omits target_agent_id when absent", () => {
    const [core] = getTaskDetailSections(BASE_TASK);
    const field = core.fields.find((f) => f.label === "Target Agent");
    expect(field).toBeUndefined();
  });

  it("core section includes target_agent_id when set", () => {
    const task = { ...BASE_TASK, target_agent_id: "agent-xyz" };
    const [core] = getTaskDetailSections(task);
    const field = core.fields.find((f) => f.label === "Target Agent");
    expect(field?.value).toBe("agent-xyz");
    expect(field?.mono).toBe(true);
  });

  it("core section includes deadline when set", () => {
    const task = { ...BASE_TASK, deadline: "2026-02-01T00:00:00Z" };
    const [core] = getTaskDetailSections(task);
    const field = core.fields.find((f) => f.label === "Deadline");
    expect(field?.value).toContain("2026");
  });

  it("core section omits deadline when absent", () => {
    const [core] = getTaskDetailSections(BASE_TASK);
    const field = core.fields.find((f) => f.label === "Deadline");
    expect(field).toBeUndefined();
  });
});

// ── getTaskDetailSections — failure/retry section ─────────────────────────────

describe("getTaskDetailSections — failure/retry section", () => {
  it("omits failure section for a clean completed task", () => {
    const sections = getTaskDetailSections(BASE_TASK);
    const retrySection = sections.find((s) => s.title === "Failure / Retry");
    expect(retrySection).toBeUndefined();
  });

  it("includes failure section when last_failure_class is set", () => {
    const sections = getTaskDetailSections(FAILED_TASK);
    const retrySection = sections.find((s) => s.title === "Failure / Retry");
    expect(retrySection).toBeDefined();
  });

  it("includes failure section when attempt_count > 0", () => {
    const task = { ...BASE_TASK, attempt_count: 1, max_attempts: 3 };
    const sections = getTaskDetailSections(task);
    const retrySection = sections.find((s) => s.title === "Failure / Retry");
    expect(retrySection).toBeDefined();
  });

  it("includes failure section when error is set", () => {
    const task = { ...BASE_TASK, error: { code: "ERR", message: "oops" } };
    const sections = getTaskDetailSections(task);
    const retrySection = sections.find((s) => s.title === "Failure / Retry");
    expect(retrySection).toBeDefined();
  });

  it("failure_class field gets terminal color", () => {
    const sections = getTaskDetailSections(FAILED_TASK);
    const field = sections
      .flatMap((s) => s.fields)
      .find((f) => f.label === "Failure Class");
    expect(field?.color).toBe(FAILURE_CLASS_COLOR["terminal"]);
  });

  it("failure_class field gets transient color", () => {
    const sections = getTaskDetailSections(RETRY_TASK);
    const field = sections
      .flatMap((s) => s.fields)
      .find((f) => f.label === "Failure Class");
    expect(field?.color).toBe(FAILURE_CLASS_COLOR["transient"]);
  });

  it("retry_origin field gets automatic color", () => {
    const sections = getTaskDetailSections(RETRY_TASK);
    const field = sections
      .flatMap((s) => s.fields)
      .find((f) => f.label === "Retry Origin");
    expect(field?.color).toBe(RETRY_ORIGIN_COLOR["automatic"]);
  });

  it("retry_origin field gets manual color", () => {
    const task = { ...RETRY_TASK, retry_origin: "manual" as const };
    const sections = getTaskDetailSections(task);
    const field = sections
      .flatMap((s) => s.fields)
      .find((f) => f.label === "Retry Origin");
    expect(field?.color).toBe(RETRY_ORIGIN_COLOR["manual"]);
  });

  it("attempt count field shows 'N / M' format", () => {
    const sections = getTaskDetailSections(FAILED_TASK);
    const field = sections.flatMap((s) => s.fields).find((f) => f.label === "Attempts");
    expect(field?.value).toBe("3 / 5");
  });

  it("retry_after field is included when set", () => {
    const sections = getTaskDetailSections(RETRY_TASK);
    const field = sections.flatMap((s) => s.fields).find((f) => f.label === "Retry After");
    expect(field?.value).toContain("2026");
  });

  it("retry_after field is omitted when absent", () => {
    const sections = getTaskDetailSections(FAILED_TASK);
    const field = sections.flatMap((s) => s.fields).find((f) => f.label === "Retry After");
    expect(field).toBeUndefined();
  });

  it("error code and error message fields are included when error is set", () => {
    const sections = getTaskDetailSections(FAILED_TASK);
    const allFields = sections.flatMap((s) => s.fields);
    const codeField = allFields.find((f) => f.label === "Error Code");
    const msgField = allFields.find((f) => f.label === "Error");
    expect(codeField?.value).toBe("ADAPTER_AUTH_FAILURE");
    expect(codeField?.mono).toBe(true);
    expect(msgField?.value).toContain("Authentication failed");
    expect(msgField?.color).toBe("#dc2626");
    expect(msgField?.wrap).toBe(true);
  });

  it("error message is truncated to 200 chars", () => {
    const longMsg = "x".repeat(250);
    const task = { ...BASE_TASK, error: { code: "ERR", message: longMsg } };
    const sections = getTaskDetailSections(task);
    const field = sections.flatMap((s) => s.fields).find((f) => f.label === "Error");
    expect(field?.value.length).toBeLessThanOrEqual(202); // 200 + "…"
    expect(field?.value).toEndWith("…");
  });

  it("omits retry section fields that are not present on the task", () => {
    // Only error, no failure_class / retry_origin / retry_after
    const task = { ...BASE_TASK, error: { code: "ERR", message: "fail" } };
    const sections = getTaskDetailSections(task);
    const allFields = sections.flatMap((s) => s.fields);
    expect(allFields.find((f) => f.label === "Failure Class")).toBeUndefined();
    expect(allFields.find((f) => f.label === "Retry Origin")).toBeUndefined();
    expect(allFields.find((f) => f.label === "Retry After")).toBeUndefined();
  });
});

// ── getTaskDetailSections — operator note section ─────────────────────────────

describe("getTaskDetailSections — operator note section", () => {
  it("includes operator note section when note is set", () => {
    const sections = getTaskDetailSections(NOTED_TASK);
    const noteSection = sections.find((s) => s.title === "Operator Note");
    expect(noteSection).toBeDefined();
    expect(noteSection?.fields[0].value).toContain("API key expired");
  });

  it("operator note field has wrap: true", () => {
    const sections = getTaskDetailSections(NOTED_TASK);
    const noteSection = sections.find((s) => s.title === "Operator Note");
    expect(noteSection?.fields[0].wrap).toBe(true);
  });

  it("omits operator note section when no note", () => {
    const sections = getTaskDetailSections(BASE_TASK);
    const noteSection = sections.find((s) => s.title === "Operator Note");
    expect(noteSection).toBeUndefined();
  });

  it("truncates long operator notes to 300 chars", () => {
    const task = { ...BASE_TASK, operator_note: "n".repeat(350) };
    const sections = getTaskDetailSections(task);
    const noteSection = sections.find((s) => s.title === "Operator Note");
    expect(noteSection?.fields[0].value.length).toBeLessThanOrEqual(302);
    expect(noteSection?.fields[0].value).toEndWith("…");
  });
});

// ── getTaskDetailSections — section ordering ──────────────────────────────────

describe("getTaskDetailSections — section ordering", () => {
  it("core section is always first", () => {
    const sections = getTaskDetailSections(NOTED_TASK);
    expect(sections[0].title).toBeUndefined();
  });

  it("failure section comes before operator note", () => {
    const sections = getTaskDetailSections(NOTED_TASK);
    const failIdx = sections.findIndex((s) => s.title === "Failure / Retry");
    const noteIdx = sections.findIndex((s) => s.title === "Operator Note");
    expect(failIdx).toBeLessThan(noteIdx);
  });

  it("a clean task with no note returns exactly one section", () => {
    expect(getTaskDetailSections(BASE_TASK)).toHaveLength(1);
  });

  it("a failed task with no note returns two sections", () => {
    expect(getTaskDetailSections(FAILED_TASK)).toHaveLength(2);
  });

  it("a failed task with a note returns three sections", () => {
    expect(getTaskDetailSections(NOTED_TASK)).toHaveLength(3);
  });
});
