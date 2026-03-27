"""
AgentLink API — audit query filter + pagination tests (Milestone 16)

Tests the extended GET /audit/events query capabilities:
  1.  actor_type filter returns only matching events
  2.  resource_type filter returns only matching events
  3.  from_dt lower bound excludes older events
  4.  to_dt upper bound excludes newer events
  5.  from_dt + to_dt range returns only events in window
  6.  action + actor_type combined filter
  7.  action + resource_type combined filter
  8.  limit=1 returns at most one event
  9.  offset skips earlier rows (pagination)
 10.  limit+offset page 2 returns next batch
 11.  limit cap: limit=300 is silently clamped to 200
 12.  actor_type filter with no matching events returns empty list

Run: pytest apps/api/tests/test_audit_query.py -v
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from httpx import AsyncClient


# ── Fixtures / helpers ────────────────────────────────────────────────────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": "query-test-node",
        "device_name": "query-test-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


@pytest.fixture
def open_caps() -> dict:
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "query-open-agent",
                "node_id": "query-test-node",
                "display_name": "Query Test Agent",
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


@pytest.fixture
def gated_caps() -> dict:
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "query-gated-agent",
                "node_id": "query-test-node",
                "display_name": "Query Gated Agent",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["research"],
                "requires_approval": True,
                "status": "available",
            }
        ],
        "published_at": "2026-01-01T00:00:00Z",
    }


async def enroll(client: AsyncClient, payload: dict, caps: dict) -> str:
    """Enroll node + publish capabilities; returns node JWT."""
    resp = await client.post("/nodes/enroll", json=payload)
    assert resp.status_code == 201
    token = resp.json()["enrollment_token"]
    caps_resp = await client.post(
        f"/nodes/{payload['node_id']}/capabilities",
        json=caps,
        headers={"Authorization": f"Bearer {token}"},
    )
    assert caps_resp.status_code == 200
    return token


async def create_task(client: AsyncClient, task_type: str = "research", user: str = "test-user") -> str:
    resp = await client.post("/tasks", json={
        "task_type": task_type,
        "payload": {"instruction": f"Query test — {task_type}"},
        "requester_user_id": user,
    })
    assert resp.status_code == 201
    return resp.json()["task_id"]


# ── actor_type filter ─────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_filter_by_actor_type_node(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """actor_type=node returns only node-emitted events."""
    node_token = await enroll(client, enroll_payload, open_caps)
    task_id = await create_task(client)
    node_headers = {"Authorization": f"Bearer {node_token}"}

    await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "completed", "artifacts": [], "error": None},
        headers=node_headers,
    )

    resp = await client.get("/audit/events?actor_type=node", headers=operator_headers)
    assert resp.status_code == 200
    events = resp.json()["events"]
    assert len(events) > 0
    assert all(e["actor_type"] == "node" for e in events)


@pytest.mark.asyncio
async def test_filter_by_actor_type_user(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """actor_type=user returns only user-emitted events (task_created)."""
    await enroll(client, enroll_payload, open_caps)
    task_id = await create_task(client, user="alice")

    resp = await client.get("/audit/events?actor_type=user", headers=operator_headers)
    assert resp.status_code == 200
    events = resp.json()["events"]
    assert len(events) > 0
    assert all(e["actor_type"] == "user" for e in events)
    assert any(e["resource_id"] == task_id for e in events)


# ── resource_type filter ──────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_filter_by_resource_type_task(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """resource_type=task returns only task-scoped events."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    resp = await client.get("/audit/events?resource_type=task", headers=operator_headers)
    assert resp.status_code == 200
    events = resp.json()["events"]
    assert len(events) > 0
    assert all(e["resource_type"] == "task" for e in events)


@pytest.mark.asyncio
async def test_filter_by_resource_type_node(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """resource_type=node returns only node-scoped events (node_linked, agent_exposed)."""
    await enroll(client, enroll_payload, open_caps)

    resp = await client.get("/audit/events?resource_type=node", headers=operator_headers)
    assert resp.status_code == 200
    events = resp.json()["events"]
    assert len(events) > 0
    assert all(e["resource_type"] == "node" for e in events)


# ── date range filters ────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_from_dt_excludes_older_events(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """from_dt set to a future time returns no events."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    future = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
    resp = await client.get("/audit/events", params={"from_dt": future}, headers=operator_headers)
    assert resp.status_code == 200
    assert resp.json()["events"] == []


@pytest.mark.asyncio
async def test_to_dt_excludes_newer_events(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """to_dt set to a past time returns no events."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    past = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    resp = await client.get("/audit/events", params={"to_dt": past}, headers=operator_headers)
    assert resp.status_code == 200
    assert resp.json()["events"] == []


@pytest.mark.asyncio
async def test_date_range_includes_events_within_window(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """from_dt + to_dt spanning now returns the events just created."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    before = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    after = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
    resp = await client.get(
        "/audit/events", params={"from_dt": before, "to_dt": after}, headers=operator_headers
    )
    assert resp.status_code == 200
    assert len(resp.json()["events"]) > 0


# ── combined filters ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_combined_action_and_actor_type(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """action=task_created + actor_type=user returns only matching events."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    resp = await client.get(
        "/audit/events?action=task_created&actor_type=user", headers=operator_headers
    )
    assert resp.status_code == 200
    events = resp.json()["events"]
    assert len(events) > 0
    assert all(e["action"] == "task_created" and e["actor_type"] == "user" for e in events)


@pytest.mark.asyncio
async def test_combined_action_and_resource_type(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """action=node_linked + resource_type=node returns only node_linked events."""
    await enroll(client, enroll_payload, open_caps)

    resp = await client.get(
        "/audit/events?action=node_linked&resource_type=node", headers=operator_headers
    )
    assert resp.status_code == 200
    events = resp.json()["events"]
    assert len(events) > 0
    assert all(
        e["action"] == "node_linked" and e["resource_type"] == "node" for e in events
    )


# ── pagination ────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_limit_returns_at_most_n_events(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """limit=1 returns at most one event even when more exist."""
    await enroll(client, enroll_payload, open_caps)
    for _ in range(3):
        await create_task(client)

    resp = await client.get("/audit/events?limit=1", headers=operator_headers)
    assert resp.status_code == 200
    assert len(resp.json()["events"]) == 1


@pytest.mark.asyncio
async def test_offset_skips_leading_rows(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """offset=1 skips the most-recent event, returning the next one."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)
    await create_task(client)

    all_events = (await client.get("/audit/events", headers=operator_headers)).json()["events"]
    offset_events = (await client.get("/audit/events?offset=1", headers=operator_headers)).json()["events"]

    assert len(all_events) >= 2
    # With offset=1, first event should be the second event from the full list
    assert offset_events[0]["event_id"] == all_events[1]["event_id"]


@pytest.mark.asyncio
async def test_pagination_second_page(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """page 1 (offset=2, limit=2) returns rows 3–4 from the full list."""
    await enroll(client, enroll_payload, open_caps)
    for _ in range(4):
        await create_task(client)

    all_events = (await client.get("/audit/events", headers=operator_headers)).json()["events"]
    page2 = (
        await client.get("/audit/events?limit=2&offset=2", headers=operator_headers)
    ).json()["events"]

    assert len(page2) == 2
    assert page2[0]["event_id"] == all_events[2]["event_id"]
    assert page2[1]["event_id"] == all_events[3]["event_id"]


@pytest.mark.asyncio
async def test_limit_capped_at_200(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """limit=300 is silently clamped to 200 (no 4xx; response ≤ 200 rows)."""
    await enroll(client, enroll_payload, open_caps)

    resp = await client.get("/audit/events?limit=300", headers=operator_headers)
    assert resp.status_code == 200
    assert len(resp.json()["events"]) <= 200


# ── edge cases ────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_actor_type_no_match_returns_empty(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """actor_type=system returns empty list when no system events exist."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    resp = await client.get("/audit/events?actor_type=system", headers=operator_headers)
    assert resp.status_code == 200
    assert resp.json()["events"] == []
