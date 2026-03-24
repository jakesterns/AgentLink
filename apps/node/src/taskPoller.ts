/**
 * apps/node — task poller
 *
 * Polls the control plane for pending tasks assigned to this node,
 * claims each one, routes it to the correct adapter, and posts the result.
 *
 * Flow per poll cycle:
 *  1. GET  /nodes/{node_id}/tasks          — fetch pending task list
 *  2. Concurrency cap check                — skip remaining if at capacity
 *  3. POST /tasks/{task_id}/claim          — claim (sets executing; prevents double-run)
 *  4. Pre-execution cancellation check     — submit cancelled immediately if signal arrived (M10)
 *  5. Find the adapter for the task's target_agent_id or task_type (live from inventory — M12)
 *  6. adapter.executeTask(task)            — run the task
 *  7. Post-execution cancellation check    — if cancel arrived during execution, submit cancelled (M10)
 *  8. POST /tasks/{task_id}/result         — submit artifacts or error
 *
 * Failure behavior:
 *  - If claim fails (409), the task was already claimed — skip silently.
 *  - If adapter not found, submit a failed result immediately.
 *  - If executeTask() throws, submit a failed result with the error detail.
 *  - Poll errors are logged as warnings — the poller loop keeps running.
 *
 * Failure classification (M18):
 *  - AdapterError with a code starting "TRANSIENT_" → failure_class="transient"
 *    The control plane will requeue the task if attempt_count < max_attempts.
 *  - All other adapter throws → failure_class="terminal"
 *  - NO_ADAPTER errors → failure_class="terminal" (configuration issue, not transient)
 *  - "transient" vs "terminal" is set by the adapter contract, not guessed here.
 *    Adapter authors must use the TRANSIENT_ prefix convention for retry eligibility.
 *
 * Concurrency:
 *  - The poller tracks active (claimed + running) task count.
 *  - If activeTasks >= maxConcurrentTasks, remaining tasks in the cycle are
 *    skipped (not claimed). They'll be retried in the next poll cycle.
 *  - Default concurrency cap: 4. Override with MAX_CONCURRENT_TASKS env var.
 *
 * Routing (M12 — live from RuntimeInventory):
 *  - The task poller no longer holds a startup-only agentAdapterMap snapshot.
 *  - It reads inventory.getAdapter(target_agent_id) at claim time, so any
 *    agents added or removed by the discovery scheduler take effect without
 *    a node restart.
 *  - Fallback: if no target_agent_id is set, inventory.getAdapters()[0] is used.
 *
 * Cancellation (M10 — cooperative, not hard interrupt):
 *  - The WS client calls notifyTaskCancelled(taskId) when a cancel_requested
 *    message arrives from the server.
 *  - The poller checks pendingCancellations before and after adapter execution.
 *  - If the adapter implements cancelTask(), it is called before submitting the
 *    cancelled result to allow the adapter to clean up external resources.
 *  - If the adapter finishes naturally before noticing the cancel, the completed
 *    or failed result is submitted as-is (the server accepts results from
 *    cancel_requested state — race is handled by the API).
 *
 * TODO (Phase 6):
 *  - Implement streaming result updates via SSE before final result POST.
 *  - Handle requires_approval tasks (hold until approved signal arrives).
 *  - Respect task.deadline — cancel long-running adapters after timeout.
 */

import type {
  Artifact,
  Task,
  TaskClaimAck,
} from "@agentlink/protocol";
import { AdapterError, PrivacyClass, TaskStatus } from "@agentlink/protocol";
import { createLogger, nowIso } from "@agentlink/utils";
import type { NodeIdentity } from "./identity";
import type { EnrollmentState } from "./enrollment";
import type { RuntimeInventory } from "./runtimeInventory";

const logger = createLogger("node:task-poller");

/** Return value of startTaskPoller — call stop() to halt the loop. */
export interface TaskPollerHandle {
  stop: () => void;
  /**
   * Immediately run one poll cycle outside the normal interval.
   * Called by the WS client when the server sends a task_available notification.
   * Safe to call concurrently — the concurrency cap inside pollCycle prevents
   * duplicate task execution even if this is triggered multiple times.
   */
  triggerImmediatePoll: () => void;
  /**
   * Signal that the operator has requested cancellation of a running task. (M10)
   * Called by the WS client when a cancel_requested message arrives.
   * The poller will check this before/after adapter execution and submit a
   * cancelled result cooperatively.
   *
   * @param taskId - The task_id to cancel.
   */
  notifyTaskCancelled: (taskId: string) => void;
}

/**
 * Start the task polling loop.
 *
 * @param identity             - Node's stable identity (for task ownership checks)
 * @param enrollment           - Current enrollment state (holds the Bearer JWT)
 * @param inventory            - Live runtime inventory (M12 — read at poll time for current routing)
 * @param controlPlaneUrl      - Control plane API base URL
 * @param pollIntervalMs       - How often to poll for new tasks (default: 15s)
 * @param maxConcurrentTasks   - Max tasks executing in parallel (default: 4)
 */
export function startTaskPoller(
  identity: NodeIdentity,
  enrollment: EnrollmentState,
  inventory: RuntimeInventory,
  controlPlaneUrl: string,
  pollIntervalMs = 15_000,
  maxConcurrentTasks = 4
): TaskPollerHandle {
  logger.info("Starting task poller", {
    node_id: identity.node_id,
    pollIntervalMs,
    maxConcurrentTasks,
  });

  // Mutable counter: number of tasks currently claimed and executing.
  // Shared across poll cycles — a task increments on claim and decrements on result.
  let activeTasks = 0;

  // M10: Set of task IDs for which a cancel_requested signal has arrived from the server.
  // Populated by notifyTaskCancelled(); consumed and cleared inside executeTask().
  const pendingCancellations = new Set<string>();

  // Convenience wrapper so callers (interval + triggerImmediatePoll) don't repeat args.
  const runCycle = () =>
    void pollCycle(
      identity, enrollment, inventory, controlPlaneUrl,
      maxConcurrentTasks, pendingCancellations,
      () => activeTasks, (delta: number) => { activeTasks += delta; }
    );

  const handle = setInterval(runCycle, pollIntervalMs);

  // Kick off one cycle immediately so tasks aren't delayed one full interval.
  runCycle();

  return {
    stop: () => {
      clearInterval(handle);
      logger.info("Task poller stopped", { activeTasks });
    },
    triggerImmediatePoll: () => {
      logger.debug("Immediate poll triggered by live dispatch notification");
      runCycle();
    },
    notifyTaskCancelled: (taskId: string) => {
      logger.info("Cancellation signal received for task", { task_id: taskId });
      pendingCancellations.add(taskId);
    },
  };
}

// ── Internals ─────────────────────────────────────────────────────────────────

/**
 * One poll cycle: fetch pending tasks, claim + execute each within concurrency cap.
 * Errors within a cycle are caught per-task so one failure doesn't skip others.
 */
async function pollCycle(
  identity: NodeIdentity,
  enrollment: EnrollmentState,
  inventory: RuntimeInventory,
  controlPlaneUrl: string,
  maxConcurrentTasks: number,
  pendingCancellations: Set<string>,
  getActive: () => number,
  adjustActive: (delta: number) => void,
): Promise<void> {
  let tasks: Task[];
  try {
    tasks = await fetchPendingTasks(identity, enrollment, controlPlaneUrl);
  } catch (err) {
    logger.warn("Task poll request failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  if (tasks.length === 0) return;

  logger.info("Tasks available", { count: tasks.length, node_id: identity.node_id });

  for (const task of tasks) {
    const active = getActive();
    if (active >= maxConcurrentTasks) {
      logger.debug("Concurrency cap reached — deferring remaining tasks", {
        active,
        max: maxConcurrentTasks,
        deferred: tasks.length - tasks.indexOf(task),
      });
      break;
    }

    // Increment before claim to reserve a slot. Decremented in finally block.
    adjustActive(+1);
    void executeTask(task, identity, enrollment, inventory, controlPlaneUrl, pendingCancellations)
      .finally(() => { adjustActive(-1); });
  }
}

/** Fetch the list of pending tasks for this node from the control plane. */
async function fetchPendingTasks(
  identity: NodeIdentity,
  enrollment: EnrollmentState,
  controlPlaneUrl: string
): Promise<Task[]> {
  const url = `${controlPlaneUrl}/nodes/${identity.node_id}/tasks`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${enrollment.token}` },
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Task poll HTTP ${response.status}: ${body}`);
  }

  return response.json() as Promise<Task[]>;
}

/** Claim, execute, and post result for a single task. */
async function executeTask(
  task: Task,
  identity: NodeIdentity,
  enrollment: EnrollmentState,
  inventory: RuntimeInventory,
  controlPlaneUrl: string,
  pendingCancellations: Set<string>
): Promise<void> {
  // ── 1. Claim ──────────────────────────────────────────────────────────────
  let claim: TaskClaimAck;
  try {
    claim = await claimTask(task.task_id, identity, enrollment, controlPlaneUrl);
  } catch (err) {
    // 409 = already claimed (race condition between poll cycles). Skip silently.
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("409")) {
      logger.debug("Task already claimed, skipping", { task_id: task.task_id });
      return;
    }
    logger.warn("Task claim failed", { task_id: task.task_id, error: msg });
    return;
  }

  logger.info("Task claimed, executing", {
    task_id: claim.task_id,
    task_type: task.task_type,
    node_id: identity.node_id,
  });

  // ── 2. Pre-execution cancellation check (M10) ─────────────────────────────
  // A cancel_requested signal may have arrived between poll and claim.
  if (pendingCancellations.has(task.task_id)) {
    pendingCancellations.delete(task.task_id);
    logger.info("Task cancelled before execution (pre-execution check)", {
      task_id: task.task_id,
    });
    await submitResult(task.task_id, TaskStatus.Cancelled, [], undefined, undefined, identity, enrollment, controlPlaneUrl);
    return;
  }

  // ── 3. Find adapter (M12 — live from RuntimeInventory) ───────────────────
  // Read at execution time so newly-discovered or removed agents take effect
  // without a node restart. See RuntimeInventory for ownership notes.
  const adapter = task.target_agent_id
    ? inventory.getAdapter(task.target_agent_id)
    : inventory.getAdapters()[0];

  if (!adapter) {
    const detail = task.target_agent_id
      ? `Agent ${task.target_agent_id} is not in the current runtime inventory.` +
        ` It may have been removed by the discovery scheduler.`
      : `No adapters are currently loaded.`;

    logger.warn("No adapter found for task — failing immediately", {
      task_id: task.task_id,
      task_type: task.task_type,
      target_agent_id: task.target_agent_id ?? "none",
    });

    // NO_ADAPTER is a terminal failure: configuration issue, not transient.
    await submitResult(task.task_id, TaskStatus.Failed, [], {
      code: "NO_ADAPTER",
      message: detail,
    }, "terminal", identity, enrollment, controlPlaneUrl);
    return;
  }

  // ── 4. Execute ────────────────────────────────────────────────────────────
  let artifacts: Artifact[] = [];
  let execError: { code: string; message: string; detail?: unknown } | undefined;
  let execFailed = false;
  // M18 — classify failure so the control plane can decide whether to retry.
  // "transient": adapter signals the error may resolve on a subsequent attempt.
  // "terminal":  error is permanent; retry would not help.
  let failureClass: "transient" | "terminal" = "terminal";

  try {
    artifacts = await adapter.executeTask(task);
  } catch (err) {
    execFailed = true;
    const isAdapterErr = err instanceof AdapterError;
    const code = isAdapterErr ? err.code : "EXECUTION_ERROR";
    execError = {
      code,
      message: err instanceof Error ? err.message : String(err),
      detail: isAdapterErr ? err.detail : undefined,
    };
    // TRANSIENT_ prefix convention: adapter authors use this to signal retry eligibility.
    failureClass = code.startsWith("TRANSIENT_") ? "transient" : "terminal";
    logger.warn("Task execution failed", {
      task_id: task.task_id,
      code: execError.code,
      failure_class: failureClass,
      error: execError.message,
    });
  }

  // ── 5. Post-execution cancellation check (M10) ────────────────────────────
  // A cancel_requested signal may have arrived while the adapter was running.
  if (pendingCancellations.has(task.task_id)) {
    pendingCancellations.delete(task.task_id);
    logger.info("Task cancelled during execution (post-execution check)", {
      task_id: task.task_id,
    });

    // If the adapter supports explicit mid-execution cleanup, call it.
    if (typeof adapter.cancelTask === "function") {
      try {
        await adapter.cancelTask(task.task_id);
      } catch (cancelErr) {
        logger.warn("adapter.cancelTask() threw (ignored)", {
          task_id: task.task_id,
          error: cancelErr instanceof Error ? cancelErr.message : String(cancelErr),
        });
      }
    }

    await submitResult(task.task_id, TaskStatus.Cancelled, [], undefined, undefined, identity, enrollment, controlPlaneUrl);
    return;
  }

  // ── 6. Submit result ──────────────────────────────────────────────────────
  if (execFailed) {
    await submitResult(task.task_id, TaskStatus.Failed, [], execError, failureClass, identity, enrollment, controlPlaneUrl);
  } else {
    await submitResult(task.task_id, TaskStatus.Completed, artifacts, undefined, undefined, identity, enrollment, controlPlaneUrl);
    logger.info("Task completed", {
      task_id: task.task_id,
      artifacts: artifacts.length,
    });
  }
}

/** POST /tasks/{task_id}/claim with Bearer auth. Returns the claim ack. */
async function claimTask(
  taskId: string,
  identity: NodeIdentity,
  enrollment: EnrollmentState,
  controlPlaneUrl: string
): Promise<TaskClaimAck> {
  const url = `${controlPlaneUrl}/tasks/${taskId}/claim`;
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${enrollment.token}` },
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Claim ${response.status}: ${body}`);
  }

  return response.json() as Promise<TaskClaimAck>;
}

/** POST /tasks/{task_id}/result with Bearer auth. */
async function submitResult(
  taskId: string,
  taskStatus: TaskStatus,
  artifacts: Artifact[],
  error: { code: string; message: string; detail?: unknown } | undefined,
  failureClass: "transient" | "terminal" | undefined,
  identity: NodeIdentity,
  enrollment: EnrollmentState,
  controlPlaneUrl: string
): Promise<void> {
  const url = `${controlPlaneUrl}/tasks/${taskId}/result`;

  // Ensure all artifacts have required fields
  const enrichedArtifacts = artifacts.map((a) => ({
    ...a,
    task_id: a.task_id || taskId,
    produced_by_node_id: a.produced_by_node_id || identity.node_id,
    created_at: a.created_at || nowIso(),
    privacy_class: a.privacy_class || PrivacyClass.Internal,
  }));

  const body = {
    status: taskStatus,   // TaskStatus enum values are the wire strings ("completed" | "failed" | "cancelled")
    artifacts: enrichedArtifacts,
    error: error ?? null,
    // M18 — only include failure_class for failed results; omit for completed/cancelled.
    ...(taskStatus === TaskStatus.Failed && failureClass ? { failure_class: failureClass } : {}),
  };

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${enrollment.token}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const respBody = await response.text().catch(() => "");
    logger.warn("Result submission failed", {
      task_id: taskId,
      http_status: response.status,
      body: respBody,
    });
  }
}
