"""Demo walkthrough — validates full RBAC/invite/trust-link/isolation flow via API."""
import asyncio
from httpx import AsyncClient, ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from app.database import Base, get_db
from app.connection_manager import ConnectionManager
from main import app

TEST_DB_URL = "sqlite+aiosqlite:///:memory:"

async def demo():
    engine = create_async_engine(TEST_DB_URL, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    async def override_get_db():
        async with factory() as session:
            yield session
    app.dependency_overrides[get_db] = override_get_db
    app.state.connection_manager = ConnectionManager()
    app.state.token_denylist = {}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        print("=== RBAC DEMO ===")
        r = await c.post("/operator/login", json={"operator_id": "demo", "api_key": "dev-operator-key-change-in-production"})
        assert r.status_code == 200
        d = r.json()
        print(f"Owner login: org={d['org_id']}, role={d['role']}")
        owner_h = {"Authorization": f"Bearer {d['token']}"}

        r = await c.post("/orgs", json={"name": "Demo WS", "slug": "demo-ws"}, headers=owner_h)
        assert r.status_code == 201
        org_id = r.json()["org_id"]
        print(f"Created org: {org_id}")

        for op, role in [("alice", "admin"), ("bob", "operator"), ("carol", "viewer")]:
            r = await c.post(f"/orgs/{org_id}/members", json={"operator_id": op, "role": role}, headers=owner_h)
            assert r.status_code == 201
            print(f"  Added {op} as {role}")

        # Admin login
        r = await c.post("/operator/login", json={"operator_id": "alice", "api_key": "dev-operator-key-change-in-production"})
        admin_h = {"Authorization": f"Bearer {r.json()['token']}"}
        print(f"\nAdmin alice: org={r.json()['org_id']}, role={r.json()['role']}")
        r = await c.post(f"/orgs/{org_id}/invites", json={"role": "operator", "expires_hours": 24}, headers=admin_h)
        assert r.status_code == 201
        invite_token = r.json()["invite_token"]
        print(f"  Created invite (token len: {len(invite_token)})")

        # Operator login
        r = await c.post("/operator/login", json={"operator_id": "bob", "api_key": "dev-operator-key-change-in-production"})
        op_h = {"Authorization": f"Bearer {r.json()['token']}"}
        print(f"\nOperator bob: org={r.json()['org_id']}, role={r.json()['role']}")
        r = await c.post(f"/orgs/{org_id}/invites", json={"role": "viewer"}, headers=op_h)
        assert r.status_code == 403
        print("  Create invite: BLOCKED (403)")
        r = await c.post(f"/orgs/{org_id}/members", json={"operator_id": "x", "role": "viewer"}, headers=op_h)
        assert r.status_code == 403
        print("  Add member: BLOCKED (403)")

        # Viewer login
        r = await c.post("/operator/login", json={"operator_id": "carol", "api_key": "dev-operator-key-change-in-production"})
        viewer_h = {"Authorization": f"Bearer {r.json()['token']}"}
        print(f"\nViewer carol: org={r.json()['org_id']}, role={r.json()['role']}")
        r = await c.get(f"/orgs/{org_id}/members", headers=viewer_h)
        assert r.status_code == 200
        print(f"  View members: {len(r.json())} members")
        r = await c.post(f"/orgs/{org_id}/members", json={"operator_id": "y", "role": "viewer"}, headers=viewer_h)
        assert r.status_code == 403
        print("  Add member: BLOCKED (403)")

        print("\n=== INVITE DEMO ===")
        r = await c.post("/operator/login", json={"operator_id": "eve", "api_key": "dev-operator-key-change-in-production"})
        eve_h = {"Authorization": f"Bearer {r.json()['token']}"}
        r = await c.post("/orgs/invites/accept", json={"invite_token": invite_token, "operator_id": "eve"}, headers=eve_h)
        assert r.status_code == 201
        print(f"Eve accepted invite: role={r.json()['role']}")

        print("\n=== TRUST-LINK DEMO ===")
        r = await c.post(f"/orgs/{org_id}/trust-links", json={"node_a_id": "alpha", "node_b_id": "beta"}, headers=owner_h)
        assert r.status_code == 201
        link_id = r.json()["link_id"]
        print(f"Created: {r.json()['node_a_id']} -> {r.json()['node_b_id']}")
        r = await c.post(f"/orgs/{org_id}/trust-links", json={"node_a_id": "alpha", "node_b_id": "alpha"}, headers=owner_h)
        assert r.status_code == 400
        print("Self-link: BLOCKED (400)")
        r = await c.post(f"/orgs/{org_id}/trust-links", json={"node_a_id": "alpha", "node_b_id": "beta"}, headers=owner_h)
        assert r.status_code == 409
        print("Duplicate: BLOCKED (409)")
        r = await c.post(f"/orgs/{org_id}/trust-links/{link_id}/revoke", headers=owner_h)
        assert r.status_code == 200
        print(f"Revoked: status={r.json()['status']}")

        print("\n=== ORG ISOLATION ===")
        r = await c.post("/operator/login", json={"operator_id": "mallory", "api_key": "dev-operator-key-change-in-production"})
        mall_h = {"Authorization": f"Bearer {r.json()['token']}"}
        await c.post("/orgs", json={"name": "Evil", "slug": "evil"}, headers=mall_h)
        r = await c.get(f"/orgs/{org_id}", headers=mall_h)
        assert r.status_code == 403
        print("Cross-org view: BLOCKED (403)")
        r = await c.get(f"/orgs/{org_id}/members", headers=mall_h)
        assert r.status_code == 403
        print("Cross-org members: BLOCKED (403)")

        print("\n=== AUDIT TRAIL ===")
        for action in ["org_created", "member_added", "invite_sent", "invite_accepted", "trust_link_created", "trust_link_revoked"]:
            r = await c.get(f"/audit/events?action={action}", headers=owner_h)
            assert r.status_code == 200
            count = len(r.json()["events"])
            print(f"  {action}: {count} event(s)")

        print("\n=== ALL DEMO CHECKS PASSED ===")

    app.dependency_overrides.clear()
    await engine.dispose()

if __name__ == "__main__":
    asyncio.run(demo())
