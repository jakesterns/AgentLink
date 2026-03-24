"""
AgentLink API — audit keyset-readiness protocol tests (M75)

Tests that AuditEventPage.next_cursor is present and null in all current
offset-mode responses, confirming the backward-compatible protocol addition
does not break existing envelope semantics.

Run: pytest apps/api/tests/test_audit_keyset_readiness.py -v
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient


# ── Helpers ───────────────────────────────────────────────────────────────────


@pytest.fixture
def node_payload() -> dict:
    return {
        "node_id": "ks-test-node",
        "device_name": "ks-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


async def _enroll_and_create_task(client: AsyncClient, node_payload: dict) -> None:
    """Enroll a node and submit a task to produce audit events."""
    await client.post("/nodes/enroll", json=node_payload)
    await client.post("/tasks", json={
        "task_type": "research",
        "payload": {"instruction": "keyset readiness test"},
        "requester_user_id": "ks-user",
    })


# ── next_cursor field presence ────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_next_cursor_present_in_envelope(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """AuditEventPage always includes next_cursor in the response (M75)."""
    await _enroll_and_create_task(client, node_payload)

    resp = await client.get("/audit/events", headers=operator_headers)
    assert resp.status_code == 200
    body = resp.json()
    assert "next_cursor" in body, "next_cursor field must be present in AuditEventPage"


@pytest.mark.asyncio
async def test_next_cursor_is_null_offset_mode(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """next_cursor is null while offset pagination is active (M30/M75)."""
    await _enroll_and_create_task(client, node_payload)

    resp = await client.get("/audit/events", headers=operator_headers)
    assert resp.status_code == 200
    assert resp.json()["next_cursor"] is None


@pytest.mark.asyncio
async def test_next_cursor_null_empty_result(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """next_cursor is null even when events=[] (no rows to page through)."""
    resp = await client.get(
        "/audit/events?actor_type=system",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["events"] == []
    assert body["next_cursor"] is None


@pytest.mark.asyncio
async def test_next_cursor_null_with_filters(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """next_cursor is null for filtered pages, not just unfiltered ones."""
    await _enroll_and_create_task(client, node_payload)

    resp = await client.get(
        "/audit/events?action=task_created",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    assert resp.json()["next_cursor"] is None


@pytest.mark.asyncio
async def test_next_cursor_null_paged_result(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """next_cursor is null on every page while offset mode is active."""
    await _enroll_and_create_task(client, node_payload)

    page1 = await client.get("/audit/events?limit=1&offset=0", headers=operator_headers)
    page2 = await client.get("/audit/events?limit=1&offset=1", headers=operator_headers)

    assert page1.status_code == page2.status_code == 200
    assert page1.json()["next_cursor"] is None
    assert page2.json()["next_cursor"] is None


# ── Existing envelope fields unchanged ───────────────────────────────────────


@pytest.mark.asyncio
async def test_existing_envelope_fields_intact(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    Adding next_cursor does not remove or rename existing envelope fields (M75).

    Verifies backward compatibility: all M30 fields are still present with
    the correct types alongside the new next_cursor field.
    """
    await _enroll_and_create_task(client, node_payload)

    resp = await client.get("/audit/events?limit=10&offset=0", headers=operator_headers)
    assert resp.status_code == 200
    body = resp.json()

    # M30 fields must all be present and correctly typed
    assert isinstance(body["events"], list)
    assert isinstance(body["total"], int)
    assert body["limit"] == 10
    assert body["offset"] == 0

    # M75 addition
    assert "next_cursor" in body
