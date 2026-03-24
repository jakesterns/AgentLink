"""
AgentLink API — enrollment smoke tests (Milestone 3)

Tests the end-to-end enrollment + heartbeat + capability publication flow
against an in-process FastAPI test client backed by an in-memory SQLite DB.

All test state is isolated: each test function gets a fresh empty database
via the `client` fixture defined in conftest.py.

Run: pytest apps/api/tests/ -v
"""

import pytest
from httpx import AsyncClient


# ── Fixtures / helpers ────────────────────────────────────────────────────────


@pytest.fixture
def sample_enrollment_payload() -> dict:
    return {
        "node_id": "test-node-abc123",
        "device_name": "test-machine",
        "platform": "linux",
        "hardware_profile": {"cpu_cores": 4, "ram_gb": 16},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


# ── Health ────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_health(client: AsyncClient):
    response = await client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert "version" in data


# ── Enrollment ────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_enroll_node_creates_record(
    client: AsyncClient, sample_enrollment_payload: dict
):
    response = await client.post("/nodes/enroll", json=sample_enrollment_payload)
    assert response.status_code == 201
    data = response.json()
    assert data["node_id"] == "test-node-abc123"
    assert data["enrollment_token"]
    assert "token_expires_at" in data


@pytest.mark.asyncio
async def test_enroll_without_node_id_generates_one(
    client: AsyncClient, sample_enrollment_payload: dict
):
    payload = {**sample_enrollment_payload, "node_id": None}
    response = await client.post("/nodes/enroll", json=payload)
    assert response.status_code == 201
    assert response.json()["node_id"] != "test-node-abc123"


@pytest.mark.asyncio
async def test_reenrollment_returns_fresh_token(
    client: AsyncClient, sample_enrollment_payload: dict
):
    r1 = await client.post("/nodes/enroll", json=sample_enrollment_payload)
    r2 = await client.post("/nodes/enroll", json=sample_enrollment_payload)
    assert r1.status_code == 201
    assert r2.status_code == 201
    assert r1.json()["enrollment_token"]
    assert r2.json()["enrollment_token"]


# ── Node registry ─────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_list_nodes_empty(client: AsyncClient):
    response = await client.get("/nodes")
    assert response.status_code == 200
    data = response.json()
    assert data["nodes"] == []
    assert data["total"] == 0


@pytest.mark.asyncio
async def test_list_nodes_after_enrollment(
    client: AsyncClient, sample_enrollment_payload: dict
):
    await client.post("/nodes/enroll", json=sample_enrollment_payload)
    response = await client.get("/nodes")
    assert response.status_code == 200
    data = response.json()
    assert data["total"] == 1
    assert data["nodes"][0]["node_id"] == "test-node-abc123"
    assert data["nodes"][0]["status"] == "online"


@pytest.mark.asyncio
async def test_get_node_not_found(client: AsyncClient):
    response = await client.get("/nodes/nonexistent-id")
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_get_node_after_enrollment(
    client: AsyncClient, sample_enrollment_payload: dict
):
    await client.post("/nodes/enroll", json=sample_enrollment_payload)
    response = await client.get("/nodes/test-node-abc123")
    assert response.status_code == 200
    node = response.json()
    assert node["device_name"] == "test-machine"
    assert node["platform"] == "linux"


# ── Heartbeat ─────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_heartbeat_requires_auth(
    client: AsyncClient, sample_enrollment_payload: dict
):
    await client.post("/nodes/enroll", json=sample_enrollment_payload)
    response = await client.post(
        "/nodes/test-node-abc123/heartbeat",
        json={"node_id": "test-node-abc123", "status": "online",
              "agent_statuses": [], "timestamp": "2026-01-01T00:00:00Z",
              "version": "0.1.0"},
    )
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_heartbeat_with_valid_token(
    client: AsyncClient, sample_enrollment_payload: dict
):
    enroll_resp = await client.post("/nodes/enroll", json=sample_enrollment_payload)
    token = enroll_resp.json()["enrollment_token"]

    response = await client.post(
        "/nodes/test-node-abc123/heartbeat",
        json={"node_id": "test-node-abc123", "status": "online",
              "agent_statuses": [], "timestamp": "2026-01-01T00:00:00Z",
              "version": "0.1.0"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["ack"] is True
    assert data["node_id"] == "test-node-abc123"


@pytest.mark.asyncio
async def test_heartbeat_wrong_node_id(
    client: AsyncClient, sample_enrollment_payload: dict
):
    """Token for node A cannot send heartbeat for node B."""
    enroll_resp = await client.post("/nodes/enroll", json=sample_enrollment_payload)
    token = enroll_resp.json()["enrollment_token"]

    second = {**sample_enrollment_payload, "node_id": "other-node-xyz"}
    await client.post("/nodes/enroll", json=second)

    response = await client.post(
        "/nodes/other-node-xyz/heartbeat",
        json={"node_id": "other-node-xyz", "status": "online",
              "agent_statuses": [], "timestamp": "2026-01-01T00:00:00Z",
              "version": "0.1.0"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 403


# ── Capability publication ────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_publish_empty_capabilities(
    client: AsyncClient, sample_enrollment_payload: dict
):
    enroll_resp = await client.post("/nodes/enroll", json=sample_enrollment_payload)
    token = enroll_resp.json()["enrollment_token"]

    response = await client.post(
        "/nodes/test-node-abc123/capabilities",
        json={"capabilities": [], "agents": [], "published_at": "2026-01-01T00:00:00Z"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["node_id"] == "test-node-abc123"
    assert data["capabilities_stored"] == 0
    assert data["agents_stored"] == 0


@pytest.mark.asyncio
async def test_publish_capabilities_with_agents(
    client: AsyncClient, sample_enrollment_payload: dict
):
    enroll_resp = await client.post("/nodes/enroll", json=sample_enrollment_payload)
    token = enroll_resp.json()["enrollment_token"]

    payload = {
        "capabilities": [
            {
                "capability_id": "cap-001",
                "category": "execute_code",
                "display_name": "Python Executor",
                "version": "1.0.0",
            }
        ],
        "agents": [
            {
                "agent_id": "agent-001",
                "node_id": "test-node-abc123",
                "display_name": "Code Runner",
                "role": "executor",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["code"],
                "requires_approval": False,
                "status": "available",
            }
        ],
        "published_at": "2026-01-01T00:00:00Z",
    }

    response = await client.post(
        "/nodes/test-node-abc123/capabilities",
        json=payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["capabilities_stored"] == 1
    assert data["agents_stored"] == 1


@pytest.mark.asyncio
async def test_get_node_capabilities_after_publish(
    client: AsyncClient, sample_enrollment_payload: dict
):
    enroll_resp = await client.post("/nodes/enroll", json=sample_enrollment_payload)
    token = enroll_resp.json()["enrollment_token"]

    await client.post(
        "/nodes/test-node-abc123/capabilities",
        json={
            "capabilities": [
                {"capability_id": "cap-001", "category": "execute_code",
                 "display_name": "Python Executor", "version": "1.0.0"}
            ],
            "agents": [],
            "published_at": "2026-01-01T00:00:00Z",
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    response = await client.get("/nodes/test-node-abc123/capabilities")
    assert response.status_code == 200
    data = response.json()
    assert len(data["capabilities"]) == 1
    assert data["capabilities"][0]["capability_id"] == "cap-001"


@pytest.mark.asyncio
async def test_list_node_agents_after_publish(
    client: AsyncClient, sample_enrollment_payload: dict
):
    enroll_resp = await client.post("/nodes/enroll", json=sample_enrollment_payload)
    token = enroll_resp.json()["enrollment_token"]

    await client.post(
        "/nodes/test-node-abc123/capabilities",
        json={
            "capabilities": [],
            "agents": [
                {
                    "agent_id": "agent-001",
                    "node_id": "test-node-abc123",
                    "display_name": "Test Agent",
                    "runtime_type": "generic_rest",
                    "capabilities": [],
                    "input_modes": ["text"],
                    "output_modes": ["text"],
                    "supported_task_categories": [],
                    "requires_approval": False,
                    "status": "available",
                }
            ],
            "published_at": "2026-01-01T00:00:00Z",
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    response = await client.get("/nodes/test-node-abc123/agents")
    assert response.status_code == 200
    agents = response.json()
    assert len(agents) == 1
    assert agents[0]["agent_id"] == "agent-001"
    assert agents[0]["display_name"] == "Test Agent"


@pytest.mark.asyncio
async def test_capability_publish_replaces_previous(
    client: AsyncClient, sample_enrollment_payload: dict
):
    """Publishing capabilities twice replaces the first set."""
    enroll_resp = await client.post("/nodes/enroll", json=sample_enrollment_payload)
    token = enroll_resp.json()["enrollment_token"]

    first_agent = {
        "agent_id": "agent-old",
        "node_id": "test-node-abc123",
        "display_name": "Old Agent",
        "runtime_type": "generic_rest",
        "capabilities": [],
        "input_modes": [],
        "output_modes": [],
        "supported_task_categories": [],
        "requires_approval": False,
        "status": "available",
    }
    second_agent = {**first_agent, "agent_id": "agent-new", "display_name": "New Agent"}

    await client.post(
        "/nodes/test-node-abc123/capabilities",
        json={"capabilities": [], "agents": [first_agent], "published_at": "2026-01-01T00:00:00Z"},
        headers={"Authorization": f"Bearer {token}"},
    )
    await client.post(
        "/nodes/test-node-abc123/capabilities",
        json={"capabilities": [], "agents": [second_agent], "published_at": "2026-01-01T00:00:00Z"},
        headers={"Authorization": f"Bearer {token}"},
    )

    response = await client.get("/nodes/test-node-abc123/agents")
    agents = response.json()
    agent_ids = [a["agent_id"] for a in agents]
    assert "agent-new" in agent_ids
    assert "agent-old" not in agent_ids  # replaced, not accumulated


# ── Global agents endpoint ────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_list_all_agents(client: AsyncClient, sample_enrollment_payload: dict):
    enroll_resp = await client.post("/nodes/enroll", json=sample_enrollment_payload)
    token = enroll_resp.json()["enrollment_token"]

    await client.post(
        "/nodes/test-node-abc123/capabilities",
        json={
            "capabilities": [],
            "agents": [
                {
                    "agent_id": "agent-global-001",
                    "node_id": "test-node-abc123",
                    "display_name": "Global Agent",
                    "runtime_type": "openclaw",
                    "capabilities": [],
                    "input_modes": ["text"],
                    "output_modes": ["text"],
                    "supported_task_categories": ["research"],
                    "requires_approval": True,
                    "status": "available",
                }
            ],
            "published_at": "2026-01-01T00:00:00Z",
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    response = await client.get("/agents")
    assert response.status_code == 200
    agents = response.json()
    assert any(a["agent_id"] == "agent-global-001" for a in agents)
