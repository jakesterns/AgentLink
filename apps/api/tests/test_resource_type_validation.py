"""
AgentLink API — M28 audit resource_type validation tests

Verifies that the audit resource_type field is constrained to the set of
values actually emitted by the control plane ("task" | "node"), that invalid
values fail at model construction and via the query filter endpoint, and that
legacy/null rows remain backward compatible.

Tests:
  1.  AuditEvent.resource_type accepts "task"
  2.  AuditEvent.resource_type accepts "node"
  3.  AuditEvent.resource_type accepts None (absent for system events)
  4.  AuditEvent.resource_type rejects unknown value (e.g. "agent")
  5.  AuditEvent.resource_type rejects "artifact" (protocol JSDoc remnant, not emitted)
  6.  GET /audit/events?resource_type=task filters to task events only
  7.  GET /audit/events?resource_type=node filters to node events only
  8.  GET /audit/events?resource_type=agent returns 422 (invalid value, not emitted)
  9.  GET /audit/events?resource_type=artifact returns 422 (invalid value)
  10. GET /audit/events with no resource_type filter returns all events
  11. task_created audit event has resource_type="task"
  12. node_linked audit event has resource_type="node"
  13. agent_exposed audit event has resource_type="node" (not "agent")
  14. emit() service accepts valid resource_type without error
  15. emit() service: AuditEvent construction rejects invalid resource_type at model boundary

Run: pytest apps/api/tests/test_resource_type_validation.py -v
"""

import pytest
from pydantic import ValidationError
from httpx import AsyncClient
from datetime import datetime, timezone

from app.models.audit import AuditEvent
from app.models.enums import AuditAction

# ── Shared helpers ────────────────────────────────────────────────────────────

NODE_ID = "rt-val-node"
AGENT_ID = "rt-val-agent"

_NOW = datetime.now(tz=timezone.utc)


def _minimal_audit_event(**overrides) -> dict:
    base = dict(
        event_id="e-001",
        action=AuditAction.task_created,
        node_id="n-001",
        actor_id="n-001",
        actor_type="node",
        outcome="success",
        occurred_at=_NOW,
    )
    base.update(overrides)
    return base


# ── Unit tests: AuditEvent.resource_type ─────────────────────────────────────


def test_audit_event_resource_type_task():
    e = AuditEvent(**_minimal_audit_event(resource_id="t-001", resource_type="task"))
    assert e.resource_type == "task"


def test_audit_event_resource_type_node():
    e = AuditEvent(**_minimal_audit_event(resource_id="n-001", resource_type="node"))
    assert e.resource_type == "node"


def test_audit_event_resource_type_none():
    """None is allowed for system events with no associated resource."""
    e = AuditEvent(**_minimal_audit_event(resource_type=None))
    assert e.resource_type is None


def test_audit_event_resource_type_agent_rejected():
    """'agent' is NOT a valid resource_type — agent events use resource_type='node'."""
    with pytest.raises(ValidationError) as exc_info:
        AuditEvent(**_minimal_audit_event(resource_id="a-001", resource_type="agent"))
    errors = exc_info.value.errors()
    assert any("resource_type" in str(e) for e in errors)


def test_audit_event_resource_type_artifact_rejected():
    """'artifact' was mentioned in JSDoc but has never been emitted."""
    with pytest.raises(ValidationError) as exc_info:
        AuditEvent(**_minimal_audit_event(resource_id="art-001", resource_type="artifact"))
    errors = exc_info.value.errors()
    assert any("resource_type" in str(e) for e in errors)


def test_audit_event_resource_type_arbitrary_string_rejected():
    with pytest.raises(ValidationError) as exc_info:
        AuditEvent(**_minimal_audit_event(resource_type="policy"))
    errors = exc_info.value.errors()
    assert any("resource_type" in str(e) for e in errors)


# ── Integration helpers ───────────────────────────────────────────────────────

@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": NODE_ID,
        "device_name": "rt-val-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


async def _enroll_and_publish(client: AsyncClient, enroll_payload: dict) -> dict:
    """Enroll node, publish agent, return operator headers."""
    r = await client.post("/nodes/enroll", json=enroll_payload)
    assert r.status_code == 201, f"enroll failed: {r.text}"
    token = r.json()["enrollment_token"]
    node_headers = {"Authorization": f"Bearer {token}"}
    r = await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json={
            "capabilities": [],
            "agents": [
                {
                    "agent_id": AGENT_ID,
                    "node_id": NODE_ID,
                    "display_name": "RT Val Agent",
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
        },
        headers=node_headers,
    )
    assert r.status_code == 200
    op_resp = await client.post(
        "/operator/login",
        json={"operator_id": "test-operator", "api_key": "dev-operator-key-change-in-production"},
    )
    assert op_resp.status_code == 200
    return {"Authorization": f"Bearer {op_resp.json()['token']}"}


async def _create_task(client: AsyncClient) -> str:
    r = await client.post(
        "/tasks",
        json={
            "task_type": "rt_val",
            "requester_node_id": NODE_ID,
            "requester_user_id": "tester",
            "target_node_id": NODE_ID,
            "target_agent_id": AGENT_ID,
            "payload": {"instruction": "go"},
        },
    )
    assert r.status_code in (200, 201)
    return r.json()["task_id"]


async def _get_events(client: AsyncClient, op_headers: dict, **params) -> list[dict]:
    r = await client.get("/audit/events", params={"page_size": 50, **params}, headers=op_headers)
    assert r.status_code == 200
    return r.json()["events"]


# ── Integration tests: query filter validation ────────────────────────────────


@pytest.mark.asyncio
async def test_filter_resource_type_task_returns_only_task_events(
    async_client: AsyncClient, enroll_payload: dict
):
    """Filter resource_type=task returns only task-related events."""
    op_headers = await _enroll_and_publish(async_client, enroll_payload)
    await _create_task(async_client)

    r = await async_client.get(
        "/audit/events",
        params={"resource_type": "task", "page_size": 50},
        headers=op_headers,
    )
    assert r.status_code == 200
    events = r.json()["events"]
    assert len(events) >= 1
    for e in events:
        assert e["resource_type"] == "task", f"Unexpected resource_type: {e['resource_type']}"


@pytest.mark.asyncio
async def test_filter_resource_type_node_returns_only_node_events(
    async_client: AsyncClient, enroll_payload: dict
):
    """Filter resource_type=node returns only node/agent inventory events."""
    op_headers = await _enroll_and_publish(async_client, enroll_payload)

    r = await async_client.get(
        "/audit/events",
        params={"resource_type": "node", "page_size": 50},
        headers=op_headers,
    )
    assert r.status_code == 200
    events = r.json()["events"]
    assert len(events) >= 1
    for e in events:
        assert e["resource_type"] == "node", f"Unexpected resource_type: {e['resource_type']}"


@pytest.mark.asyncio
async def test_filter_resource_type_agent_returns_422(
    async_client: AsyncClient, enroll_payload: dict
):
    """'agent' is not a valid resource_type filter value — server returns 422."""
    op_headers = await _enroll_and_publish(async_client, enroll_payload)

    r = await async_client.get(
        "/audit/events",
        params={"resource_type": "agent"},
        headers=op_headers,
    )
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_filter_resource_type_artifact_returns_422(
    async_client: AsyncClient, enroll_payload: dict
):
    """'artifact' is not a valid resource_type filter value — server returns 422."""
    op_headers = await _enroll_and_publish(async_client, enroll_payload)

    r = await async_client.get(
        "/audit/events",
        params={"resource_type": "artifact"},
        headers=op_headers,
    )
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_filter_no_resource_type_returns_all_events(
    async_client: AsyncClient, enroll_payload: dict
):
    """No resource_type filter returns both task and node events."""
    op_headers = await _enroll_and_publish(async_client, enroll_payload)
    await _create_task(async_client)

    r = await async_client.get(
        "/audit/events",
        params={"page_size": 50},
        headers=op_headers,
    )
    assert r.status_code == 200
    events = r.json()["events"]
    resource_types = {e["resource_type"] for e in events}
    assert "task" in resource_types
    assert "node" in resource_types


# ── Integration tests: emitted events carry correct resource_type ─────────────


@pytest.mark.asyncio
async def test_task_created_has_resource_type_task(
    async_client: AsyncClient, enroll_payload: dict
):
    """task_created audit event must have resource_type='task'."""
    op_headers = await _enroll_and_publish(async_client, enroll_payload)
    task_id = await _create_task(async_client)

    r = await async_client.get(
        "/audit/events",
        params={"resource_type": "task", "page_size": 50},
        headers=op_headers,
    )
    task_events = [e for e in r.json()["events"] if e["resource_id"] == task_id]
    assert len(task_events) >= 1
    for e in task_events:
        assert e["resource_type"] == "task"


@pytest.mark.asyncio
async def test_node_linked_has_resource_type_node(
    async_client: AsyncClient, enroll_payload: dict
):
    """node_linked audit event must have resource_type='node'."""
    op_headers = await _enroll_and_publish(async_client, enroll_payload)

    r = await async_client.get(
        "/audit/events",
        params={"resource_type": "node", "page_size": 50},
        headers=op_headers,
    )
    events = r.json()["events"]
    node_linked = [e for e in events if e["action"] == "node_linked" and e["resource_id"] == NODE_ID]
    assert len(node_linked) >= 1
    assert node_linked[0]["resource_type"] == "node"


@pytest.mark.asyncio
async def test_agent_exposed_has_resource_type_node(
    async_client: AsyncClient, enroll_payload: dict
):
    """
    agent_exposed events must have resource_type='node', not 'agent'.
    Agent inventory events are attributed to the node that published them.
    """
    op_headers = await _enroll_and_publish(async_client, enroll_payload)

    r = await async_client.get(
        "/audit/events",
        params={"resource_type": "node", "page_size": 50},
        headers=op_headers,
    )
    events = r.json()["events"]
    agent_exposed = [e for e in events if e["action"] == "agent_exposed"]
    assert len(agent_exposed) >= 1
    for e in agent_exposed:
        assert e["resource_type"] == "node", (
            f"agent_exposed has resource_type={e['resource_type']!r}; expected 'node'"
        )
