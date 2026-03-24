"""
AgentLink API — audit cursor mode validation and mixed-mode guardrails (M77)

Tests that the explicit cursor/page coexistence rule is enforced:

  Mixed-mode guardrail:
    cursor + page → HTTP 400 (mixed-mode conflict)
    cursor + page_size (no page) → 200 (page_size is not page-number)
    cursor + offset (no page)   → 200 (cursor + raw offset is still accepted)

  cursor alone:
    → 200, offset mode active, cursor ignored

  page alone:
    → 200, offset computed as (page-1) * limit
    page=1 → first page (same as offset=0)
    page=2 → second page (same as offset=limit)

  empty cursor normalisation (M77):
    cursor= (empty string) → treated as absent → 200, offset mode

  envelope invariants in all accepted cases:
    next_cursor is null
    all M30/M75 envelope fields present

Run: pytest apps/api/tests/test_audit_cursor_validation.py -v
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient


# ── Helpers ───────────────────────────────────────────────────────────────────


@pytest.fixture
def node_payload() -> dict:
    return {
        "node_id": "cv-test-node",
        "device_name": "cv-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


async def _seed_events(client: AsyncClient, node_payload: dict, count: int = 4) -> None:
    """Enroll nodes to produce audit events (node_enrolled action)."""
    for i in range(count):
        payload = dict(node_payload)
        payload["node_id"] = f"{node_payload['node_id']}-{i}"
        payload["device_name"] = f"{node_payload['device_name']}-{i}"
        await client.post("/nodes/enroll", json=payload)


# ── Mixed-mode guardrail — cursor + page is rejected ─────────────────────────


@pytest.mark.asyncio
async def test_cursor_and_page_rejected_with_400(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """cursor + page in the same request is HTTP 400 (M77 mixed-mode guardrail)."""
    resp = await client.get(
        "/audit/events?cursor=some-cursor&page=2",
        headers=operator_headers,
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_cursor_and_page_rejected_detail_message(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """HTTP 400 detail message mentions both cursor and page (M77)."""
    resp = await client.get(
        "/audit/events?cursor=abc&page=1",
        headers=operator_headers,
    )
    assert resp.status_code == 400
    detail = resp.json().get("detail", "")
    assert "cursor" in detail.lower()
    assert "page" in detail.lower()


@pytest.mark.asyncio
async def test_cursor_and_page_with_page_size_rejected(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """cursor + page + page_size is still HTTP 400 — page_size doesn't resolve the conflict."""
    resp = await client.get(
        "/audit/events?cursor=tok&page=2&page_size=25",
        headers=operator_headers,
    )
    assert resp.status_code == 400


# ── cursor + offset (without page) is allowed ────────────────────────────────


@pytest.mark.asyncio
async def test_cursor_and_offset_accepted(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    cursor + raw offset (no page param) is not a mixed-mode conflict (M77).

    (M78: needs a valid cursor; uses a real cursor obtained from page 1.)
    """
    await _seed_events(client, node_payload, count=4)
    r0 = await client.get("/audit/events?limit=2", headers=operator_headers)
    cursor = r0.json()["next_cursor"]
    assert cursor is not None

    resp = await client.get(
        f"/audit/events?cursor={cursor}&offset=5",
        headers=operator_headers,
    )
    # cursor + offset is accepted (offset is ignored in keyset mode, M78)
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_cursor_and_page_size_accepted(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    cursor + page_size (no page) is accepted — page_size is compatible with both modes (M77).

    (M78: needs a valid cursor.)
    """
    await _seed_events(client, node_payload, count=4)
    r0 = await client.get("/audit/events?limit=2", headers=operator_headers)
    cursor = r0.json()["next_cursor"]
    assert cursor is not None

    resp = await client.get(
        f"/audit/events?cursor={cursor}&page_size=20",
        headers=operator_headers,
    )
    assert resp.status_code == 200


# ── Empty cursor normalisation ────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_empty_cursor_string_accepted(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """cursor= (empty string) is normalised to absent — 200, offset mode runs (M77)."""
    resp = await client.get(
        "/audit/events?cursor=",
        headers=operator_headers,
    )
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_empty_cursor_with_page_accepted(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """cursor= (empty string) + page is accepted because empty cursor is normalised away (M77)."""
    resp = await client.get(
        "/audit/events?cursor=&page=1",
        headers=operator_headers,
    )
    # empty cursor → normalised to absent → no mixed-mode conflict
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_whitespace_cursor_with_page_accepted(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """cursor=   (whitespace) is also normalised to absent → no conflict with page (M77)."""
    resp = await client.get(
        "/audit/events?cursor=   &page=1",
        headers=operator_headers,
    )
    assert resp.status_code == 200


# ── page param alone — offset computed correctly ──────────────────────────────


@pytest.mark.asyncio
async def test_page_param_alone_accepted(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """page alone (no cursor) returns 200 with standard envelope (M77)."""
    resp = await client.get(
        "/audit/events?page=1",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert isinstance(body["events"], list)
    assert isinstance(body["total"], int)
    assert "next_cursor" in body
    assert body["next_cursor"] is None


@pytest.mark.asyncio
async def test_page_1_equals_offset_0(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """page=1 returns the same events as offset=0 (M77)."""
    await _seed_events(client, node_payload)

    page_resp = await client.get(
        "/audit/events?page=1&limit=10",
        headers=operator_headers,
    )
    offset_resp = await client.get(
        "/audit/events?offset=0&limit=10",
        headers=operator_headers,
    )

    assert page_resp.status_code == offset_resp.status_code == 200
    assert page_resp.json()["events"] == offset_resp.json()["events"]
    assert page_resp.json()["total"] == offset_resp.json()["total"]


@pytest.mark.asyncio
async def test_page_2_equals_offset_limit(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """page=2 with limit=2 returns the same events as offset=2 limit=2 (M77)."""
    await _seed_events(client, node_payload, count=6)

    page_resp = await client.get(
        "/audit/events?page=2&limit=2",
        headers=operator_headers,
    )
    offset_resp = await client.get(
        "/audit/events?offset=2&limit=2",
        headers=operator_headers,
    )

    assert page_resp.status_code == offset_resp.status_code == 200
    page_ids = [e["event_id"] for e in page_resp.json()["events"]]
    offset_ids = [e["event_id"] for e in offset_resp.json()["events"]]
    assert page_ids == offset_ids


@pytest.mark.asyncio
async def test_page_zero_rejected_422(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """page=0 is rejected with 422 — page must be >= 1 (M77 ge=1 constraint)."""
    resp = await client.get(
        "/audit/events?page=0",
        headers=operator_headers,
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_negative_page_rejected_422(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """page=-1 is rejected with 422 — page must be >= 1 (M77 ge=1 constraint)."""
    resp = await client.get(
        "/audit/events?page=-1",
        headers=operator_headers,
    )
    assert resp.status_code == 422


# ── Offset-only requests unchanged ───────────────────────────────────────────


@pytest.mark.asyncio
async def test_offset_only_requests_unchanged(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """Existing offset-only requests return 200 unchanged from M76 (M77)."""
    await _seed_events(client, node_payload)

    resp = await client.get(
        "/audit/events?offset=0&limit=10",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert isinstance(body["events"], list)
    assert isinstance(body["total"], int)
    assert body["limit"] == 10
    assert body["offset"] == 0
    assert body["next_cursor"] is None


# ── next_cursor remains null in all accepted cases ────────────────────────────


@pytest.mark.asyncio
async def test_next_cursor_null_page_mode(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """next_cursor is null when using page param (M77)."""
    await _seed_events(client, node_payload)

    resp = await client.get(
        "/audit/events?page=1&limit=5",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    assert resp.json()["next_cursor"] is None


@pytest.mark.asyncio
async def test_next_cursor_null_on_last_keyset_page(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    next_cursor is null on the last page of a keyset traversal (M77/M78).

    Fetches all events with limit=200; since all fit on one page, next_cursor=null.
    """
    await _seed_events(client, node_payload)

    resp = await client.get(
        "/audit/events?limit=200",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    assert resp.json()["next_cursor"] is None


# ── Envelope fields intact in all accepted cases ──────────────────────────────


@pytest.mark.asyncio
async def test_envelope_complete_page_mode(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """Full M30/M75 envelope is present when using page param (M77)."""
    await _seed_events(client, node_payload)

    resp = await client.get(
        "/audit/events?page=1&limit=5",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    body = resp.json()

    assert isinstance(body["events"], list)
    assert isinstance(body["total"], int)
    assert body["limit"] == 5
    assert isinstance(body["offset"], int)
    assert "next_cursor" in body
    assert body["next_cursor"] is None


@pytest.mark.asyncio
async def test_envelope_offset_reflects_page_computation(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    The `offset` field in the response reflects the computed offset from page (M77).

    page=2, limit=3 → effective_offset = (2-1)*3 = 3.
    The response envelope's `offset` field should equal 3.
    """
    await _seed_events(client, node_payload, count=8)

    resp = await client.get(
        "/audit/events?page=2&limit=3",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["limit"] == 3
    assert body["offset"] == 3
