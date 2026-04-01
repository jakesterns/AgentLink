/**
 * apps/web — API client
 *
 * Typed fetch functions for Next.js server components to query the
 * AgentLink control plane API.
 *
 * All functions are async and designed for use in React Server Components.
 * They do NOT use client-side state — data is fetched at render time on
 * the server, keeping the dashboard fast and compatible with static export.
 *
 * Error handling:
 *  - Network errors throw (callers use .catch() to render error states)
 *  - Non-2xx responses throw with a descriptive message
 *
 * Configuration:
 *  NEXT_PUBLIC_API_URL — control plane base URL (default: http://localhost:8000)
 *
 * TODO (Phase 4):
 *  - Add auth headers once user sessions are implemented
 *  - Replace NEXT_PUBLIC_API_URL with a server-only env var for SSR security
 *  - Add SWR or React Query for client-side polling/refresh
 */

import type { Artifact, AuditEvent, AuditEventPage, Node, NodeActivity, NodeQueueHealth, CapabilitySummary, AgentCard, Task, TaskPage, TaskPayload, Organization, OrgMembership, OrgInvite, InviteResponse, TrustLink } from "@agentlink/protocol";

const API_URL =
  process.env["NEXT_PUBLIC_API_URL"] ?? "http://localhost:8000";

/** Raw shape of the /nodes list response from the API. */
interface NodeListResponse {
  nodes: Node[];
  total: number;
}

// ── Node queries ──────────────────────────────────────────────────────────────

/**
 * Fetch all enrolled nodes from the control plane.
 * Revalidates every 10 seconds (Next.js ISR).
 *
 * @throws if the API is unreachable or returns a non-2xx response
 */
export async function fetchNodes(): Promise<Node[]> {
  const res = await fetch(`${API_URL}/nodes`, {
    next: { revalidate: 10 },
  });

  if (!res.ok) {
    throw new Error(
      `Failed to fetch nodes from control plane (HTTP ${res.status})`
    );
  }

  const data: NodeListResponse = await res.json() as NodeListResponse;
  return data.nodes;
}

/**
 * Fetch a single enrolled node by ID.
 *
 * @throws if the API is unreachable or the node is not found
 */
export async function fetchNode(nodeId: string): Promise<Node> {
  const res = await fetch(`${API_URL}/nodes/${nodeId}`, {
    next: { revalidate: 10 },
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch node ${nodeId} (HTTP ${res.status})`);
  }

  return res.json() as Promise<Node>;
}

// ── Capability queries ────────────────────────────────────────────────────────

/**
 * Fetch the capability summary for a specific node.
 * Returns null if the node is not found (404).
 *
 * @throws on network error or unexpected non-2xx response
 */
export async function fetchNodeCapabilities(
  nodeId: string
): Promise<CapabilitySummary | null> {
  const res = await fetch(`${API_URL}/nodes/${nodeId}/capabilities`, {
    next: { revalidate: 10 },
  });

  if (res.status === 404) return null;

  if (!res.ok) {
    throw new Error(
      `Failed to fetch capabilities for node ${nodeId} (HTTP ${res.status})`
    );
  }

  return res.json() as Promise<CapabilitySummary>;
}

/**
 * Fetch all agents registered on a specific node.
 * Returns an empty array if the node is not found.
 *
 * @throws on network error or unexpected non-2xx response
 */
export async function fetchNodeAgents(nodeId: string): Promise<AgentCard[]> {
  const res = await fetch(`${API_URL}/nodes/${nodeId}/agents`, {
    next: { revalidate: 10 },
  });

  if (res.status === 404) return [];

  if (!res.ok) {
    throw new Error(
      `Failed to fetch agents for node ${nodeId} (HTTP ${res.status})`
    );
  }

  return res.json() as Promise<AgentCard[]>;
}

/**
 * Fetch aggregated queue-health bucket counts for a node (M48).
 *
 * Returns targeted and requested task bucket counts computed server-side
 * in a single SQL pass per direction, replacing the M47 12-call fan-out.
 *
 * @throws on network error, 404 (node not found), or unexpected non-2xx response
 */
export async function fetchNodeQueueHealth(nodeId: string): Promise<NodeQueueHealth> {
  const res = await fetch(`${API_URL}/nodes/${nodeId}/health`, {
    next: { revalidate: 5 },
  });

  if (!res.ok) {
    throw new Error(
      `Failed to fetch queue health for node ${nodeId} (HTTP ${res.status})`
    );
  }

  return res.json() as Promise<NodeQueueHealth>;
}

/**
 * Fetch combined queue-health + recent task snapshots for a node (M49).
 *
 * Single call replacing the M48-era health fetch + two snapshot fetchTasks
 * calls from the node detail page.  All aggregation happens server-side.
 *
 * snapshot_limit — how many recent tasks to include per direction (default 5).
 *
 * @throws on network error, 404 (node not found), or unexpected non-2xx response
 */
export async function fetchNodeActivity(
  nodeId: string,
  snapshotLimit = 5,
): Promise<NodeActivity> {
  const params = new URLSearchParams();
  if (snapshotLimit !== 5) params.set("snapshot_limit", String(snapshotLimit));

  const qs = params.size > 0 ? `?${params.toString()}` : "";
  const res = await fetch(`${API_URL}/nodes/${nodeId}/activity${qs}`, {
    next: { revalidate: 5 },
  });

  if (!res.ok) {
    throw new Error(
      `Failed to fetch node activity for ${nodeId} (HTTP ${res.status})`
    );
  }

  return res.json() as Promise<NodeActivity>;
}

/**
 * Fetch all discoverable agents across the entire network.
 *
 * @throws on network error or non-2xx response
 */
export async function fetchAgents(opts?: {
  nodeId?: string;
  taskCategory?: string;
}): Promise<AgentCard[]> {
  const params = new URLSearchParams();
  if (opts?.nodeId) params.set("node_id", opts.nodeId);
  if (opts?.taskCategory) params.set("task_category", opts.taskCategory);

  const qs = params.size > 0 ? `?${params.toString()}` : "";
  const res = await fetch(`${API_URL}/agents${qs}`, {
    next: { revalidate: 10 },
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch agents (HTTP ${res.status})`);
  }

  return res.json() as Promise<AgentCard[]>;
}

// ── Task queries ──────────────────────────────────────────────────────────────

/**
 * Fetch tasks from the control plane with optional filters (M31).
 *
 * Returns a TaskPage envelope: { tasks, total, limit, offset }.
 *
 * @throws on network error or non-2xx response
 */
export async function fetchTasks(opts?: {
  nodeId?: string;
  /** M44: filter by target_node_id (preferred over nodeId) */
  targetNodeId?: string;
  status?: string;
  /** M31: filter by task_type string (e.g. "research", "code_generation") */
  taskType?: string;
  /** M31: filter by retry_origin — "automatic" | "manual" */
  retryOrigin?: string;
  /** M31: filter by last_failure_class — "transient" | "terminal" */
  failureClass?: string;
  /** M31: filter by requester_user_id */
  requesterUserId?: string;
  /** M44: filter by requester_node_id */
  requesterNodeId?: string;
  limit?: number;
  /** M31: offset for pagination */
  offset?: number;
}): Promise<TaskPage> {
  const params = new URLSearchParams();
  if (opts?.targetNodeId) params.set("target_node_id", opts.targetNodeId);
  else if (opts?.nodeId) params.set("node_id", opts.nodeId);
  if (opts?.status) params.set("task_status", opts.status);
  if (opts?.taskType) params.set("task_type", opts.taskType);
  if (opts?.retryOrigin) params.set("retry_origin", opts.retryOrigin);
  if (opts?.failureClass) params.set("failure_class", opts.failureClass);
  if (opts?.requesterUserId) params.set("requester_user_id", opts.requesterUserId);
  if (opts?.requesterNodeId) params.set("requester_node_id", opts.requesterNodeId);
  if (opts?.limit) params.set("limit", String(opts.limit));
  if (opts?.offset) params.set("offset", String(opts.offset));

  const qs = params.size > 0 ? `?${params.toString()}` : "";
  const res = await fetch(`${API_URL}/tasks${qs}`, {
    next: { revalidate: 5 },
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch tasks (HTTP ${res.status})`);
  }

  return res.json() as Promise<TaskPage>;
}

/**
 * Fetch a single task by ID.
 *
 * @throws on network error or if the task is not found
 */
export async function fetchTask(taskId: string): Promise<Task> {
  const res = await fetch(`${API_URL}/tasks/${taskId}`, {
    next: { revalidate: 5 },
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch task ${taskId} (HTTP ${res.status})`);
  }

  return res.json() as Promise<Task>;
}

/**
 * Submit a new task to the control plane.
 * Intended for client-side use (client components / form submission).
 *
 * @throws on network error or routing failure (422)
 */
export async function createTask(request: {
  task_type: string;
  payload: TaskPayload;
  target_node_id?: string;
  target_agent_id?: string;
  priority?: number;
  requester_user_id?: string;
}): Promise<Task> {
  const res = await fetch(`${API_URL}/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    cache: "no-store",
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({ detail: res.statusText })) as { detail?: string };
    throw new Error(data.detail ?? `Task creation failed (HTTP ${res.status})`);
  }

  return res.json() as Promise<Task>;
}

/**
 * Fetch full Artifact objects for a task (M13).
 *
 * Returns full artifact metadata for each artifact produced by the task:
 *   - Inline artifacts: payload field is populated.
 *   - File-backed artifacts: payload is null; uri points to
 *     GET /artifacts/{id}/payload for on-demand retrieval.
 *
 * @throws on network error or if the task is not found
 */
export async function fetchTaskArtifacts(taskId: string): Promise<Artifact[]> {
  const res = await fetch(`${API_URL}/tasks/${taskId}/artifacts`, {
    cache: "no-store",
  });

  if (res.status === 404) return [];

  if (!res.ok) {
    throw new Error(`Failed to fetch artifacts for task ${taskId} (HTTP ${res.status})`);
  }

  return res.json() as Promise<Artifact[]>;
}

// ── Approval actions ──────────────────────────────────────────────────────────

/**
 * Fetch all tasks currently in pending_approval status.
 * Requires a valid operator session token (M7).
 *
 * @param sessionToken  Operator session JWT from POST /operator/login
 * @throws on network error, 401, or non-2xx response
 */
export async function fetchPendingApprovalTasks(sessionToken?: string): Promise<Task[]> {
  const headers: Record<string, string> = {};
  if (sessionToken) headers["Authorization"] = `Bearer ${sessionToken}`;

  const res = await fetch(`${API_URL}/tasks/pending-approval`, {
    headers,
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch pending-approval tasks (HTTP ${res.status})`);
  }

  return res.json() as Promise<Task[]>;
}

/**
 * Approve a pending_approval task.
 * Requires the operator API key (OPERATOR_API_KEY setting).
 * Intended for client-side use — bypasses Next.js cache.
 *
 * @param operatorKey  Operator Bearer API key (required by the API)
 * @throws on network error, 401 (bad key), or other non-2xx response
 */
export async function approveTask(
  taskId: string,
  reason?: string,
  operatorKey?: string
): Promise<Task> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (operatorKey) headers["Authorization"] = `Bearer ${operatorKey}`;

  const res = await fetch(`${API_URL}/tasks/${taskId}/approve`, {
    method: "POST",
    headers,
    body: JSON.stringify({ reason: reason ?? null }),
    cache: "no-store",
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({ detail: res.statusText })) as { detail?: string };
    throw new Error(data.detail ?? `Approval failed (HTTP ${res.status})`);
  }

  return res.json() as Promise<Task>;
}

/**
 * Reject a pending_approval task.
 * Requires the operator API key (OPERATOR_API_KEY setting).
 * Intended for client-side use — bypasses Next.js cache.
 *
 * @param operatorKey  Operator Bearer API key (required by the API)
 * @throws on network error, 401 (bad key), or other non-2xx response
 */
export async function rejectTask(
  taskId: string,
  reason?: string,
  operatorKey?: string
): Promise<Task> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (operatorKey) headers["Authorization"] = `Bearer ${operatorKey}`;

  const res = await fetch(`${API_URL}/tasks/${taskId}/reject`, {
    method: "POST",
    headers,
    body: JSON.stringify({ reason: reason ?? "Rejected via dashboard." }),
    cache: "no-store",
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({ detail: res.statusText })) as { detail?: string };
    throw new Error(data.detail ?? `Rejection failed (HTTP ${res.status})`);
  }

  return res.json() as Promise<Task>;
}

// ── Operator auth ─────────────────────────────────────────────────────────────

/**
 * Exchange operator credentials for a session JWT.
 * Returns the session token and expiry.
 *
 * @throws on network error or 401 (invalid api_key)
 */
export async function operatorLogin(
  operatorId: string,
  apiKey: string
): Promise<{ operator_id: string; token: string; expires_at: string; org_id: string; role: string }> {
  const res = await fetch(`${API_URL}/operator/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operator_id: operatorId, api_key: apiKey }),
    cache: "no-store",
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({ detail: res.statusText })) as { detail?: string };
    throw new Error(data.detail ?? `Login failed (HTTP ${res.status})`);
  }

  return res.json() as Promise<{ operator_id: string; token: string; expires_at: string; org_id: string; role: string }>;
}

/**
 * Exchange a valid session token for a new one with a fresh expiry (M21).
 * The old token remains valid until its original expiry — replace it immediately.
 *
 * @throws on network error or 401 (expired / revoked token)
 */
export async function operatorRefresh(
  token: string
): Promise<{ operator_id: string; token: string; expires_at: string; org_id: string; role: string }> {
  const res = await fetch(`${API_URL}/operator/refresh`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({ detail: res.statusText })) as { detail?: string };
    throw new Error(data.detail ?? `Refresh failed (HTTP ${res.status})`);
  }

  return res.json() as Promise<{ operator_id: string; token: string; expires_at: string; org_id: string; role: string }>;
}

/**
 * Invalidate the current session token via the server-side denylist (M21).
 * Fire-and-forget: errors are swallowed — the client clears the session regardless.
 * If the server is unreachable the token expires naturally within the token lifetime.
 */
export async function operatorLogout(token: string): Promise<void> {
  await fetch(`${API_URL}/operator/logout`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  }).catch(() => {
    // Ignore network errors: the local session is cleared regardless.
    // The token will expire on its own within OPERATOR_TOKEN_EXPIRE_HOURS.
  });
}

/**
 * Cancel a pending or pending_approval task.
 * Requires an operator session token (POST /operator/login).
 *
 * @param sessionToken  Operator session JWT
 * @throws on network error, 401 (bad token), 409 (wrong state), or 404
 */
export async function cancelTask(
  taskId: string,
  reason?: string,
  sessionToken?: string
): Promise<Task> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (sessionToken) headers["Authorization"] = `Bearer ${sessionToken}`;

  const res = await fetch(`${API_URL}/tasks/${taskId}/cancel`, {
    method: "POST",
    headers,
    body: JSON.stringify({ reason: reason ?? null }),
    cache: "no-store",
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({ detail: res.statusText })) as { detail?: string };
    throw new Error(data.detail ?? `Cancellation failed (HTTP ${res.status})`);
  }

  return res.json() as Promise<Task>;
}

/**
 * Manually requeue a failed task for another execution attempt (M23/M24).
 * Requires an operator session token (POST /operator/login).
 *
 * @param reason        Optional operator note stored in audit metadata (M24)
 * @param sessionToken  Operator session JWT
 * @throws on network error, 401 (bad token), 409 (wrong state), or 404
 */
export async function retryTask(
  taskId: string,
  reason?: string,
  sessionToken?: string
): Promise<Task> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (sessionToken) headers["Authorization"] = `Bearer ${sessionToken}`;

  const res = await fetch(`${API_URL}/tasks/${taskId}/retry`, {
    method: "POST",
    headers,
    body: JSON.stringify({ reason: reason ?? null }),
    cache: "no-store",
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({ detail: res.statusText })) as { detail?: string };
    throw new Error(data.detail ?? `Retry failed (HTTP ${res.status})`);
  }

  return res.json() as Promise<Task>;
}

// ── Audit queries ─────────────────────────────────────────────────────────────

/**
 * Fetch audit events from the control plane with optional server-side filters
 * and pagination (M16/M78).
 *
 * Pagination modes:
 *   Offset mode (default): pass `limit` + `offset` or the `page` convenience
 *   param (1-based; server computes offset = (page-1) * limit).
 *
 *   Keyset mode (M78 — active): pass `cursor` from a previous
 *   AuditEventPage.next_cursor instead of computing offset.  The server
 *   returns `next_cursor` as a non-null string when more rows exist.
 *   Eliminates insertion-drift across page reads.
 *
 * @param opts.resourceId   Filter by affected resource (e.g. task_id, node_id)
 * @param opts.actorId      Filter by actor identity
 * @param opts.action       Filter by AuditAction value
 * @param opts.actorType    Filter by actor type ("node"|"operator"|"user"|"system")
 * @param opts.resourceType Filter by resource type ("task"|"node")
 * @param opts.fromDt       ISO 8601 lower bound on occurred_at (inclusive)
 * @param opts.toDt         ISO 8601 upper bound on occurred_at (inclusive)
 * @param opts.limit        Max events per page (default: 50, max: 200)
 * @param opts.offset       Rows to skip — offset mode only (default: 0)
 * @param opts.page         1-based page number — offset mode only (M77); takes
 *                          precedence over `offset`; cannot be combined with `cursor`
 * @param opts.cursor       Opaque keyset cursor from AuditEventPage.next_cursor (M78).
 *                          When provided, keyset mode runs; `offset` is ignored.
 *                          Cannot be combined with `page` (server returns HTTP 400).
 * @param opts.sessionToken Operator session JWT from POST /operator/login
 * @throws on network error, 401, or non-2xx response
 */
export async function fetchAuditEvents(opts?: {
  resourceId?: string;
  actorId?: string;
  action?: string;
  actorType?: string;
  resourceType?: string;
  fromDt?: string;
  toDt?: string;
  limit?: number;
  offset?: number;
  /** 1-based page number convenience param (M77). Cannot combine with cursor. */
  page?: number;
  /** Keyset cursor from AuditEventPage.next_cursor (M78 — active). */
  cursor?: string;
  sessionToken?: string;
}): Promise<AuditEventPage> {
  const params = new URLSearchParams();
  if (opts?.resourceId) params.set("resource_id", opts.resourceId);
  if (opts?.actorId) params.set("actor_id", opts.actorId);
  if (opts?.action) params.set("action", opts.action);
  if (opts?.actorType) params.set("actor_type", opts.actorType);
  if (opts?.resourceType) params.set("resource_type", opts.resourceType);
  if (opts?.fromDt) params.set("from_dt", opts.fromDt);
  if (opts?.toDt) params.set("to_dt", opts.toDt);
  if (opts?.limit) params.set("limit", String(opts.limit));
  // cursor and page are mutually exclusive (M77 guardrail); caller is responsible.
  if (opts?.cursor) {
    params.set("cursor", opts.cursor);
    // offset is ignored in keyset mode — do not send it to avoid confusion
  } else {
    if (opts?.page != null) params.set("page", String(opts.page));
    else if (opts?.offset) params.set("offset", String(opts.offset));
  }

  const qs = params.size > 0 ? `?${params.toString()}` : "";
  const headers: Record<string, string> = {};
  if (opts?.sessionToken) headers["Authorization"] = `Bearer ${opts.sessionToken}`;

  const res = await fetch(`${API_URL}/audit/events${qs}`, {
    headers,
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch audit events (HTTP ${res.status})`);
  }

  // M30/M78: AuditEventPage { events, total, limit, offset, next_cursor }
  // next_cursor is non-null in keyset mode when more rows exist.
  return res.json() as Promise<AuditEventPage>;
}

// ── Health ────────────────────────────────────────────────────────────────────

/**
 * Fetch the control plane health status.
 * Used to show API connectivity in the dashboard.
 *
 * @returns true if the API responded with status "ok"
 */
export async function checkApiHealth(): Promise<boolean> {
  try {
    const res = await fetch(`${API_URL}/health`, {
      next: { revalidate: 15 },
    });
    if (!res.ok) return false;
    const data = await res.json() as { status: string };
    return data.status === "ok";
  } catch {
    return false;
  }
}

// ── Organization queries ────────────────────────────────────────────────────

export async function fetchOrgs(sessionToken: string): Promise<Organization[]> {
  const res = await fetch(`${API_URL}/orgs`, {
    headers: { Authorization: `Bearer ${sessionToken}` },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Failed to fetch orgs (HTTP ${res.status})`);
  return res.json() as Promise<Organization[]>;
}

export async function fetchOrgMembers(orgId: string, sessionToken: string): Promise<OrgMembership[]> {
  const res = await fetch(`${API_URL}/orgs/${orgId}/members`, {
    headers: { Authorization: `Bearer ${sessionToken}` },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Failed to fetch members (HTTP ${res.status})`);
  return res.json() as Promise<OrgMembership[]>;
}

export async function createInvite(
  orgId: string,
  role: string,
  expiresHours: number,
  sessionToken: string,
): Promise<InviteResponse> {
  const res = await fetch(`${API_URL}/orgs/${orgId}/invites`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({ role, expires_hours: expiresHours }),
    cache: "no-store",
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({ detail: res.statusText })) as { detail?: string };
    throw new Error(data.detail ?? `Failed to create invite (HTTP ${res.status})`);
  }
  return res.json() as Promise<InviteResponse>;
}

export async function acceptInvite(
  inviteToken: string,
  operatorId: string,
  sessionToken: string,
): Promise<OrgMembership> {
  const res = await fetch(`${API_URL}/orgs/invites/accept`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({ invite_token: inviteToken, operator_id: operatorId }),
    cache: "no-store",
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({ detail: res.statusText })) as { detail?: string };
    throw new Error(data.detail ?? `Failed to accept invite (HTTP ${res.status})`);
  }
  return res.json() as Promise<OrgMembership>;
}

export async function fetchPendingApprovalCount(sessionToken?: string): Promise<number> {
  try {
    const headers: Record<string, string> = {};
    if (sessionToken) headers["Authorization"] = `Bearer ${sessionToken}`;
    const res = await fetch(`${API_URL}/tasks/pending-approval`, {
      headers,
      cache: "no-store",
    });
    if (!res.ok) return 0;
    const tasks = await res.json() as Task[];
    return tasks.length;
  } catch {
    return 0;
  }
}
