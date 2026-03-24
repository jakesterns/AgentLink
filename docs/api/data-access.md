# AgentLink API — Data Access Patterns

> Covers: task list, audit event, node activity recent-snapshot, and queue-health query paths (M30–M72)

---

## Task List Queries

`GET /tasks` calls `TaskRepository.list_tasks_page()`, which issues two
queries per request — a `COUNT(*)` and a paginated `SELECT` — both applying
the same `_apply_task_filters()` predicate set.

### Query shape

```sql
-- 1. Count (for TaskPage.total and pagination nav)
SELECT COUNT(*)
FROM   tasks
WHERE  target_node_id     = :node_id            -- optional (alias: node_id)
  AND  status             = :status             -- optional
  AND  task_type          = :task_type          -- optional
  AND  retry_origin       = :retry_origin       -- optional
  AND  last_failure_class = :failure_class      -- optional
  AND  requester_user_id  = :requester_user_id  -- optional
  AND  requester_node_id  = :requester_node_id  -- optional

-- 2. Page (for TaskPage.tasks)
SELECT *
FROM   tasks
WHERE  <same predicates as above>
ORDER  BY created_at DESC
LIMIT  :limit           -- default 50, max 200
OFFSET :offset;         -- default 0
```

### Filter semantics

All filters are exact-match equality conditions AND-composed.  Omitting a
filter returns all rows for that dimension — there is no implicit default
filter.  Range queries, `LIKE`, and `OR` are not supported in this path.

| Parameter | Column | Notes |
| --- | --- | --- |
| `target_node_id` | `target_node_id` | Node assigned to execute the task |
| `node_id` | `target_node_id` | Legacy alias; `target_node_id` takes precedence |
| `task_status` | `status` | TaskStatus enum value string |
| `task_type` | `task_type` | Case-sensitive exact match |
| `retry_origin` | `retry_origin` | `"automatic"` or `"manual"` |
| `failure_class` | `last_failure_class` | `"transient"` or `"terminal"` |
| `requester_user_id` | `requester_user_id` | User who submitted the task |
| `requester_node_id` | `requester_node_id` | Node that originated the request |

### Ordering and pagination

Results are `ORDER BY created_at DESC` (newest first).  There is no secondary
sort key — the task list is offset-paginated so a stable primary sort is
sufficient for consistent page navigation.

`TaskPage.total` reflects the filtered count before `LIMIT`/`OFFSET`, not
just the current page size.  The web `/tasks` UI uses it for "Showing X of Y
total" and page-count indicators.

### Recommended indexes

High-value access patterns and their supporting indexes:

```sql
-- Unfiltered list / default view
CREATE INDEX ix_tasks_created_at
    ON tasks (created_at DESC);

-- By target node (node detail "View all targeting" link)
CREATE INDEX ix_tasks_target_node_created
    ON tasks (target_node_id, created_at DESC);

-- By requester node (node detail "View all requested by" link)
CREATE INDEX ix_tasks_requester_node_created
    ON tasks (requester_node_id, created_at DESC);

-- By status (queue-slice navigation: failed, pending, etc.)
CREATE INDEX ix_tasks_status_created
    ON tasks (status, created_at DESC);

-- By requester user (operator-scoped views)
CREATE INDEX ix_tasks_requester_user_created
    ON tasks (requester_user_id, created_at DESC);

-- Composite: target node + status (targeted work in a specific state)
CREATE INDEX ix_tasks_target_status_created
    ON tasks (target_node_id, status, created_at DESC);
```

> **Deployment note**: these indexes are not created automatically.  Add them
> as part of the production schema migration when task volume warrants it.
> For low-volume development the existing table scan is acceptable.

---

## Audit Event Queries

`GET /audit` calls `AuditRepository.list_events_page()`, which issues two
queries per request — a `COUNT(*)` and a paginated `SELECT` — both applying
the same `_apply_audit_filters()` predicate set.

### Audit query shape

```sql
-- 1. Count (for AuditEventPage.total)
SELECT COUNT(*)
FROM   audit_events
WHERE  resource_id    = :resource_id    -- optional
  AND  actor_id       = :actor_id       -- optional
  AND  action         = :action         -- optional
  AND  actor_type     = :actor_type     -- optional
  AND  resource_type  = :resource_type  -- optional
  AND  occurred_at   >= :from_dt        -- optional (inclusive lower bound)
  AND  occurred_at   <= :to_dt          -- optional (inclusive upper bound)

-- 2. Page (for AuditEventPage.events)
SELECT *
FROM   audit_events
WHERE  <same predicates as above>
ORDER  BY occurred_at DESC, event_id DESC   -- tie-break added M73
LIMIT  :limit
OFFSET :offset;
```

### Audit filter semantics

Equality filters are exact-match AND-composed; `from_dt`/`to_dt` use `>=`/`<=`.
Omitting a filter broadens the result set for that dimension.

| Parameter | Column | Notes |
| --- | --- | --- |
| `resource_id` | `resource_id` | Any resource identifier: `task_id`, `node_id`, `agent_id` |
| `actor_id` | `actor_id` | Operator session user, node ID, or `"system"` |
| `action` | `action` | AuditAction enum value (e.g. `task_accepted`, `policy_denied`) |
| `actor_type` | `actor_type` | `"node"`, `"operator"`, `"user"`, `"system"` |
| `resource_type` | `resource_type` | `"task"`, `"node"`, `"agent"` (M28 validated) |
| `from_dt` | `occurred_at` | ISO 8601 UTC lower bound (inclusive) |
| `to_dt` | `occurred_at` | ISO 8601 UTC upper bound (inclusive) |

### Why the count/page split matters

Audit events are immutable after insertion — `occurred_at` is written once and
never updated.  This makes the `COUNT(*)` cheap for time-bounded filters (the
planner can use an index range scan).  The envelope pattern (`events`, `total`,
`limit`, `offset`) is intentionally identical to `TaskPage` so the web UI can
reuse the same pagination component.

`AuditEventPage.total` reflects the count with all active filters applied —
not a global row count.  The web `/audit` page uses it for "Showing X of Y
total" display and page navigation.

### Audit ordering

Results are `ORDER BY occurred_at DESC, event_id DESC` — most recent first with
a deterministic tie-break on `event_id` for events that share the same timestamp
(M73).

The secondary `event_id DESC` sort is **not cosmetic** — it is required for
stable pagination when multiple events share an identical `occurred_at` value.
Without a tie-break the DB planner may return different row orderings on
repeated reads at a page boundary, causing events to be skipped or duplicated
across pages.

`event_id` is an immutable UUID written at insert time, making it a reliable
and cheap secondary key.  Audit events are immutable, so the combined ordering
is stable across repeated requests for the same filter set.

#### What M73 fixed

Equal-timestamp nondeterminism — rows with identical `occurred_at` values are
now sorted by `event_id DESC` so the same bounded window is selected on every
repeated read, eliminating spurious row swaps at page boundaries.

#### Remaining limitation — offset-pagination insertion drift (M74)

The deterministic ordering (M73) removes nondeterminism for rows that already
exist at query time, but **does not prevent page drift** when new audit events
are inserted between two successive page reads.

Consider: a caller reads page 1 (`LIMIT 50 OFFSET 0`) and then page 2
(`LIMIT 50 OFFSET 50`).  If N new events are inserted between those two
requests, the OFFSET window shifts forward by N rows — the caller may see N
events twice (appearing on both page 1 and page 2) or miss N events entirely.

This is an inherent property of offset pagination against an append-only table
under live write load.

**Mitigation for callers**: apply `from_dt`/`to_dt` filters to anchor the result
set to a closed time window before starting a multi-page read.  Once the window
is fixed, no new rows can enter the filter and insertion drift is eliminated.

#### Keyset-readiness note (M74)

A future keyset (cursor-based) pagination implementation would replace the
`OFFSET` clause with a compound `WHERE` predicate on the sort tuple:

```sql
-- Keyset: fetch the next page after a known cursor position
WHERE  (occurred_at < :last_occurred_at)
    OR (occurred_at = :last_occurred_at AND event_id < :last_event_id)
ORDER  BY occurred_at DESC, event_id DESC
LIMIT  :limit;
```

This eliminates insertion drift entirely: the predicate anchors to a specific
position in the ordering rather than a numeric row count.

Any keyset migration **must preserve** the `(occurred_at DESC, event_id DESC)`
ordering contract so that the visible page order is unchanged for existing
callers.  Both fields are immutable after insertion, which is the prerequisite
for a stable cursor — a row's position in the ordering never changes once it is
written.

#### Keyset pagination (M78 — active)

Keyset mode is active as of M78.  When `cursor` is present and non-empty the
server runs keyset mode; when absent, offset mode is unchanged.

##### Response envelope

`AuditEventPage` includes `next_cursor` (M75/M78):

```json
{
  "events": [...],
  "total": 847,
  "limit": 50,
  "offset": 0,
  "next_cursor": "eyJvY2N1cnJlZF9hdCI6Ii4uLiIsImV2ZW50X2lkIjoiLi4uIn0"
}
```

`next_cursor` is non-null in keyset mode when more rows exist past the current
page.  It is `null` when: the current page is the last page, or offset mode was
used.  The value is an opaque base64-JSON string encoding the sort position of
the **last event on the page**: `{ "occurred_at": "...", "event_id": "..." }`.

##### How keyset mode works

Pass the previous response's `next_cursor` as the `cursor` query parameter:

```text
GET /audit/events?cursor=<next_cursor>&limit=50
```

The server decodes the cursor into `(last_occurred_at, last_event_id)` and
applies the compound keyset predicate:

```sql
WHERE occurred_at < :last_occurred_at
   OR (occurred_at = :last_occurred_at AND event_id < :last_event_id)
ORDER BY occurred_at DESC, event_id DESC
LIMIT :limit + 1   -- extra row to detect hasMore without a second COUNT
```

`limit + 1` rows are fetched; if more than `limit` are returned the extra row
is trimmed and `next_cursor` is computed from the last included row.

The `total` field continues to reflect the full filtered count (no cursor
predicate), so "N of M total events" display still works unchanged.

`offset` is ignored in keyset mode.  In the response `offset` is always `0`.

##### Insertion drift eliminated (M78)

Unlike OFFSET pagination (which can drift when new events arrive between page
reads), the keyset WHERE predicate anchors to a specific sort position.  New
events inserted after the cursor position do not shift later pages.

##### Mode coexistence rule (M76/M77/M78 — enforced at the router)

| Request params | Mode | Behaviour |
| --- | --- | --- |
| no `cursor`, no `page` | offset | raw `offset` honoured |
| `page=N` (no `cursor`) | offset | offset = `(N-1) * limit` |
| `cursor` (no `page`) | **keyset** | cursor predicate used; `offset` ignored |
| `cursor` + `page` | — | **HTTP 400** — mixed-mode conflict |

`page_size` / `limit` are compatible with all accepted combinations.
Empty or whitespace `cursor` is normalised to absent (offset mode).
An invalid (undecoded) cursor returns HTTP 400.

### Audit recommended indexes

```sql
-- Unfiltered / time-range queries (most common audit view)
CREATE INDEX ix_audit_occurred_at
    ON audit_events (occurred_at DESC);

-- By resource (task/node/agent audit trail — most high-value operational query)
CREATE INDEX ix_audit_resource_occurred
    ON audit_events (resource_id, occurred_at DESC);

-- By actor (operator accountability / session audit)
CREATE INDEX ix_audit_actor_occurred
    ON audit_events (actor_id, occurred_at DESC);

-- By resource type (broad resource-class filtering)
CREATE INDEX ix_audit_resource_type_occurred
    ON audit_events (resource_type, occurred_at DESC);

-- By action + resource type (e.g. all policy_denied events for tasks)
CREATE INDEX ix_audit_action_resource_type_occurred
    ON audit_events (action, resource_type, occurred_at DESC);
```

> **Deployment note**: these indexes are not created automatically.  The
> `ix_audit_resource_occurred` index is the highest-value single addition for
> production deployments where the audit trail is queried per task or node.

---

## Node Activity Recent-Snapshot Queries

`GET /nodes/{id}/activity` calls `TaskRepository._recent_tasks()` twice per
request — once for the **targeted** direction (`target_node_id = :node_id`)
and once for the **requested** direction (`requester_node_id = :node_id`).

### Node activity query shape

```sql
SELECT task_id, task_type, status, requester_user_id, target_node_id, created_at
FROM   tasks
WHERE  target_node_id = :node_id          -- or requester_node_id = :node_id
ORDER  BY created_at DESC, task_id DESC
LIMIT  :snapshot_limit;                   -- default 5, operator-configurable
```

### Column projection

Only the 6 columns consumed by `NodeActivityRecentTask` (the compact snapshot
DTO) are selected.  Omitted columns include `payload`, `artifacts`, `error`,
`policy_decision`, and `budget_hints` — all stored as JSON blobs that can
reach several KB per task for rich outputs.  Loading them for a 5-row display
query is wasteful and slows response time under write-heavy load.

### Ordering — deterministic newest-first (load-bearing)

| Sort key | Direction | Purpose |
| --- | --- | --- |
| `created_at` | `DESC` | Newest tasks first — matches the display order operators see on `/nodes/[id]` |
| `task_id` | `DESC` | Deterministic tie-break for tasks that share the same `created_at` timestamp |

The secondary `task_id DESC` sort is **not cosmetic** — it is required for
client diff stability.  The node activity diff layer (`nodeActivityDiff.ts`,
`areSnapshotRowsEquivalent`) treats snapshot order as semantically meaningful:
tasks are compared position-by-position.  When two or more tasks share the
same `created_at` and the total matching tasks exceeds `snapshot_limit`, an
unstable secondary sort returns a different bounded window on repeated queries.
This causes `areSnapshotRowsEquivalent()` to return `false` on unchanged data,
triggering spurious "new" / "updated" highlights on every poll cycle.

> **Invariant**: changing or removing either sort key breaks M59–M67 diff
> stability and will cause false-positive change markers on `/nodes/[id]`.

### Node activity recommended indexes

At moderate task volume (thousands of tasks per node) these queries benefit
from composite indexes that allow the DB planner to satisfy filter + sort +
projection via a single index range scan with early stop at `LIMIT n`:

```sql
-- Targeted snapshot (target_node_id direction)
CREATE INDEX ix_tasks_target_activity
    ON tasks (target_node_id, created_at DESC, task_id DESC)
    INCLUDE (task_type, status, requester_user_id);

-- Requested snapshot (requester_node_id direction)
CREATE INDEX ix_tasks_requester_activity
    ON tasks (requester_node_id, created_at DESC, task_id DESC)
    INCLUDE (task_type, status, target_node_id);
```

`INCLUDE` (PostgreSQL 11+ / covering index) avoids a heap fetch for the
projected data columns.  For SQLite the equivalent is a full covering index
with all projected columns in the index definition.

> **Deployment note**: these indexes are not created automatically by the
> application.  Add them as part of the production schema migration when task
> volume warrants it.  For low-volume development the existing table scan is
> acceptable.

---

## Node Queue-Health Aggregation Queries

`GET /nodes/{id}/health` and the health section of `GET /nodes/{id}/activity`
call `TaskRepository._raw_bucket_counts()` twice per request — once per
direction.

### Query shape (simplified)

```sql
SELECT
    COUNT(*)                                          AS total,
    COUNT(CASE WHEN status = 'pending'
               AND retry_origin = 'automatic' THEN 1 END) AS ar_auto,
    COUNT(CASE WHEN status = 'pending'
               AND retry_origin = 'manual'    THEN 1 END) AS ar_manual,
    COUNT(CASE WHEN status = 'failed'         THEN 1 END) AS failed,
    COUNT(CASE WHEN status = 'denied'         THEN 1 END) AS denied,
    COUNT(CASE WHEN status = 'completed'      THEN 1 END) AS completed,
    COUNT(CASE WHEN status = 'cancelled'      THEN 1 END) AS cancelled
FROM tasks
WHERE target_node_id = :node_id;          -- or requester_node_id = :node_id
```

Active tasks are derived server-side:
`active = max(0, total − awaiting_retry − failed − completed − cancelled)`

### Queue health recommended indexes

```sql
-- Targeted health aggregation
CREATE INDEX ix_tasks_target_status
    ON tasks (target_node_id, status, retry_origin);

-- Requested health aggregation
CREATE INDEX ix_tasks_requester_status
    ON tasks (requester_node_id, status, retry_origin);
```

Including `retry_origin` allows the planner to evaluate the `ar_auto` and
`ar_manual` CASE conditions from the index without a row fetch.

---

## Access pattern summary

| Endpoint | Query | Direction calls | Index hint |
| --- | --- | --- | --- |
| `GET /nodes/{id}/activity` (health) | `_raw_bucket_counts` | ×2 | `ix_tasks_target_status`, `ix_tasks_requester_status` |
| `GET /nodes/{id}/activity` (recent) | `_recent_tasks` | ×2 | `ix_tasks_target_activity`, `ix_tasks_requester_activity` |
| `GET /nodes/{id}/health` | `_raw_bucket_counts` | ×2 | `ix_tasks_target_status`, `ix_tasks_requester_status` |
