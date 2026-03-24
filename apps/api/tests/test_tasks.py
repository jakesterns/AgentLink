"""
AgentLink API — task lifecycle tests (Milestone 4)

Tests the full task flow:
  1. Routing fails with 422 when no agents are enrolled
  2. Tasks can be created when an agent is available
  3. Nodes can poll, claim, and submit results for their assigned tasks
  4. Auth guards prevent cross-node access

Run: pytest apps/api/tests/ -v
"""

import pytest
from httpx import AsyncClient


# ── Fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": "task-test-node",
        "device_name": "task-test-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


@pytest.fixture
def agent_payload() -> dict:
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "test-agent-001",
                "node_id": "task-test-node",
                "display_name": "Test Agent",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["research", "code"],
                "requires_approval": False,
                "status": "available",
            }
        ],
        "published_at": "2026-01-01T00:00:00Z",
    }


@pytest.fixture
def task_payload() -> dict:
    return {
        "task_type": "research",
        "payload": {"instruction": "Find the capital of France."},
    }


# ── Routing: no agents ─────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_create_task_fails_without_agents(client: AsyncClient, task_payload: dict):
    """Creating a task with no enrolled agents should return 422."""
    response = await client.post("/tasks", json=task_payload)
    assert response.status_code == 422
    assert "No eligible agent" in response.json()["detail"]


# ── Task creation ─────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_create_task_routes_to_available_agent(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    task_payload: dict,
):
    """Task creation succeeds when an available agent is enrolled."""
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]

    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )

    response = await client.post("/tasks", json=task_payload)
    assert response.status_code == 201
    data = response.json()
    assert data["task_type"] == "research"
    assert data["status"] == "pending"
    assert data["target_node_id"] == "task-test-node"
    assert data["target_agent_id"] == "test-agent-001"


@pytest.mark.asyncio
async def test_create_task_target_node_id(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
):
    """Task creation with explicit target_node_id routes to that node."""
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]
    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )

    response = await client.post("/tasks", json={
        "task_type": "research",
        "target_node_id": "task-test-node",
        "payload": {"instruction": "Test."},
    })
    assert response.status_code == 201
    assert response.json()["target_node_id"] == "task-test-node"


@pytest.mark.asyncio
async def test_create_task_target_agent_id(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
):
    """Task creation with explicit target_agent_id routes to that agent."""
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]
    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )

    response = await client.post("/tasks", json={
        "task_type": "research",
        "target_agent_id": "test-agent-001",
        "payload": {"instruction": "Test."},
    })
    assert response.status_code == 201
    assert response.json()["target_agent_id"] == "test-agent-001"


# ── Task retrieval ────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_get_task(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, task_payload: dict
):
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]
    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    response = await client.get(f"/tasks/{task_id}")
    assert response.status_code == 200
    assert response.json()["task_id"] == task_id


@pytest.mark.asyncio
async def test_get_task_not_found(client: AsyncClient):
    response = await client.get("/tasks/nonexistent-task-id")
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_list_tasks(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, task_payload: dict
):
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]
    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    await client.post("/tasks", json=task_payload)
    await client.post("/tasks", json=task_payload)

    response = await client.get("/tasks")
    assert response.status_code == 200
    assert len(response.json()["tasks"]) >= 2


# ── Node task poll ────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_node_can_poll_pending_tasks(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, task_payload: dict
):
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]
    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    created = (await client.post("/tasks", json=task_payload)).json()

    response = await client.get(
        "/nodes/task-test-node/tasks",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    task_ids = [t["task_id"] for t in response.json()]
    assert created["task_id"] in task_ids


@pytest.mark.asyncio
async def test_poll_requires_auth(client: AsyncClient, enroll_payload: dict):
    await client.post("/nodes/enroll", json=enroll_payload)
    response = await client.get("/nodes/task-test-node/tasks")
    assert response.status_code == 403


# ── Claim ─────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_node_claim_task(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, task_payload: dict
):
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]
    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    response = await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["task_id"] == task_id
    assert data["status"] == "executing"
    assert data["node_id"] == "task-test-node"


@pytest.mark.asyncio
async def test_claim_already_executing(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, task_payload: dict
):
    """Claiming an already-executing task returns 409."""
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]
    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    await client.post(f"/tasks/{task_id}/claim", headers={"Authorization": f"Bearer {token}"})
    second = await client.post(f"/tasks/{task_id}/claim", headers={"Authorization": f"Bearer {token}"})
    assert second.status_code == 409


# ── Result submission ─────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_node_submit_completed_result(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, task_payload: dict
):
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]
    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    await client.post(f"/tasks/{task_id}/claim", headers={"Authorization": f"Bearer {token}"})

    result_payload = {
        "status": "completed",
        "artifacts": [
            {
                "artifact_id": "artifact-001",
                "task_id": task_id,
                "produced_by_node_id": "task-test-node",
                "artifact_type": "text",
                "label": "Research result",
                "payload": "Paris is the capital of France.",
                "privacy_class": "internal",
                "created_at": "2026-01-01T00:00:00Z",
            }
        ],
        "error": None,
    }

    response = await client.post(
        f"/tasks/{task_id}/result",
        json=result_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "completed"
    assert len(data["artifacts"]) == 1
    assert data["artifacts"][0]["artifact_id"] == "artifact-001"


@pytest.mark.asyncio
async def test_node_submit_failed_result(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, task_payload: dict
):
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]
    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    await client.post(f"/tasks/{task_id}/claim", headers={"Authorization": f"Bearer {token}"})

    response = await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "REMOTE_ERROR", "message": "Service unavailable"},
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "failed"
    assert data["error"]["code"] == "REMOTE_ERROR"


@pytest.mark.asyncio
async def test_result_requires_executing_status(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, task_payload: dict
):
    """Submitting a result for a pending (unclaimed) task should fail."""
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]
    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    # Do NOT claim first
    response = await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "completed", "artifacts": [], "error": None},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 409


# ── Artifacts endpoint ────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_get_artifacts_after_completion(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, task_payload: dict
):
    enroll = await client.post("/nodes/enroll", json=enroll_payload)
    token = enroll.json()["enrollment_token"]
    await client.post(
        "/nodes/task-test-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    await client.post(f"/tasks/{task_id}/claim", headers={"Authorization": f"Bearer {token}"})
    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "art-xyz",
                    "task_id": task_id,
                    "produced_by_node_id": "task-test-node",
                    "artifact_type": "text",
                    "payload": "The answer is 42.",
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    response = await client.get(f"/tasks/{task_id}/artifacts")
    assert response.status_code == 200
    artifacts = response.json()
    assert len(artifacts) == 1
    assert artifacts[0]["payload"] == "The answer is 42."
