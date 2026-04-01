# AgentLink — Localhost Validation Checklist

Manual test checklist for validating the MVP at `http://localhost:3000`.

## Prerequisites

```bash
# Start Postgres
docker compose -f docker-compose.dev.yml up -d postgres

# Apply migrations and seed demo data
cd apps/api
alembic upgrade head
python scripts/seed_demo.py --reset

# Start API (demo mode: unauthenticated reads allowed)
# Ensure your .env has: REQUIRE_AUTH_FOR_READS=false
uvicorn main:app --reload --host 0.0.0.0 --port 8000

# Start web dashboard (from repo root)
pnpm --filter @agentlink/web dev
```

## Demo Credentials

| Operator ID | Role | API Key |
|---|---|---|
| `demo` | owner | `dev-operator-key-change-in-production` |
| `alice` | admin | `dev-operator-key-change-in-production` |
| `bob` | operator | `dev-operator-key-change-in-production` |

All operators share the same API key for dev/demo. Roles are assigned via org memberships.

---

## Authentication

- [ ] Navigate to `/operator/login`
- [ ] Log in as `demo` with API key `dev-operator-key-change-in-production`
- [ ] Verify the page shows `Logged in as demo in default (owner)`
- [ ] After redirect, verify the approvals page loads
- [ ] Log out via the logout button
- [ ] Verify you are redirected back to the login form

## Dashboard (`/`)

- [ ] Page loads without errors
- [ ] API health indicator shows green "Control plane API is reachable"
- [ ] Enrolled Nodes count matches seeded data (3 nodes)
- [ ] Online count matches nodes with status=online (2)
- [ ] Active Tasks count is reasonable
- [ ] Total Tasks count matches seeded data (10)
- [ ] Pending Approvals count shows the actual pending count
- [ ] Navigation links work: Nodes, Tasks, Submit Task, Approvals, Audit Log, Operator Login
- [ ] No "Phase" labels visible in navigation

## Nodes (`/nodes`)

- [ ] Page loads with seeded nodes
- [ ] Status dots: green for online, gray for offline
- [ ] Node detail page loads when clicking a node name
- [ ] Node capabilities section renders
- [ ] Agent list renders for nodes with agents

## Tasks (`/tasks`)

- [ ] Page loads with seeded tasks
- [ ] Status badges are colored and meaningful
- [ ] Clicking a task opens the detail page
- [ ] Task detail shows: status, requester, timeline, payload, artifacts

## Submit Task (`/tasks/new`)

- [ ] Form loads with task type autocomplete suggestions
- [ ] Online nodes appear in the target node dropdown
- [ ] Priority slider shows labels (Low/Normal/High/Critical)
- [ ] Submitting a valid task redirects to the task detail page
- [ ] The created task appears in the tasks list

## Approvals (`/approvals`)

- [ ] Log in first at `/operator/login`
- [ ] Pending approval tasks are listed
- [ ] Approve button works (task moves to pending)
- [ ] Reject button works (task moves to failed)
- [ ] Audit log shows the approval/rejection event

## Audit Log (`/audit`)

- [ ] Log in first at `/operator/login`
- [ ] Page loads with seeded audit events
- [ ] Filters work (action, actor_type, resource_type)
- [ ] Pagination works
- [ ] Events from org management actions appear (org_created, member_added, etc.)

## RBAC Behavior (API-assisted)

These flows are best tested via the API. Use curl or the API docs at `http://localhost:8000/docs`.

### Owner (demo)
```bash
# Login as owner
curl -X POST http://localhost:8000/operator/login \
  -H "Content-Type: application/json" \
  -d '{"operator_id":"demo","api_key":"dev-operator-key-change-in-production"}'
# Save the token from the response

# Create an invite (admin+ required - owner can do this)
curl -X POST http://localhost:8000/orgs/default/invites \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"role":"viewer","expires_hours":24}'
```

### Operator (bob)
```bash
# Login as operator
curl -X POST http://localhost:8000/operator/login \
  -H "Content-Type: application/json" \
  -d '{"operator_id":"bob","api_key":"dev-operator-key-change-in-production"}'

# Verify invite creation is blocked (403)
curl -X POST http://localhost:8000/orgs/default/invites \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"role":"viewer","expires_hours":24}'
# Expected: 403 Forbidden
```

## Invite Flow (API-assisted)

```bash
# 1. Login as admin (alice)
curl -X POST http://localhost:8000/operator/login \
  -H "Content-Type: application/json" \
  -d '{"operator_id":"alice","api_key":"dev-operator-key-change-in-production"}'

# 2. Create invite
curl -X POST http://localhost:8000/orgs/default/invites \
  -H "Authorization: Bearer <ALICE_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"role":"operator","expires_hours":24}'
# Save the invite_token from response

# 3. Login as new user
curl -X POST http://localhost:8000/operator/login \
  -H "Content-Type: application/json" \
  -d '{"operator_id":"eve","api_key":"dev-operator-key-change-in-production"}'

# 4. Accept invite
curl -X POST http://localhost:8000/orgs/invites/accept \
  -H "Authorization: Bearer <EVE_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"invite_token":"<INVITE_TOKEN>","operator_id":"eve"}'
# Expected: 201 with membership details

# 5. Verify membership
curl http://localhost:8000/orgs/default/members \
  -H "Authorization: Bearer <EVE_TOKEN>"
# Expected: eve appears in member list
```

## Trust-Link Flow (API-assisted)

```bash
# Login as admin
# ... (use alice's token from above)

# Create trust link
curl -X POST http://localhost:8000/orgs/default/trust-links \
  -H "Authorization: Bearer <ALICE_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"node_a_id":"node-alpha-001","node_b_id":"node-beta-001"}'
# Expected: 201

# Self-link prevention
curl -X POST http://localhost:8000/orgs/default/trust-links \
  -H "Authorization: Bearer <ALICE_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"node_a_id":"node-alpha-001","node_b_id":"node-alpha-001"}'
# Expected: 400

# List trust links
curl http://localhost:8000/orgs/default/trust-links \
  -H "Authorization: Bearer <ALICE_TOKEN>"
```

## Org Isolation (API-assisted)

```bash
# Login as new user and create separate org
curl -X POST http://localhost:8000/operator/login \
  -H "Content-Type: application/json" \
  -d '{"operator_id":"mallory","api_key":"dev-operator-key-change-in-production"}'

curl -X POST http://localhost:8000/orgs \
  -H "Authorization: Bearer <MALLORY_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"name":"Evil Corp","slug":"evil-corp"}'

# Verify mallory cannot access default org
curl http://localhost:8000/orgs/default/members \
  -H "Authorization: Bearer <MALLORY_TOKEN>"
# Expected: 403
```

## Browser Quality

- [ ] No JavaScript console errors on any page
- [ ] No dead navigation links
- [ ] No broken form submissions
- [ ] No "Phase N" labels visible in the UI
- [ ] Empty states show helpful guidance (e.g., "No nodes enrolled yet" with instructions)
