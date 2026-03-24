/**
 * AgentLink Dashboard — /tasks page (M32/M33/M34/M44)
 *
 * Server component: reads URL search params to determine the active slice,
 * fetches the matching TaskPage from the API, and passes the result to
 * TasksClient for rendering.
 *
 * M32 slice model (server-backed):
 *  - all          → no filter params; newest-first default
 *  - failed       → task_status=failed
 *  - auto_retry   → retry_origin=automatic
 *  - manual_retry → retry_origin=manual
 *  - type         → task_type=<value>  (activated when task_type param is present)
 *
 * M44 node filter params:
 *  - target_node_id    → filter tasks by assigned target node
 *  - requester_node_id → filter tasks by originating requester node
 *
 * Pagination: controlled via ?page=N; resets to 1 on slice change.
 *
 * React Server Component — data fetched at render time.
 */

import type { Task, TaskPage } from "@agentlink/protocol";
import { fetchTasks } from "../../lib/api";
import TasksClient from "./TasksClient";

const PAGE_SIZE = 50;

/**
 * Map slice key → fetchTasks option overrides.
 * task_type and requester_user_id are applied separately (M33 compose).
 */
function sliceToFetchOpts(slice: string): Parameters<typeof fetchTasks>[0] {
  switch (slice) {
    case "failed":
      return { status: "failed" };
    case "auto_retry":
      return { retryOrigin: "automatic" };
    case "manual_retry":
      return { retryOrigin: "manual" };
    default: // "all" and "type" — filter applied via taskType param below
      return {};
  }
}

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;

  const slice = typeof params.slice === "string" ? params.slice : "all";
  const rawTaskType = typeof params.task_type === "string" ? params.task_type.trim() : undefined;
  const rawRequester = typeof params.requester_user_id === "string" ? params.requester_user_id.trim() : undefined;
  const rawTargetNode = typeof params.target_node_id === "string" ? params.target_node_id.trim() : undefined;
  const rawRequesterNode = typeof params.requester_node_id === "string" ? params.requester_node_id.trim() : undefined;
  const page = Math.max(1, parseInt(typeof params.page === "string" ? params.page : "1", 10));
  const offset = (page - 1) * PAGE_SIZE;

  // When a task_type param is present without an explicit slice, treat as "type" slice.
  const activeSlice = rawTaskType && slice === "all" ? "type" : slice;
  const taskType = rawTaskType || undefined;
  const requesterUserId = rawRequester || undefined;
  const targetNodeId = rawTargetNode || undefined;
  const requesterNodeId = rawRequesterNode || undefined;

  let tasks: Task[] = [];
  let total = 0;
  let error: string | null = null;

  try {
    const page_data: TaskPage = await fetchTasks({
      ...sliceToFetchOpts(activeSlice),
      ...(taskType ? { taskType } : {}),
      ...(requesterUserId ? { requesterUserId } : {}),
      ...(targetNodeId ? { targetNodeId } : {}),
      ...(requesterNodeId ? { requesterNodeId } : {}),
      limit: PAGE_SIZE,
      offset,
    });
    tasks = page_data.tasks;
    total = page_data.total;
  } catch (err) {
    error = err instanceof Error ? err.message : "Unknown error";
  }

  return (
    <main style={{ maxWidth: "960px", margin: "0 auto", padding: "2rem" }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: "1.5rem",
        }}
      >
        <div>
          <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Tasks</h1>
          <p style={{ fontSize: "0.875rem", color: "var(--muted)", marginTop: "0.25rem" }}>
            {error ? "Unable to load" : `${total} task${total !== 1 ? "s" : ""} — page ${page} of ${Math.max(1, Math.ceil(total / PAGE_SIZE))}`}
          </p>
        </div>
        <div style={{ display: "flex", gap: "1rem", alignItems: "center" }}>
          <a href="/" style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
            ← Dashboard
          </a>
          <a
            href="/tasks/new"
            style={{
              fontSize: "0.875rem",
              padding: "0.5rem 1rem",
              background: "var(--foreground)",
              color: "var(--background, #fff)",
              borderRadius: "6px",
              textDecoration: "none",
              fontWeight: 600,
            }}
          >
            + New Task
          </a>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div
          style={{
            padding: "1.5rem",
            border: "1px solid #f87171",
            borderRadius: "8px",
            background: "#fef2f2",
            color: "#b91c1c",
            fontSize: "0.875rem",
            marginBottom: "1.5rem",
          }}
        >
          <strong>Could not reach the control plane API</strong>
          <p style={{ marginTop: "0.25rem", color: "#7f1d1d" }}>{error}</p>
        </div>
      )}

      {/* Task list with server-backed slice tabs (M32) */}
      {!error && (
        <TasksClient
          tasks={tasks}
          total={total}
          page={page}
          pageSize={PAGE_SIZE}
          activeSlice={activeSlice}
          taskType={taskType}
          requesterUserId={requesterUserId}
          targetNodeId={targetNodeId}
          requesterNodeId={requesterNodeId}
        />
      )}
    </main>
  );
}
