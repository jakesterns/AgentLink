"""
AgentLink API — extended audit coverage tests (Milestone 14)

Tests the new audit event emission points added in M14:
  1.  Enrollment emits node_linked (first enrollment)
  2.  Re-enrollment emits node_linked with is_re_enrollment=True
  3.  Capability publication emits agent_exposed
  4.  Capability publication metadata includes agents_stored, agents_removed, agent_ids
  5.  Empty capability publication (0 agents) still emits agent_exposed
  6.  Task result with artifacts emits artifact_transferred
  7.  artifact_transferred metadata includes inline_count and file_count
  8.  Task result with NO artifacts does NOT emit artifact_transferred
  9.  GET /audit/events returns node_linked and agent_exposed events
 10.  GET /audit/events?action=node_linked filters correctly
 11.  GET /audit/events?resource_type is not a filter param but resource_id is queryable

Run: pytest apps/api/tests/test_audit_extended.py -v
"""

import pytest
from httpx import AsyncClient


# ── Fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture
def node_payload() -> dict:
    return {
        "node_id": "m14-audit-node",
        "device_name": "m14-test-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.2.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


@pytest.fixture
def agent_payload() -> dict:
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "m14-agent-001",
                "node_id": "m14-audit-node",
                "display_name": "M14 Test Agent",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["research"],
                "requires_approval": False,
                "status": "available",
            }
        ],
        "published_at": "2026-01-01T00:00:00Z",
    }


async def _enroll(client: AsyncClient, payload: dict) -> str:
    resp = await client.post("/nodes/enroll", json=payload)
    assert resp.status_code == 201
    return resp.json()["enrollment_token"]


async def _get_audit_events(client: AsyncClient, operator_headers: dict, **kwargs) -> list[dict]:
    params = {k: v for k, v in kwargs.items() if v is not None}
    resp = await client.get("/audit/events", params=params, headers=operator_headers)
    assert resp.status_code == 200
    # M30: response is AuditEventPage envelope; extract the events list
    return resp.json()["events"]


# ── Node enrollment audit ──────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_enrollment_emits_node_linked(
    client: AsyncClient,
    operator_headers: dict,
    node_payload: dict,
):
    """POST /nodes/enroll (first time) → node_linked audit event with is_re_enrollment=False."""
    await _enroll(client, node_payload)

    events = await _get_audit_events(client, operator_headers, resource_id="m14-audit-node")
    node_linked = [e for e in events if e["action"] == "node_linked"]
    assert len(node_linked) >= 1

    ev = node_linked[0]
    assert ev["actor_id"] == "m14-audit-node"
    assert ev["actor_type"] == "node"
    assert ev["resource_type"] == "node"
    assert ev["outcome"] == "success"
    assert ev["metadata"]["is_re_enrollment"] is False
    assert ev["metadata"]["device_name"] == "m14-test-machine"
    assert ev["metadata"]["platform"] == "linux"
    assert ev["metadata"]["version"] == "0.2.0"


@pytest.mark.asyncio
async def test_reenrollment_emits_node_linked_with_flag(
    client: AsyncClient,
    operator_headers: dict,
    node_payload: dict,
):
    """POST /nodes/enroll a second time → node_linked with is_re_enrollment=True."""
    await _enroll(client, node_payload)  # first
    await _enroll(client, node_payload)  # re-enroll

    events = await _get_audit_events(client, operator_headers, resource_id="m14-audit-node")
    node_linked = [e for e in events if e["action"] == "node_linked"]
    # Both enrollments should produce an event; at least one must be re-enrollment
    assert any(e["metadata"]["is_re_enrollment"] is True for e in node_linked)


# ── Capability publication audit ───────────────────────────────────────────────


@pytest.mark.asyncio
async def test_capability_publish_emits_agent_exposed(
    client: AsyncClient,
    operator_headers: dict,
    node_payload: dict,
    agent_payload: dict,
):
    """POST /nodes/{id}/capabilities → agent_exposed audit event."""
    token = await _enroll(client, node_payload)

    await client.post(
        "/nodes/m14-audit-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )

    events = await _get_audit_events(client, operator_headers, resource_id="m14-audit-node")
    agent_exposed = [e for e in events if e["action"] == "agent_exposed"]
    assert len(agent_exposed) >= 1

    ev = agent_exposed[0]
    assert ev["actor_id"] == "m14-audit-node"
    assert ev["actor_type"] == "node"
    assert ev["resource_type"] == "node"
    assert ev["outcome"] == "success"


@pytest.mark.asyncio
async def test_capability_publish_metadata_counts(
    client: AsyncClient,
    operator_headers: dict,
    node_payload: dict,
    agent_payload: dict,
):
    """agent_exposed metadata includes agents_stored, agents_removed, and agent_ids."""
    token = await _enroll(client, node_payload)

    # First publish: 1 agent
    await client.post(
        "/nodes/m14-audit-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )

    # Second publish: replace with a different agent (agents_removed should be 1)
    second_payload = {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "m14-agent-002",
                "node_id": "m14-audit-node",
                "display_name": "Second Agent",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["research"],
                "requires_approval": False,
                "status": "available",
            }
        ],
        "published_at": "2026-01-02T00:00:00Z",
    }
    await client.post(
        "/nodes/m14-audit-node/capabilities",
        json=second_payload,
        headers={"Authorization": f"Bearer {token}"},
    )

    events = await _get_audit_events(client, operator_headers, resource_id="m14-audit-node")
    agent_exposed = [e for e in events if e["action"] == "agent_exposed"]
    assert len(agent_exposed) >= 2

    # Find the second publish event (agents_removed = 1)
    replacement_event = next(
        (e for e in agent_exposed if e["metadata"].get("agents_removed", 0) >= 1),
        None,
    )
    assert replacement_event is not None, "Expected an event with agents_removed >= 1"
    assert replacement_event["metadata"]["agents_stored"] == 1
    assert "m14-agent-002" in replacement_event["metadata"]["agent_ids"]


@pytest.mark.asyncio
async def test_empty_capability_publish_emits_agent_exposed(
    client: AsyncClient,
    operator_headers: dict,
    node_payload: dict,
):
    """Publishing empty capabilities (0 agents) still emits agent_exposed."""
    token = await _enroll(client, node_payload)

    await client.post(
        "/nodes/m14-audit-node/capabilities",
        json={"capabilities": [], "agents": [], "published_at": "2026-01-01T00:00:00Z"},
        headers={"Authorization": f"Bearer {token}"},
    )

    events = await _get_audit_events(client, operator_headers, resource_id="m14-audit-node")
    assert any(e["action"] == "agent_exposed" for e in events)


# ── Artifact audit ─────────────────────────────────────────────────────────────


async def _setup_task_for_artifact_test(client: AsyncClient, node_payload: dict, agent_payload: dict) -> tuple[str, str]:
    """Enroll node, publish agent, create + claim task. Returns (token, task_id)."""
    token = await _enroll(client, node_payload)
    await client.post(
        "/nodes/m14-audit-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    created = (
        await client.post(
            "/tasks",
            json={"task_type": "research", "payload": {"instruction": "Test."}},
        )
    ).json()
    task_id = created["task_id"]
    claim = await client.post(f"/tasks/{task_id}/claim", headers={"Authorization": f"Bearer {token}"})
    assert claim.status_code == 200
    return token, task_id


@pytest.mark.asyncio
async def test_artifact_result_emits_artifact_transferred(
    client: AsyncClient,
    operator_headers: dict,
    node_payload: dict,
    agent_payload: dict,
):
    """Submitting a task result with artifacts → artifact_transferred audit event."""
    token, task_id = await _setup_task_for_artifact_test(client, node_payload, agent_payload)

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "m14-art-001",
                    "task_id": task_id,
                    "produced_by_node_id": "m14-audit-node",
                    "artifact_type": "text",
                    "payload": "Result text",
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    events = await _get_audit_events(client, operator_headers, resource_id=task_id)
    art_events = [e for e in events if e["action"] == "artifact_transferred"]
    assert len(art_events) == 1

    ev = art_events[0]
    assert ev["resource_type"] == "task"
    assert ev["outcome"] == "success"
    assert ev["metadata"]["artifact_count"] == 1


@pytest.mark.asyncio
async def test_artifact_transferred_metadata_inline_file_counts(
    client: AsyncClient,
    operator_headers: dict,
    node_payload: dict,
    agent_payload: dict,
):
    """
    artifact_transferred metadata includes inline_count and file_count reflecting
    the actual storage routing. The real inline threshold is 32 KB — a short payload
    is always inline; a payload over 32 768 bytes is file-backed.
    """
    token, task_id = await _setup_task_for_artifact_test(client, node_payload, agent_payload)

    inline_payload = "short"         # 5 bytes — always inline
    file_payload = "X" * 33_000      # 33 KB — always file-backed

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "m14-art-inline",
                    "task_id": task_id,
                    "produced_by_node_id": "m14-audit-node",
                    "artifact_type": "text",
                    "payload": inline_payload,
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                },
                {
                    "artifact_id": "m14-art-file",
                    "task_id": task_id,
                    "produced_by_node_id": "m14-audit-node",
                    "artifact_type": "text",
                    "payload": file_payload,
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                },
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    events = await _get_audit_events(client, operator_headers, resource_id=task_id)
    art_events = [e for e in events if e["action"] == "artifact_transferred"]
    assert len(art_events) == 1

    meta = art_events[0]["metadata"]
    assert meta["artifact_count"] == 2
    assert meta["inline_count"] == 1
    assert meta["file_count"] == 1
    assert meta["total_bytes"] > 0


@pytest.mark.asyncio
async def test_no_artifacts_does_not_emit_artifact_transferred(
    client: AsyncClient,
    operator_headers: dict,
    node_payload: dict,
    agent_payload: dict,
):
    """Submitting a result with zero artifacts does NOT emit artifact_transferred."""
    token, task_id = await _setup_task_for_artifact_test(client, node_payload, agent_payload)

    await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "completed", "artifacts": [], "error": None},
        headers={"Authorization": f"Bearer {token}"},
    )

    events = await _get_audit_events(client, operator_headers, resource_id=task_id)
    art_events = [e for e in events if e["action"] == "artifact_transferred"]
    assert art_events == []


# ── Audit filter tests ─────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_filter_by_action_node_linked(
    client: AsyncClient,
    operator_headers: dict,
    node_payload: dict,
):
    """GET /audit/events?action=node_linked returns only node_linked events."""
    await _enroll(client, node_payload)

    resp = await client.get(
        "/audit/events",
        params={"action": "node_linked"},
        headers=operator_headers,
    )
    assert resp.status_code == 200
    events = resp.json()["events"]
    assert len(events) >= 1
    assert all(e["action"] == "node_linked" for e in events)


@pytest.mark.asyncio
async def test_filter_by_action_agent_exposed(
    client: AsyncClient,
    operator_headers: dict,
    node_payload: dict,
    agent_payload: dict,
):
    """GET /audit/events?action=agent_exposed returns only capability-publish events."""
    token = await _enroll(client, node_payload)
    await client.post(
        "/nodes/m14-audit-node/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )

    resp = await client.get(
        "/audit/events",
        params={"action": "agent_exposed"},
        headers=operator_headers,
    )
    assert resp.status_code == 200
    events = resp.json()["events"]
    assert len(events) >= 1
    assert all(e["action"] == "agent_exposed" for e in events)


@pytest.mark.asyncio
async def test_filter_by_action_artifact_transferred(
    client: AsyncClient,
    operator_headers: dict,
    node_payload: dict,
    agent_payload: dict,
):
    """GET /audit/events?action=artifact_transferred returns only artifact events."""
    token, task_id = await _setup_task_for_artifact_test(client, node_payload, agent_payload)

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "filter-test-art",
                    "task_id": task_id,
                    "produced_by_node_id": "m14-audit-node",
                    "artifact_type": "text",
                    "payload": "filtered",
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    resp = await client.get(
        "/audit/events",
        params={"action": "artifact_transferred"},
        headers=operator_headers,
    )
    assert resp.status_code == 200
    events = resp.json()["events"]
    assert len(events) >= 1
    assert all(e["action"] == "artifact_transferred" for e in events)
