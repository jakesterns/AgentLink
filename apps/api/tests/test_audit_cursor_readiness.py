"""
AgentLink API — audit cursor request readiness tests (M76)

Tests that the `cursor` query parameter on GET /audit/events:
  - is accepted without error (no 422 or 400) — M76
  - all existing M30/M75 envelope fields remain intact
  - existing filters still work when combined with cursor

Note (M78): cursor is now active — these tests use cursors that are either
  empty/absent (offset mode) or contain opaque values without valid page-1 data,
  so they still exercise the request-acceptance layer correctly.  For keyset
  traversal correctness see test_audit_keyset_active.py.

Run: pytest apps/api/tests/test_audit_cursor_readiness.py -v
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient


# ── Helpers ───────────────────────────────────────────────────────────────────


@pytest.fixture
def node_payload() -> dict:
    return {
        "node_id": "cr-test-node",
        "device_name": "cr-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


async def _seed_events(client: AsyncClient, node_payload: dict, count: int = 3) -> None:
    """Enroll multiple nodes to reliably produce distinct audit events."""
    for i in range(count):
        payload = dict(node_payload)
        payload["node_id"] = f"{node_payload['node_id']}-{i}"
        payload["device_name"] = f"{node_payload['device_name']}-{i}"
        await client.post("/nodes/enroll", json=payload)


# ── cursor param accepted without error ──────────────────────────────────────
# (M78 note: non-empty invalid cursors now return 400; these tests use empty
#  cursor which normalises to absent and activates offset mode.)


@pytest.mark.asyncio
async def test_cursor_param_accepted_no_error(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """GET /audit/events?cursor= (empty) returns 200 — parameter is accepted (M76)."""
    resp = await client.get(
        "/audit/events?cursor=",
        headers=operator_headers,
    )
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_cursor_empty_string_accepted(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """An empty cursor string is normalised to absent — returns 200 in offset mode."""
    resp = await client.get(
        "/audit/events?cursor=",
        headers=operator_headers,
    )
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_cursor_with_filters_accepted(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    Empty cursor combined with existing filters does not cause a 422 (M76).

    (M78: non-empty invalid cursors return 400; empty cursor is offset mode.)
    """
    await _seed_events(client, node_payload)

    resp = await client.get(
        "/audit/events?cursor=&action=node_enrolled&limit=5",
        headers=operator_headers,
    )
    assert resp.status_code == 200


# ── empty cursor = absent = offset mode ──────────────────────────────────────
# (M78 renamed: the old "cursor is inactive" section is now "empty cursor = absent")


@pytest.mark.asyncio
async def test_empty_cursor_produces_same_result_as_no_cursor(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    Empty cursor is normalised to absent, so results are identical to no cursor (M76/M78).
    """
    await _seed_events(client, node_payload)

    without_cursor = await client.get(
        "/audit/events?limit=10&offset=0",
        headers=operator_headers,
    )
    with_empty_cursor = await client.get(
        "/audit/events?limit=10&offset=0&cursor=",
        headers=operator_headers,
    )

    assert without_cursor.status_code == with_empty_cursor.status_code == 200
    assert without_cursor.json()["events"] == with_empty_cursor.json()["events"]
    assert without_cursor.json()["total"] == with_empty_cursor.json()["total"]


@pytest.mark.asyncio
async def test_offset_honoured_in_offset_mode(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    offset is honoured in offset mode (empty/absent cursor) (M76/M78).

    Note: when a valid cursor is present (M78 keyset mode) offset is ignored —
    this test specifically exercises offset mode via empty cursor.
    """
    await _seed_events(client, node_payload, count=4)

    all_resp = await client.get("/audit/events", headers=operator_headers)
    all_events = all_resp.json()["events"]
    assert len(all_events) >= 2

    # offset=1, empty cursor → offset mode, should skip the first event
    paged = await client.get(
        "/audit/events?offset=1&limit=50&cursor=",
        headers=operator_headers,
    )
    assert paged.status_code == 200
    paged_ids = [e["event_id"] for e in paged.json()["events"]]

    assert all_events[0]["event_id"] not in paged_ids


# ── next_cursor null in offset mode ──────────────────────────────────────────


@pytest.mark.asyncio
async def test_next_cursor_null_in_offset_mode(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """next_cursor is null in offset mode (no cursor / empty cursor) (M76/M78)."""
    await _seed_events(client, node_payload)

    resp = await client.get(
        "/audit/events?cursor=",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    assert resp.json()["next_cursor"] is None


# ── envelope fields intact in offset mode ────────────────────────────────────


@pytest.mark.asyncio
async def test_envelope_complete_in_offset_mode(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """All M30/M75 envelope fields are present and correct in offset mode (M76)."""
    await _seed_events(client, node_payload)

    resp = await client.get(
        "/audit/events?limit=5&offset=0",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    body = resp.json()

    assert isinstance(body["events"], list)
    assert isinstance(body["total"], int)
    assert body["limit"] == 5
    assert body["offset"] == 0
    assert "next_cursor" in body
    assert body["next_cursor"] is None


# ── idempotence with valid cursor (keyset mode) ───────────────────────────────


@pytest.mark.asyncio
async def test_valid_cursor_bearing_requests_are_idempotent(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """Two identical requests with the same valid cursor return the same result (M76/M78)."""
    await _seed_events(client, node_payload, count=4)

    # Get a real cursor from page 1
    r0 = await client.get("/audit/events?limit=2", headers=operator_headers)
    cursor = r0.json()["next_cursor"]
    assert cursor is not None, "need >2 events to get a cursor"

    r1 = await client.get(
        f"/audit/events?cursor={cursor}&limit=2",
        headers=operator_headers,
    )
    r2 = await client.get(
        f"/audit/events?cursor={cursor}&limit=2",
        headers=operator_headers,
    )

    assert r1.status_code == r2.status_code == 200
    assert [e["event_id"] for e in r1.json()["events"]] == \
           [e["event_id"] for e in r2.json()["events"]]
