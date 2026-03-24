"""
AgentLink API — audit keyset pagination activation tests (M78)

Tests that GET /audit/events keyset mode is now live:

  Keyset traversal:
    first page (no cursor) → events returned, next_cursor non-null when > limit events
    subsequent page (cursor from first) → different events, no overlap
    full two-page traversal covers all events exactly once
    last page → next_cursor null

  Cursor correctness:
    keyset respects existing filters (same subset seen in filter-only requests)
    cursors are stable: same cursor + same filters → same page

  Invalid / edge cases:
    invalid cursor → HTTP 400
    garbage base64 cursor → HTTP 400
    truncated cursor → HTTP 400

  Backward-compatibility:
    offset mode unchanged when cursor absent
    cursor + page still HTTP 400 (M77 guardrail intact)
    empty cursor still normalises to absent → offset mode

  Envelope shape in keyset mode:
    events, total, limit, offset (=0), next_cursor present
    total reflects full filtered count (not cursor-bounded)

Run: pytest apps/api/tests/test_audit_keyset_active.py -v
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


async def _seed_events(client: AsyncClient, node_payload: dict, count: int) -> None:
    """Enroll `count` distinct nodes to produce `count` node_enrolled audit events."""
    for i in range(count):
        payload = dict(node_payload)
        payload["node_id"] = f"{node_payload['node_id']}-{i}"
        payload["device_name"] = f"{node_payload['device_name']}-{i}"
        r = await client.post("/nodes/enroll", json=payload)
        assert r.status_code == 200, f"enroll {i} failed: {r.text}"


async def _all_event_ids(client: AsyncClient, headers: dict) -> list[str]:
    """Collect all event_ids via offset pagination (reference snapshot)."""
    ids: list[str] = []
    offset = 0
    limit = 50
    while True:
        r = await client.get(
            f"/audit/events?limit={limit}&offset={offset}",
            headers=headers,
        )
        assert r.status_code == 200
        page = r.json()
        ids.extend(e["event_id"] for e in page["events"])
        if len(page["events"]) < limit:
            break
        offset += limit
    return ids


# ── First page ────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_first_page_no_cursor_returns_events(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """Without a cursor, offset mode is active and events are returned normally."""
    await _seed_events(client, node_payload, 3)

    resp = await client.get("/audit/events?limit=50", headers=operator_headers)
    assert resp.status_code == 200
    body = resp.json()
    assert isinstance(body["events"], list)
    assert len(body["events"]) >= 3


@pytest.mark.asyncio
async def test_next_cursor_non_null_when_more_events_exist(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    When more events exist beyond the current page, next_cursor is non-null (M78).

    Seed 4 events, request limit=2 → 2 events on page, more remain → next_cursor set.
    """
    await _seed_events(client, node_payload, 4)

    resp = await client.get("/audit/events?limit=2", headers=operator_headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] >= 4
    assert len(body["events"]) == 2
    assert body["next_cursor"] is not None
    assert isinstance(body["next_cursor"], str)
    assert len(body["next_cursor"]) > 0


@pytest.mark.asyncio
async def test_next_cursor_null_when_page_exhausted(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """next_cursor is null when the page returned fewer events than limit (M78)."""
    await _seed_events(client, node_payload, 2)

    # Request a page larger than total events
    resp = await client.get("/audit/events?limit=200", headers=operator_headers)
    assert resp.status_code == 200
    assert resp.json()["next_cursor"] is None


# ── Keyset traversal ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_second_page_via_cursor_has_no_overlap(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    Page 2 fetched with the cursor from page 1 contains no events from page 1.
    """
    await _seed_events(client, node_payload, 4)

    # Page 1
    r1 = await client.get("/audit/events?limit=2", headers=operator_headers)
    assert r1.status_code == 200
    page1 = r1.json()
    assert page1["next_cursor"] is not None
    page1_ids = {e["event_id"] for e in page1["events"]}

    # Page 2 via cursor
    r2 = await client.get(
        f"/audit/events?cursor={page1['next_cursor']}&limit=2",
        headers=operator_headers,
    )
    assert r2.status_code == 200
    page2_ids = {e["event_id"] for e in r2.json()["events"]}

    assert page1_ids.isdisjoint(page2_ids), "pages must not share event_ids"


@pytest.mark.asyncio
async def test_full_traversal_covers_all_events_no_duplicates(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    Traversing all pages via keyset cursor yields every event exactly once.
    """
    await _seed_events(client, node_payload, 5)

    # Collect reference via offset mode
    reference_ids = await _all_event_ids(client, operator_headers)
    total = len(reference_ids)
    assert total >= 5

    # Traverse via keyset
    keyset_ids: list[str] = []
    cursor: str | None = None
    page_size = 2

    while True:
        url = f"/audit/events?limit={page_size}"
        if cursor:
            url += f"&cursor={cursor}"
        resp = await client.get(url, headers=operator_headers)
        assert resp.status_code == 200
        body = resp.json()
        keyset_ids.extend(e["event_id"] for e in body["events"])
        cursor = body["next_cursor"]
        if cursor is None:
            break

    # All IDs collected and no duplicates
    assert sorted(keyset_ids) == sorted(reference_ids)
    assert len(keyset_ids) == len(set(keyset_ids)), "duplicates found across pages"


@pytest.mark.asyncio
async def test_last_page_cursor_is_null(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """The final page of a keyset traversal returns next_cursor=null."""
    await _seed_events(client, node_payload, 3)

    # Navigate to the last page
    cursor: str | None = None
    last_body: dict = {}
    page_size = 1

    for _ in range(20):  # safety bound
        url = f"/audit/events?limit={page_size}"
        if cursor:
            url += f"&cursor={cursor}"
        resp = await client.get(url, headers=operator_headers)
        assert resp.status_code == 200
        last_body = resp.json()
        cursor = last_body["next_cursor"]
        if cursor is None:
            break

    assert last_body["next_cursor"] is None


# ── Keyset respects filters ───────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_keyset_respects_action_filter(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    Keyset traversal with a filter returns only events matching that filter.
    """
    await _seed_events(client, node_payload, 4)

    action = "node_enrolled"

    # Reference: all events with action=node_enrolled via offset
    ref_resp = await client.get(
        f"/audit/events?action={action}&limit=200",
        headers=operator_headers,
    )
    assert ref_resp.status_code == 200
    ref_ids = {e["event_id"] for e in ref_resp.json()["events"]}

    # Keyset traversal with the same filter (page size 1 to force multi-page)
    keyset_ids: set[str] = set()
    cursor: str | None = None

    for _ in range(50):  # safety bound
        url = f"/audit/events?action={action}&limit=1"
        if cursor:
            url += f"&cursor={cursor}"
        resp = await client.get(url, headers=operator_headers)
        assert resp.status_code == 200
        body = resp.json()
        for e in body["events"]:
            assert e["action"] == action, f"unexpected action {e['action']}"
            keyset_ids.add(e["event_id"])
        cursor = body["next_cursor"]
        if cursor is None:
            break

    assert keyset_ids == ref_ids


# ── Cursor stability ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_same_cursor_returns_same_page(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """Identical cursor + identical filters → identical page (M78 stability)."""
    await _seed_events(client, node_payload, 4)

    # Get a valid cursor from page 1
    r1 = await client.get("/audit/events?limit=2", headers=operator_headers)
    assert r1.status_code == 200
    cursor = r1.json()["next_cursor"]
    assert cursor is not None

    # Fetch the cursor page twice
    ra = await client.get(
        f"/audit/events?cursor={cursor}&limit=2",
        headers=operator_headers,
    )
    rb = await client.get(
        f"/audit/events?cursor={cursor}&limit=2",
        headers=operator_headers,
    )

    assert ra.status_code == rb.status_code == 200
    assert [e["event_id"] for e in ra.json()["events"]] == \
           [e["event_id"] for e in rb.json()["events"]]


# ── Invalid cursor → HTTP 400 ────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_invalid_cursor_returns_400(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """A cursor that cannot be decoded returns HTTP 400 (M78)."""
    resp = await client.get(
        "/audit/events?cursor=not-valid-base64!!!",
        headers=operator_headers,
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_garbage_base64_cursor_returns_400(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """Valid base64 but not valid JSON cursor → HTTP 400."""
    import base64
    bad = base64.urlsafe_b64encode(b"not-json-at-all").decode()
    resp = await client.get(
        f"/audit/events?cursor={bad}",
        headers=operator_headers,
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_cursor_missing_event_id_field_returns_400(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """Base64-JSON cursor missing required event_id field → HTTP 400."""
    import base64
    import json

    payload = {"occurred_at": "2025-01-01T00:00:00"}  # missing event_id
    bad = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":")).encode()
    ).decode()
    resp = await client.get(
        f"/audit/events?cursor={bad}",
        headers=operator_headers,
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_cursor_invalid_timestamp_returns_400(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """Cursor with a non-parseable occurred_at timestamp → HTTP 400."""
    import base64
    import json

    payload = {"occurred_at": "not-a-timestamp", "event_id": "some-id"}
    bad = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":")).encode()
    ).decode()
    resp = await client.get(
        f"/audit/events?cursor={bad}",
        headers=operator_headers,
    )
    assert resp.status_code == 400


# ── Backward-compatibility ────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_offset_mode_unchanged_when_cursor_absent(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """Offset/page mode is unchanged when cursor is absent (M78 backward compat)."""
    await _seed_events(client, node_payload, 3)

    resp = await client.get(
        "/audit/events?offset=0&limit=10",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert isinstance(body["events"], list)
    assert body["limit"] == 10
    assert body["offset"] == 0
    assert body["next_cursor"] is None


@pytest.mark.asyncio
async def test_cursor_and_page_still_400(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """cursor + page still returns HTTP 400 (M77 guardrail unchanged in M78)."""
    resp = await client.get(
        "/audit/events?cursor=some-cursor&page=2",
        headers=operator_headers,
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_empty_cursor_still_uses_offset_mode(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """Empty cursor is normalised to absent → offset mode, next_cursor null (M78)."""
    await _seed_events(client, node_payload, 2)

    resp = await client.get(
        "/audit/events?cursor=&limit=50",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    assert resp.json()["next_cursor"] is None


# ── Envelope shape in keyset mode ────────────────────────────────────────────


@pytest.mark.asyncio
async def test_keyset_envelope_shape(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """AuditEventPage envelope has expected shape in keyset mode (M78)."""
    await _seed_events(client, node_payload, 4)

    # Get a cursor from page 1
    r1 = await client.get("/audit/events?limit=2", headers=operator_headers)
    cursor = r1.json()["next_cursor"]
    assert cursor is not None

    resp = await client.get(
        f"/audit/events?cursor={cursor}&limit=2",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    body = resp.json()

    assert isinstance(body["events"], list)
    assert isinstance(body["total"], int)
    assert body["limit"] == 2
    assert body["offset"] == 0  # always 0 in keyset mode
    assert "next_cursor" in body


@pytest.mark.asyncio
async def test_keyset_total_reflects_full_filter_count(
    client: AsyncClient,
    node_payload: dict,
    operator_headers: dict,
) -> None:
    """
    `total` in keyset mode reflects all events matching the filter, not just
    those after the cursor — consistent with offset-mode semantics (M78).
    """
    await _seed_events(client, node_payload, 4)

    # Total from offset mode (reference)
    ref = await client.get("/audit/events?limit=200", headers=operator_headers)
    expected_total = ref.json()["total"]

    # Total from keyset mode (page 2)
    r1 = await client.get("/audit/events?limit=2", headers=operator_headers)
    cursor = r1.json()["next_cursor"]
    assert cursor is not None

    r2 = await client.get(
        f"/audit/events?cursor={cursor}&limit=2",
        headers=operator_headers,
    )
    assert r2.status_code == 200
    assert r2.json()["total"] == expected_total
