# AgentLink — Local End-to-End Demo

This guide walks you through starting the full local stack, loading demo data, and exercising the UI end-to-end on Windows.

---

## Prerequisites

| Requirement | Version | Check |
| ----------- | ------- | ----- |
| Docker Desktop | Latest | `docker --version` |
| Node.js | >= 20 | `node --version` |
| pnpm | >= 9 | `pnpm --version` |
| Python | >= 3.11 | `python --version` |

All Python dependencies must be installed before the first run:

```powershell
cd apps\api
pip install -r requirements.txt
```

All JS/TS dependencies:

```powershell
pnpm install
```

---

## Quick start (Windows PowerShell)

### Step 1 — Start Postgres, apply migrations, seed demo data

```powershell
.\scripts\dev-up.ps1 -Seed
```

This script:

1. Starts the `postgres` container via `docker-compose.dev.yml`
2. Waits for Postgres to become ready
3. Runs `alembic upgrade head` to apply all migrations
4. Runs the demo seed script to populate realistic data

To reset and re-seed (clears existing data first):

```powershell
.\scripts\dev-up.ps1 -SeedReset
```

---

### Step 2 — Start the API (Terminal 1)

```powershell
cd apps\api
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

Verify it is running:

```powershell
curl http://localhost:8000/health
```

Expected: `{"status":"ok"}`

---

### Step 3 — Start the web UI (Terminal 2)

```powershell
cd apps\web
pnpm dev
```

The UI is available at **<http://localhost:3000>**

---

### Step 4 — (Optional) Start the node daemon (Terminal 3)

```powershell
cd apps\node
pnpm dev
```

This starts a real local node that enrolls with the API and begins heartbeating. It will appear in the nodes list alongside the seeded demo nodes.

---

## Operator login credentials

| Field | Value |
| ----- | ----- |
| operator_id | `demo` |
| api_key | `dev-operator-key-change-in-production` |

These are the default dev values from `apps/api/app/settings.py`. No `.env` changes needed.

Navigate to: **<http://localhost:3000/operator/login>**

---

## What gets seeded

Running the seed script (`.\scripts\dev-up.ps1 -Seed`) inserts the following demo data:

### Nodes (3)

| Node ID | Name | Status |
| ------- | ---- | ------ |
| `node-alpha-001` | Alpha Workstation | online |
| `node-beta-001` | Beta Server | online |
| `node-gamma-001` | Gamma Device | offline |

### Agents (5)

| Agent | Node | Capabilities |
| ----- | ---- | ------------ |
| Research Agent | alpha | browser_research, web_search |
| Code Runner | alpha | execute_code, shell_tooling |
| Data Processor | beta | sql_query, vector_search |
| File Processor | beta | file_artifact_processing |
| Legacy Agent | gamma | execute_code (unavailable) |

### Tasks (10)

| Task | Type | Status |
| ---- | ---- | ------ |
| task-001 | research | completed (has artifact) |
| task-002 | code_execution | completed (has artifact) |
| task-003 | data_query | failed (terminal, 3 attempts) |
| task-004 | research | executing |
| task-005 | code_execution | pending |
| task-006 | file_processing | pending_approval |
| task-007 | shell_exec | denied (operator rejected) |
| task-008 | code_execution | cancelled |
| task-009 | research | pending (retry_after set, transient failure backoff) |
| task-010 | data_query | pending (target node is offline) |

### Artifacts (2)

- `artifact-001` — text research report (inline, for task-001)
- `artifact-002` — JSON validation results (inline, for task-002)

### Audit events (10)

Covers: node enrollments, agent discovery, task created/completed/failed/denied/cancelled, artifact created, operator login.

---

## Step-by-step UI walkthrough

### 1. Log in

1. Open **<http://localhost:3000/operator/login>**
2. Enter `operator_id: demo` and `api_key: dev-operator-key-change-in-production`
3. Click **Sign in**
4. You are redirected to the approvals queue or dashboard

### 2. Explore the dashboard

- **<http://localhost:3000>** — Shows enrolled node count, online nodes, active/total tasks, approvals waiting
- Stats are live-fetched from the API

### 3. Inspect nodes

- **<http://localhost:3000/nodes>** — Lists all 3 demo nodes with status
- Click **Alpha Workstation** — see queue health, agents, recent tasks, live activity
- Click **Gamma Device** — see offline node with no recent heartbeat

### 4. Review the task queue

- **<http://localhost:3000/tasks>** — Full task list with filters
- Filter by **status: pending_approval** — task-006 appears
- Filter by **status: failed** — task-003 appears
- Filter by **status: executing** — task-004 appears
- Click any task row to open the task detail page

### 5. Inspect a completed task and its artifact

1. Go to **<http://localhost:3000/tasks/task-001>**
2. See the research task detail: status, routing, payload
3. Scroll to the artifact section — the research report text is rendered inline
4. Go to **<http://localhost:3000/tasks/task-002>**
5. See the JSON validation results artifact

### 6. Approve a pending task

1. Go to **<http://localhost:3000/approvals>** (or filter tasks to `pending_approval`)
2. task-006 (file_processing) is waiting for approval
3. Click **Approve** or **Reject**
4. Refresh — the task moves to `pending` (approved) or `denied` (rejected)
5. The audit log records the operator action

### 7. Create a new task

1. Go to **<http://localhost:3000/tasks/new>**
2. Fill in:
   - Task Type: `research`
   - Instruction: `Summarise the key design principles of local-first software.`
   - Target Node ID: `node-alpha-001` (optional — leave blank for automatic routing)
   - Priority: `5`
3. Click **Create Task**
4. You are redirected to the new task detail page
5. The task appears in the task list with status `pending`

### 8. Watch task lifecycle

With the node daemon running (`cd apps\node && pnpm dev`):

- The node daemon polls for pending tasks
- It will claim the new task (status → `executing`)
- After a simulated delay, it can submit a result (if an adapter is configured)

Without the node daemon, the task stays `pending` — you can observe the routing decision and policy gate in the task detail page.

### 9. Review the audit log

- **<http://localhost:3000/audit>** — Full audit trail
- Events are paginated with keyset cursor support
- Filter by resource_id, actor, or action
- The demo seed includes 10 pre-seeded events plus any you trigger

---

## Running seed manually

If you want to re-seed without restarting Postgres:

```powershell
# Append new data (safe if IDs don't conflict)
cd apps\api
python scripts/seed_demo.py

# Reset all data and re-seed from scratch
python scripts/seed_demo.py --reset
```

Via Makefile (Linux/macOS):

```bash
make api-seed-demo
```

---

## Useful API endpoints for manual testing

```powershell
# Health
curl http://localhost:8000/health

# Operator login (returns token)
curl -X POST http://localhost:8000/operator/login `
  -H "Content-Type: application/json" `
  -d '{"operator_id":"demo","api_key":"dev-operator-key-change-in-production"}'

# List nodes
curl http://localhost:8000/nodes

# List tasks
curl http://localhost:8000/tasks

# Get task detail
curl http://localhost:8000/tasks/task-001

# Get artifact payload
curl http://localhost:8000/artifacts/artifact-001/payload

# Audit events
curl http://localhost:8000/audit/events
```

---

## Smoke test checklist

Manual checklist to verify the demo is working end-to-end:

- [ ] `http://localhost:8000/health` returns `{"status":"ok"}`
- [ ] Login succeeds at `/operator/login` with the demo credentials
- [ ] Dashboard shows 3 enrolled nodes and task counts
- [ ] Nodes list shows Alpha (online), Beta (online), Gamma (offline)
- [ ] Node detail page for alpha shows queue health and agent list
- [ ] Tasks list shows 10 tasks in various states
- [ ] Completed task (task-001) shows the research report artifact
- [ ] Completed task (task-002) shows the JSON validation artifact
- [ ] Approvals page shows task-006 waiting for approval
- [ ] Approving task-006 moves it to `pending` and records an audit event
- [ ] Creating a new task via `/tasks/new` succeeds and redirects to the task detail
- [ ] Audit log shows seeded events and any events triggered during the session

---

## Troubleshooting

### "could not connect to server" from API

Postgres may not be running:

```powershell
docker ps | Select-String "agentlink-postgres"
# If not running:
docker compose -f docker-compose.dev.yml up -d postgres
```

### Migrations fail

Run from the `apps/api` directory:

```powershell
cd apps\api
alembic upgrade head
```

If you see "target database is not up to date", try:

```powershell
alembic stamp head  # mark current state as baseline (only if schema is already correct)
alembic upgrade head
```

### Seed script fails with "relation does not exist"

Migrations have not been applied. Run `alembic upgrade head` first.

### Seed script fails with "duplicate key"

Data from a previous seed run exists. Use `--reset` to clear first:

```powershell
python scripts/seed_demo.py --reset
```

### Web UI shows "API unreachable"

Confirm the API is running at port 8000:

```powershell
curl http://localhost:8000/health
```

Check that `NEXT_PUBLIC_API_URL` is set correctly (default is `http://localhost:8000` — no `.env` needed for local dev).

### Node daemon fails to connect

Confirm `NODE_CONTROL_PLANE_URL` is `http://localhost:8000` (the default in settings). The node will retry enrollment automatically.
