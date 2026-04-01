# AgentLink — Organizations and Workspaces

## Overview

Organizations are the multi-tenant scoping primitive in AgentLink. Every resource belongs to an organization, and all API queries are scoped by the operator's org membership.

## Data Model

### Organization

| Field | Type | Description |
|---|---|---|
| `org_id` | string | Unique identifier |
| `name` | string | Display name |
| `slug` | string | URL-safe identifier (unique) |
| `description` | string? | Optional description |
| `created_at` | datetime | Creation timestamp |

### Membership

| Field | Type | Description |
|---|---|---|
| `membership_id` | string | Unique identifier |
| `org_id` | string | Organization reference |
| `operator_id` | string | Operator identity |
| `role` | string | `owner` / `admin` / `operator` / `viewer` |

### Invite

| Field | Type | Description |
|---|---|---|
| `invite_id` | string | Unique identifier |
| `org_id` | string | Target organization |
| `invited_by` | string | Creating operator |
| `invite_token` | string | Cryptographically random token (shown once) |
| `role` | string | Role granted on acceptance |
| `status` | string | `pending` / `accepted` / `revoked` / `expired` |
| `expires_at` | datetime | Token expiry (1h to 30d) |

### Trust Link

| Field | Type | Description |
|---|---|---|
| `link_id` | string | Unique identifier |
| `org_id` | string | Organization scope |
| `node_a_id` | string | Source node |
| `node_b_id` | string | Target node |
| `status` | string | `active` / `revoked` |
| `created_by` | string | Creating operator |

## API Endpoints

### Organizations

- `GET /orgs` — List orgs the operator belongs to
- `POST /orgs` — Create a new org (creator becomes owner)
- `GET /orgs/{org_id}` — Get org details (members only)

### Members

- `GET /orgs/{org_id}/members` — List members (any member)
- `POST /orgs/{org_id}/members` — Add member (admin+)
- `PATCH /orgs/{org_id}/members/{operator_id}` — Update role (admin+)
- `DELETE /orgs/{org_id}/members/{operator_id}` — Remove member (admin+)

### Invites

- `POST /orgs/{org_id}/invites` — Create invite (admin+)
- `GET /orgs/{org_id}/invites` — List invites (admin+)
- `POST /orgs/{org_id}/invites/{invite_id}/revoke` — Revoke invite (admin+)
- `POST /orgs/invites/accept` — Accept invite (any authenticated operator)

### Trust Links

- `POST /orgs/{org_id}/trust-links` — Create trust link (admin+)
- `GET /orgs/{org_id}/trust-links` — List trust links (operator+)
- `POST /orgs/{org_id}/trust-links/{link_id}/revoke` — Revoke link (admin+)

## Invite Flow

1. An admin creates an invite: `POST /orgs/{org_id}/invites`
2. The response includes a one-time `invite_token`
3. Share the token out-of-band (email, chat, etc.)
4. The recipient logs in and accepts: `POST /orgs/invites/accept`
5. A new membership is created with the invite's role
6. All steps are recorded in the audit log

## Default Organization

- Created automatically on first operator login
- `org_id`: `default`, `slug`: `default`
- Ensures single-user deployments work without explicit org setup
- Existing operators are auto-enrolled as `owner`

## Backward Compatibility

- The `org_id` field on nodes, tasks, and audit events is nullable
- Existing data with `null` org_id continues to function
- New resources inherit `org_id` from the creating operator's context
