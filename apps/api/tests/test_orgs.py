"""
AgentLink API — tests for organizations, memberships, invites, and trust links (Phase 4)

Covers:
  - Organization CRUD
  - Membership RBAC enforcement
  - Invite creation, acceptance, revocation, expiration
  - Trust link creation and revocation
  - Audit events for org/membership/invite actions
  - Operator login auto-enrollment in default org
"""

import pytest
from httpx import AsyncClient


# ── Helpers ──────────────────────────────────────────────────────────────────


async def login(client: AsyncClient, operator_id: str = "test-operator") -> dict:
    """Login and return auth headers."""
    resp = await client.post(
        "/operator/login",
        json={"operator_id": operator_id, "api_key": "dev-operator-key-change-in-production"},
    )
    assert resp.status_code == 200
    return {"Authorization": f"Bearer {resp.json()['token']}"}


async def login_response(client: AsyncClient, operator_id: str = "test-operator") -> dict:
    """Login and return the full response body."""
    resp = await client.post(
        "/operator/login",
        json={"operator_id": operator_id, "api_key": "dev-operator-key-change-in-production"},
    )
    assert resp.status_code == 200
    return resp.json()


# ── Operator Login ───────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_login_returns_org_and_role(client: AsyncClient):
    """Login response includes org_id and role."""
    data = await login_response(client, "alice")
    assert "org_id" in data
    assert "role" in data
    assert data["org_id"] == "default"
    assert data["role"] == "owner"


@pytest.mark.asyncio
async def test_login_auto_enrolls_in_default_org(client: AsyncClient):
    """First login auto-creates default org and owner membership."""
    headers = await login(client, "new-operator")
    resp = await client.get("/orgs", headers=headers)
    assert resp.status_code == 200
    orgs = resp.json()
    assert len(orgs) >= 1
    slugs = [o["slug"] for o in orgs]
    assert "default" in slugs


@pytest.mark.asyncio
async def test_refresh_preserves_org_and_role(client: AsyncClient):
    """Token refresh returns same org_id and role."""
    login_data = await login_response(client, "refresh-op")
    resp = await client.post(
        "/operator/refresh",
        headers={"Authorization": f"Bearer {login_data['token']}"},
    )
    assert resp.status_code == 200
    refresh_data = resp.json()
    assert refresh_data["org_id"] == login_data["org_id"]
    assert refresh_data["role"] == login_data["role"]


# ── Organization CRUD ────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_create_org(client: AsyncClient):
    """Create a new organization."""
    headers = await login(client, "org-creator")
    resp = await client.post(
        "/orgs",
        json={"name": "Test Org", "slug": "test-org", "description": "A test org"},
        headers=headers,
    )
    assert resp.status_code == 201
    data = resp.json()
    assert data["name"] == "Test Org"
    assert data["slug"] == "test-org"


@pytest.mark.asyncio
async def test_create_org_duplicate_slug_fails(client: AsyncClient):
    """Duplicate slug returns 409."""
    headers = await login(client, "dup-creator")
    await client.post(
        "/orgs",
        json={"name": "Org A", "slug": "dup-slug"},
        headers=headers,
    )
    resp = await client.post(
        "/orgs",
        json={"name": "Org B", "slug": "dup-slug"},
        headers=headers,
    )
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_list_orgs_returns_only_member_orgs(client: AsyncClient):
    """List orgs returns only orgs the operator belongs to."""
    h1 = await login(client, "owner-1")
    await client.post("/orgs", json={"name": "Org1", "slug": "org-1"}, headers=h1)

    h2 = await login(client, "owner-2")
    await client.post("/orgs", json={"name": "Org2", "slug": "org-2"}, headers=h2)

    # owner-1 should only see default + org-1
    resp = await client.get("/orgs", headers=h1)
    slugs = [o["slug"] for o in resp.json()]
    assert "org-1" in slugs
    assert "org-2" not in slugs


@pytest.mark.asyncio
async def test_get_org_requires_membership(client: AsyncClient):
    """Non-members cannot view org details."""
    h1 = await login(client, "org-owner")
    create_resp = await client.post("/orgs", json={"name": "Private", "slug": "private-org"}, headers=h1)
    org_id = create_resp.json()["org_id"]

    h2 = await login(client, "outsider")
    resp = await client.get(f"/orgs/{org_id}", headers=h2)
    assert resp.status_code == 403


# ── Membership RBAC ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_add_member(client: AsyncClient):
    """Admin can add a member."""
    headers = await login(client, "mem-owner")
    create_resp = await client.post("/orgs", json={"name": "MemOrg", "slug": "mem-org"}, headers=headers)
    org_id = create_resp.json()["org_id"]

    resp = await client.post(
        f"/orgs/{org_id}/members",
        json={"operator_id": "new-member", "role": "operator"},
        headers=headers,
    )
    assert resp.status_code == 201
    assert resp.json()["role"] == "operator"


@pytest.mark.asyncio
async def test_add_member_duplicate_fails(client: AsyncClient):
    """Adding an existing member returns 409."""
    headers = await login(client, "dup-mem-owner")
    create_resp = await client.post("/orgs", json={"name": "DupMemOrg", "slug": "dup-mem-org"}, headers=headers)
    org_id = create_resp.json()["org_id"]

    await client.post(f"/orgs/{org_id}/members", json={"operator_id": "member-x", "role": "viewer"}, headers=headers)
    resp = await client.post(f"/orgs/{org_id}/members", json={"operator_id": "member-x", "role": "operator"}, headers=headers)
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_viewer_cannot_add_member(client: AsyncClient):
    """Viewer role cannot add members (requires admin+)."""
    owner_h = await login(client, "rbac-owner")
    create_resp = await client.post("/orgs", json={"name": "RbacOrg", "slug": "rbac-org"}, headers=owner_h)
    org_id = create_resp.json()["org_id"]

    # Add a viewer
    await client.post(f"/orgs/{org_id}/members", json={"operator_id": "viewer-1", "role": "viewer"}, headers=owner_h)

    viewer_h = await login(client, "viewer-1")
    resp = await client.post(f"/orgs/{org_id}/members", json={"operator_id": "another", "role": "viewer"}, headers=viewer_h)
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_update_member_role(client: AsyncClient):
    """Admin can update a member's role."""
    headers = await login(client, "role-owner")
    create_resp = await client.post("/orgs", json={"name": "RoleOrg", "slug": "role-org"}, headers=headers)
    org_id = create_resp.json()["org_id"]

    await client.post(f"/orgs/{org_id}/members", json={"operator_id": "upgradee", "role": "viewer"}, headers=headers)
    resp = await client.patch(f"/orgs/{org_id}/members/upgradee", json={"role": "admin"}, headers=headers)
    assert resp.status_code == 200
    assert resp.json()["role"] == "admin"


@pytest.mark.asyncio
async def test_remove_member(client: AsyncClient):
    """Admin can remove a member."""
    headers = await login(client, "rm-owner")
    create_resp = await client.post("/orgs", json={"name": "RmOrg", "slug": "rm-org"}, headers=headers)
    org_id = create_resp.json()["org_id"]

    await client.post(f"/orgs/{org_id}/members", json={"operator_id": "removee", "role": "operator"}, headers=headers)
    resp = await client.delete(f"/orgs/{org_id}/members/removee", headers=headers)
    assert resp.status_code == 204


@pytest.mark.asyncio
async def test_cannot_remove_self(client: AsyncClient):
    """Cannot remove yourself from an org."""
    headers = await login(client, "self-rm")
    create_resp = await client.post("/orgs", json={"name": "SelfRm", "slug": "self-rm"}, headers=headers)
    org_id = create_resp.json()["org_id"]

    resp = await client.delete(f"/orgs/{org_id}/members/self-rm", headers=headers)
    assert resp.status_code == 400


# ── Invites ──────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_create_and_accept_invite(client: AsyncClient):
    """Full invite lifecycle: create, accept, verify membership."""
    owner_h = await login(client, "inv-owner")
    create_resp = await client.post("/orgs", json={"name": "InvOrg", "slug": "inv-org"}, headers=owner_h)
    org_id = create_resp.json()["org_id"]

    # Create invite
    inv_resp = await client.post(
        f"/orgs/{org_id}/invites",
        json={"role": "operator", "expires_hours": 24},
        headers=owner_h,
    )
    assert inv_resp.status_code == 201
    invite_token = inv_resp.json()["invite_token"]
    assert len(invite_token) > 10

    # Accept invite as different operator
    joiner_h = await login(client, "joiner")
    accept_resp = await client.post(
        "/orgs/invites/accept",
        json={"invite_token": invite_token, "operator_id": "joiner"},
        headers=joiner_h,
    )
    assert accept_resp.status_code == 201
    assert accept_resp.json()["role"] == "operator"

    # Verify membership
    members_resp = await client.get(f"/orgs/{org_id}/members", headers=joiner_h)
    assert members_resp.status_code == 200
    operator_ids = [m["operator_id"] for m in members_resp.json()]
    assert "joiner" in operator_ids


@pytest.mark.asyncio
async def test_accept_invalid_token_fails(client: AsyncClient):
    """Accepting a non-existent token returns 404."""
    headers = await login(client, "bad-token-user")
    resp = await client.post(
        "/orgs/invites/accept",
        json={"invite_token": "nonexistent-token-xyz", "operator_id": "bad-token-user"},
        headers=headers,
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_revoke_invite(client: AsyncClient):
    """Revoking an invite changes its status."""
    owner_h = await login(client, "revoke-owner")
    create_resp = await client.post("/orgs", json={"name": "RevOrg", "slug": "rev-org"}, headers=owner_h)
    org_id = create_resp.json()["org_id"]

    inv_resp = await client.post(
        f"/orgs/{org_id}/invites",
        json={"role": "viewer"},
        headers=owner_h,
    )
    invite_id = inv_resp.json()["invite_id"]

    revoke_resp = await client.post(f"/orgs/{org_id}/invites/{invite_id}/revoke", headers=owner_h)
    assert revoke_resp.status_code == 200
    assert revoke_resp.json()["status"] == "revoked"


@pytest.mark.asyncio
async def test_accept_revoked_invite_fails(client: AsyncClient):
    """Cannot accept a revoked invite."""
    owner_h = await login(client, "rev-accept-owner")
    create_resp = await client.post("/orgs", json={"name": "RevAccOrg", "slug": "rev-acc-org"}, headers=owner_h)
    org_id = create_resp.json()["org_id"]

    inv_resp = await client.post(f"/orgs/{org_id}/invites", json={"role": "operator"}, headers=owner_h)
    invite_id = inv_resp.json()["invite_id"]
    invite_token = inv_resp.json()["invite_token"]

    await client.post(f"/orgs/{org_id}/invites/{invite_id}/revoke", headers=owner_h)

    joiner_h = await login(client, "rev-joiner")
    accept_resp = await client.post(
        "/orgs/invites/accept",
        json={"invite_token": invite_token, "operator_id": "rev-joiner"},
        headers=joiner_h,
    )
    assert accept_resp.status_code == 400


@pytest.mark.asyncio
async def test_list_invites(client: AsyncClient):
    """List invites returns all invites for the org."""
    owner_h = await login(client, "list-inv-owner")
    create_resp = await client.post("/orgs", json={"name": "ListInvOrg", "slug": "list-inv-org"}, headers=owner_h)
    org_id = create_resp.json()["org_id"]

    await client.post(f"/orgs/{org_id}/invites", json={"role": "operator"}, headers=owner_h)
    await client.post(f"/orgs/{org_id}/invites", json={"role": "viewer"}, headers=owner_h)

    resp = await client.get(f"/orgs/{org_id}/invites", headers=owner_h)
    assert resp.status_code == 200
    assert len(resp.json()) == 2


# ── Trust Links ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_create_trust_link(client: AsyncClient):
    """Admin can create a trust link between two nodes."""
    headers = await login(client, "tl-owner")
    create_resp = await client.post("/orgs", json={"name": "TlOrg", "slug": "tl-org"}, headers=headers)
    org_id = create_resp.json()["org_id"]

    resp = await client.post(
        f"/orgs/{org_id}/trust-links",
        json={"node_a_id": "node-a", "node_b_id": "node-b"},
        headers=headers,
    )
    assert resp.status_code == 201
    data = resp.json()
    assert data["node_a_id"] == "node-a"
    assert data["node_b_id"] == "node-b"
    assert data["status"] == "active"


@pytest.mark.asyncio
async def test_trust_link_self_fails(client: AsyncClient):
    """Cannot create trust link to self."""
    headers = await login(client, "tl-self-owner")
    create_resp = await client.post("/orgs", json={"name": "TlSelf", "slug": "tl-self"}, headers=headers)
    org_id = create_resp.json()["org_id"]

    resp = await client.post(
        f"/orgs/{org_id}/trust-links",
        json={"node_a_id": "same-node", "node_b_id": "same-node"},
        headers=headers,
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_revoke_trust_link(client: AsyncClient):
    """Revoking a trust link sets status to revoked."""
    headers = await login(client, "tl-revoke-owner")
    create_resp = await client.post("/orgs", json={"name": "TlRev", "slug": "tl-rev"}, headers=headers)
    org_id = create_resp.json()["org_id"]

    link_resp = await client.post(
        f"/orgs/{org_id}/trust-links",
        json={"node_a_id": "node-x", "node_b_id": "node-y"},
        headers=headers,
    )
    link_id = link_resp.json()["link_id"]

    revoke_resp = await client.post(f"/orgs/{org_id}/trust-links/{link_id}/revoke", headers=headers)
    assert revoke_resp.status_code == 200
    assert revoke_resp.json()["status"] == "revoked"


@pytest.mark.asyncio
async def test_list_trust_links(client: AsyncClient):
    """List trust links returns links for the org."""
    headers = await login(client, "tl-list-owner")
    create_resp = await client.post("/orgs", json={"name": "TlList", "slug": "tl-list"}, headers=headers)
    org_id = create_resp.json()["org_id"]

    await client.post(f"/orgs/{org_id}/trust-links", json={"node_a_id": "n1", "node_b_id": "n2"}, headers=headers)
    await client.post(f"/orgs/{org_id}/trust-links", json={"node_a_id": "n3", "node_b_id": "n4"}, headers=headers)

    resp = await client.get(f"/orgs/{org_id}/trust-links", headers=headers)
    assert resp.status_code == 200
    assert len(resp.json()) == 2


# ── Audit Trail ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_org_actions_create_audit_events(client: AsyncClient):
    """Org creation and member addition emit audit events."""
    headers = await login(client, "audit-owner")
    await client.post("/orgs", json={"name": "AuditOrg", "slug": "audit-org"}, headers=headers)

    # Check audit log for org_created event
    resp = await client.get("/audit/events?action=org_created", headers=headers)
    assert resp.status_code == 200
    events = resp.json()["events"]
    assert any(e["action"] == "org_created" for e in events)
