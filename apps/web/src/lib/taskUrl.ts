/**
 * AgentLink — /tasks URL construction utilities (M34/M36/M39/M44)
 *
 * Pure functions for building canonical, normalized /tasks URLs.
 * Extracted from TasksClient so they can be unit-tested independently
 * and reused without pulling in any React or Next.js dependencies.
 *
 * Normalization rules:
 *  - slice="all" and slice="type" are implicit — no "slice" param emitted
 *  - task_type / requester_user_id / target_node_id / requester_node_id are omitted when empty/undefined
 *  - page=1 is the default — omitted to keep URLs minimal
 *
 * Slice tab behavior (M34):
 *  - Switching to "all" clears task_type (prevents the all+task_type = "type"
 *    slice confusion) but preserves requester_user_id / node filters.
 *  - Switching to any other slice preserves all secondary filters.
 *
 * Task detail + return context (M39):
 *  - taskDetailUrl() builds a /tasks/[id] URL, optionally embedding return_to
 *  - parseReturnTo() validates the return_to param; falls back to /tasks
 *  - isActiveTask() determines whether a task status warrants live refresh
 *
 * Node filter params (M44):
 *  - targetNodeId  → target_node_id URL param (from node detail "targeting" link)
 *  - requesterNodeId → requester_node_id URL param (from node detail "requested by" link)
 */

export interface TasksUrlParams {
  slice?: string;
  taskType?: string;
  requesterUserId?: string;
  /** M44: filter by target node ID */
  targetNodeId?: string;
  /** M44: filter by requester node ID */
  requesterNodeId?: string;
  page?: number;
}

/**
 * Build a canonical /tasks URL from the given params.
 * Returns "/tasks" for the default all-recent view with no active filters.
 */
export function buildTasksUrl({
  slice,
  taskType,
  requesterUserId,
  targetNodeId,
  requesterNodeId,
  page,
}: TasksUrlParams): string {
  const p = new URLSearchParams();

  // "all" and "type" are URL-implicit — omit the slice param.
  if (slice && slice !== "all" && slice !== "type") {
    p.set("slice", slice);
  }

  const trimmedType = taskType?.trim();
  if (trimmedType) p.set("task_type", trimmedType);

  const trimmedRequester = requesterUserId?.trim();
  if (trimmedRequester) p.set("requester_user_id", trimmedRequester);

  const trimmedTargetNode = targetNodeId?.trim();
  if (trimmedTargetNode) p.set("target_node_id", trimmedTargetNode);

  const trimmedRequesterNode = requesterNodeId?.trim();
  if (trimmedRequesterNode) p.set("requester_node_id", trimmedRequesterNode);

  // Omit page=1 (the default) to keep canonical URLs clean.
  if (page && page > 1) p.set("page", String(page));

  const qs = p.toString();
  return qs ? `/tasks?${qs}` : "/tasks";
}

/**
 * Build a slice-tab navigation URL.
 *
 * Preserves taskType, requesterUserId, and node filters for every slice EXCEPT "all".
 * The "all" tab intentionally clears taskType: having task_type present
 * on "all" would silently activate the "type" slice, which would be
 * confusing to a user who just clicked "All Recent".
 * All other secondary filters are always preserved (including on "all").
 */
export function sliceUrl(
  slice: string,
  taskType?: string,
  requesterUserId?: string,
  targetNodeId?: string,
  requesterNodeId?: string,
): string {
  return buildTasksUrl({
    slice,
    // Clear task_type when navigating to "all" to avoid implicit "type" slice.
    taskType: slice === "all" ? undefined : taskType,
    requesterUserId,
    targetNodeId,
    requesterNodeId,
  });
}

/**
 * Build a pagination URL preserving all active filters and the active slice.
 * Page 1 is omitted (canonical default).
 */
export function pageUrl(
  slice: string,
  page: number,
  taskType?: string,
  requesterUserId?: string,
  targetNodeId?: string,
  requesterNodeId?: string,
): string {
  return buildTasksUrl({ slice, taskType, requesterUserId, targetNodeId, requesterNodeId, page });
}

/**
 * Build a URL that removes one secondary filter while preserving the others
 * and the active slice.  Used by filter-chip ✕ links.
 *
 * If the active slice is "type" and task_type is being cleared, the slice
 * falls back to "all" (since "type" is derived entirely from task_type).
 */
export function clearFilterUrl(
  activeSlice: string,
  opts: { taskType?: string; requesterUserId?: string; targetNodeId?: string; requesterNodeId?: string },
): string {
  // "type" slice without task_type has no meaning — fall back to "all".
  const effectiveSlice =
    activeSlice === "type" && !opts.taskType ? "all" : activeSlice;
  return buildTasksUrl({
    slice: effectiveSlice,
    taskType: opts.taskType,
    requesterUserId: opts.requesterUserId,
    targetNodeId: opts.targetNodeId,
    requesterNodeId: opts.requesterNodeId,
  });
}

// ── Operator presets (M36) ─────────────────────────────────────────────────────

/**
 * A named shortcut into a specific server-backed queue view.
 * Presets are pure URL definitions — they compose with the existing
 * M31–M35 filter model and produce stable, canonical, bookmarkable URLs.
 */
export interface TaskPreset {
  /** Stable identifier — used for active-state detection. */
  id: string;
  /** Short display label shown in the Quick Views row. */
  label: string;
  /** Tooltip / aria-description. */
  description: string;
  /** Canonical /tasks URL generated by buildTasksUrl. */
  url: string;
}

/**
 * Curated set of high-value operational queue shortcuts.
 *
 * Selection criteria (M36):
 *  - Targets the views operators most frequently need in the field
 *  - Each preset maps cleanly to the M31 filter contract (no invented params)
 *  - The list is intentionally small — breadth is covered by the filter bar
 */
export const TASK_PRESETS: TaskPreset[] = [
  {
    id: "failed",
    label: "Failed",
    description: "All failed tasks",
    url: buildTasksUrl({ slice: "failed" }),
  },
  {
    id: "auto_retry",
    label: "Auto Retry",
    description: "Tasks queued for automatic retry",
    url: buildTasksUrl({ slice: "auto_retry" }),
  },
  {
    id: "manual_retry",
    label: "Manual Retry",
    description: "Tasks manually requeued by an operator",
    url: buildTasksUrl({ slice: "manual_retry" }),
  },
  {
    id: "failed_research",
    label: "Failed Research",
    description: "Failed tasks of type 'research'",
    url: buildTasksUrl({ slice: "failed", taskType: "research" }),
  },
  {
    id: "auto_retry_research",
    label: "Auto Retry Research",
    description: "Research tasks queued for automatic retry",
    url: buildTasksUrl({ slice: "auto_retry", taskType: "research" }),
  },
];

/**
 * Returns the id of the preset whose URL exactly matches the current filter
 * state, or null when no preset matches.
 *
 * Page is intentionally excluded — presets define a view, not a position
 * within that view.  A user on page 3 of "Failed" still has the "Failed"
 * preset active.
 */
export function activePresetId(
  slice: string,
  taskType?: string,
  requesterUserId?: string,
  targetNodeId?: string,
  requesterNodeId?: string,
): string | null {
  const currentUrl = buildTasksUrl({ slice, taskType, requesterUserId, targetNodeId, requesterNodeId });
  return TASK_PRESETS.find((p) => p.url === currentUrl)?.id ?? null;
}

// ── Task detail URL + return context (M39) ─────────────────────────────────────

/**
 * Build a /tasks/[id] detail URL, optionally embedding a return context so
 * the back link on the detail page navigates back to the exact list view the
 * operator came from.
 *
 * @param taskId    The task UUID (path segment).
 * @param returnTo  Optional canonical /tasks URL (from buildTasksUrl) to embed
 *                  as the `return_to` query param.  Omit to get a bare detail URL.
 */
export function taskDetailUrl(taskId: string, returnTo?: string): string {
  if (!returnTo) return `/tasks/${taskId}`;
  return `/tasks/${taskId}?return_to=${encodeURIComponent(returnTo)}`;
}

/**
 * Validate and decode a `return_to` query param from the detail page URL.
 *
 * Safety rules enforced:
 *  - Must be a non-empty relative URL whose pathname is exactly "/tasks"
 *    (sub-routes like /tasks/some-id are excluded to prevent embedding a
 *     detail URL as the return destination, and any other path is excluded
 *     to prevent cross-route redirection).
 *  - External origins are rejected outright (no open redirect).
 *  - Malformed values (bad URI encoding, thrown by URL()) fall back silently.
 *
 * Returns the validated relative URL string ("/tasks" or "/tasks?..."),
 * or "/tasks" as a safe fallback for any invalid input.
 */
export function parseReturnTo(raw: string | null | undefined): string {
  if (!raw) return "/tasks";
  try {
    // Parse relative URL against a dummy base to get a structured URL object.
    const DUMMY_BASE = "https://agentlink.internal";
    const url = new URL(raw, DUMMY_BASE);
    // Reject external origins — no open redirect.
    if (url.origin !== DUMMY_BASE) return "/tasks";
    // Only allow the /tasks list route, not sub-routes like /tasks/[id].
    if (url.pathname !== "/tasks") return "/tasks";
    // Reconstruct as a safe relative URL (pathname + search only, no hash).
    return url.search ? `/tasks${url.search}` : "/tasks";
  } catch {
    return "/tasks";
  }
}

/**
 * Returns true when a task with the given status is non-terminal and should
 * be auto-refreshed on the detail page.
 *
 * Terminal states (completed, failed, cancelled, denied) never refresh.
 * All other known active states — plus any unknown future states — refresh
 * conservatively (better to refresh unnecessarily than to miss an update).
 */
export function isActiveTask(status: string): boolean {
  const TERMINAL = new Set(["completed", "failed", "cancelled", "denied"]);
  return !TERMINAL.has(status);
}
