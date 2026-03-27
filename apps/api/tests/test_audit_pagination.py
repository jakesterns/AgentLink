"""
AgentLink API — audit pagination + total-count tests (Milestone 30)

Tests the AuditEventPage envelope returned by GET /audit/events:
  1.  Response always includes events, total, limit, offset fields
  2.  Empty result: total=0, events=[]
  3.  total reflects full filtered count, not just page size
  4.  total is consistent across pages (offset doesn't change total)
  5.  Later page returns correct events with full total
  6.  page_size alias for limit works
  7.  limit field in response mirrors effective limit (capped at 200)
  8.  Combined: filtered total matches filter-only count (no pagination)
  9.  offset beyond result set: events=[], total still full count

Run: pytest apps/api/tests/test_audit_pagination.py -v
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient


# ── Fixtures / helpers ────────────────────────────────────────────────────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": "pagn-test-node",
        "device_name": "pagn-test-machine",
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
                "agent_id": "pagn-open-agent",
                "node_id": "pagn-test-node",
                "display_name": "Pagination Test Agent",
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


async def create_task(client: AsyncClient) -> str:
    resp = await client.post("/tasks", json={
        "task_type": "research",
        "payload": {"instruction": "Pagination test task"},
        "requester_user_id": "pagn-user",
    })
    assert resp.status_code == 201
    return resp.json()["task_id"]


# ── Envelope shape ────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_response_envelope_fields(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """Response always contains events, total, limit, offset fields."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    resp = await client.get("/audit/events", headers=operator_headers)
    assert resp.status_code == 200
    body = resp.json()
    assert "events" in body
    assert "total" in body
    assert "limit" in body
    assert "offset" in body
    assert isinstance(body["events"], list)
    assert isinstance(body["total"], int)
    assert isinstance(body["limit"], int)
    assert isinstance(body["offset"], int)


@pytest.mark.asyncio
async def test_offset_and_limit_mirrored_in_response(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """limit and offset query params are mirrored in the response envelope."""
    await enroll(client, enroll_payload, open_caps)

    resp = await client.get("/audit/events?limit=10&offset=5", headers=operator_headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["limit"] == 10
    assert body["offset"] == 5


# ── Empty result ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_empty_filtered_result(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """Filter matching nothing returns total=0, events=[]."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    # actor_type=system: no system events exist in this test
    resp = await client.get("/audit/events?actor_type=system", headers=operator_headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["events"] == []
    assert body["total"] == 0


# ── total reflects full filtered count ───────────────────────────────────────


@pytest.mark.asyncio
async def test_total_reflects_full_count_not_page_size(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """total = count of all matching events, even when limit < total."""
    await enroll(client, enroll_payload, open_caps)
    for _ in range(3):
        await create_task(client)

    # Get all events to know the real count
    all_resp = await client.get("/audit/events", headers=operator_headers)
    assert all_resp.status_code == 200
    total_all = all_resp.json()["total"]
    assert total_all > 0

    # Get with limit=1 — total must still equal the full count
    page_resp = await client.get("/audit/events?limit=1", headers=operator_headers)
    assert page_resp.status_code == 200
    body = page_resp.json()
    assert body["total"] == total_all
    assert len(body["events"]) == 1


@pytest.mark.asyncio
async def test_total_consistent_across_pages(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """total doesn't change between page 1 and page 2 for the same filter set."""
    await enroll(client, enroll_payload, open_caps)
    for _ in range(4):
        await create_task(client)

    page1 = (await client.get("/audit/events?limit=2&offset=0", headers=operator_headers)).json()
    page2 = (await client.get("/audit/events?limit=2&offset=2", headers=operator_headers)).json()

    assert page1["total"] == page2["total"]
    assert page1["total"] > 0


# ── Pagination correctness ────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_later_page_returns_correct_events(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """offset=2, limit=2 returns events 3–4 and correct total."""
    await enroll(client, enroll_payload, open_caps)
    for _ in range(4):
        await create_task(client)

    all_resp = await client.get("/audit/events", headers=operator_headers)
    all_events = all_resp.json()["events"]
    full_total = all_resp.json()["total"]

    page_resp = await client.get("/audit/events?limit=2&offset=2", headers=operator_headers)
    assert page_resp.status_code == 200
    body = page_resp.json()

    assert len(body["events"]) == 2
    assert body["total"] == full_total
    assert body["events"][0]["event_id"] == all_events[2]["event_id"]
    assert body["events"][1]["event_id"] == all_events[3]["event_id"]


@pytest.mark.asyncio
async def test_offset_beyond_result_set_returns_empty_events(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """offset past the last row returns events=[] but total is still the full count."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    all_resp = await client.get("/audit/events", headers=operator_headers)
    full_total = all_resp.json()["total"]

    # offset far beyond the result set
    far_resp = await client.get(f"/audit/events?offset={full_total + 100}", headers=operator_headers)
    assert far_resp.status_code == 200
    body = far_resp.json()
    assert body["events"] == []
    assert body["total"] == full_total


# ── page_size alias ───────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_page_size_alias_for_limit(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """page_size query param works as alias for limit."""
    await enroll(client, enroll_payload, open_caps)
    for _ in range(3):
        await create_task(client)

    resp = await client.get("/audit/events?page_size=1", headers=operator_headers)
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["events"]) == 1
    assert body["limit"] == 1


# ── limit cap ────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_limit_cap_reflected_in_response(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """limit=300 is clamped to 200; response.limit mirrors effective limit."""
    await enroll(client, enroll_payload, open_caps)

    resp = await client.get("/audit/events?limit=300", headers=operator_headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["limit"] == 200
    assert len(body["events"]) <= 200


# ── Filtered total ────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_filtered_total_matches_filter_only_count(
    client: AsyncClient, operator_headers: dict, enroll_payload: dict, open_caps: dict
):
    """total with a filter equals the count of events matching that filter (all pages)."""
    await enroll(client, enroll_payload, open_caps)
    for _ in range(3):
        await create_task(client)

    # Get all task_created events (no pagination)
    unfiltered = await client.get(
        "/audit/events?action=task_created", headers=operator_headers
    )
    assert unfiltered.status_code == 200
    full_filtered_total = unfiltered.json()["total"]
    assert full_filtered_total > 0
    assert len(unfiltered.json()["events"]) == full_filtered_total

    # Get same filter with limit=1 — total must equal full_filtered_total
    paged = await client.get(
        "/audit/events?action=task_created&limit=1", headers=operator_headers
    )
    assert paged.status_code == 200
    assert paged.json()["total"] == full_filtered_total
    assert len(paged.json()["events"]) == 1
