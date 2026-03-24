"""
AgentLink API — audit query ordering and pagination stability tests (M73)

Tests GET /audit/events ordering determinism:
  - Primary sort: occurred_at DESC (newest first)
  - Secondary sort: event_id DESC (deterministic tie-break for equal timestamps)
  - Repeated reads under identical timestamps return the same event_id order
  - Page boundaries are stable when multiple events share the same occurred_at
  - No events are skipped or duplicated across page 1 + page 2 under tied timestamps
  - Existing filter and pagination semantics are unchanged

Run: pytest apps/api/tests/test_audit_ordering.py -v
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.repository import AuditRepository
from app.models.audit import AuditEvent
from app.models.enums import AuditAction


# ── Helpers ───────────────────────────────────────────────────────────────────


def _make_event(
    event_id: str,
    occurred_at: datetime,
    action: AuditAction = AuditAction.node_linked,
) -> AuditEvent:
    """Build a minimal AuditEvent with a controlled event_id and occurred_at."""
    return AuditEvent(
        event_id=event_id,
        action=action,
        node_id="control_plane",
        actor_id="test-actor",
        actor_type="system",
        resource_id=None,
        resource_type=None,
        outcome="success",
        description="ordering test event",
        metadata=None,
        occurred_at=occurred_at,
        correlation_id=None,
    )


async def _insert_events(repo: AuditRepository, events: list[AuditEvent]) -> None:
    """Persist a list of audit events via the repository."""
    for event in events:
        await repo.create(event)


# ── Ordering: distinct timestamps ─────────────────────────────────────────────


@pytest.mark.asyncio
async def test_distinct_timestamps_newest_first(
    client: AsyncClient,
    db_session: AsyncSession,
    operator_headers: dict,
) -> None:
    """Events with distinct occurred_at are returned newest-first."""
    repo = AuditRepository(db_session)
    t_base = datetime(2025, 1, 1, 12, 0, 0, tzinfo=timezone.utc)

    events = [
        _make_event("ord-distinct-old", t_base.replace(minute=0)),
        _make_event("ord-distinct-mid", t_base.replace(minute=1)),
        _make_event("ord-distinct-new", t_base.replace(minute=2)),
    ]
    await _insert_events(repo, events)

    resp = await client.get("/audit/events?actor_id=test-actor", headers=operator_headers)
    assert resp.status_code == 200
    returned_ids = [e["event_id"] for e in resp.json()["events"]]

    # newest (minute=2) must appear before older ones
    assert returned_ids.index("ord-distinct-new") < returned_ids.index("ord-distinct-mid")
    assert returned_ids.index("ord-distinct-mid") < returned_ids.index("ord-distinct-old")


# ── Ordering: tied timestamps use event_id DESC tie-break ─────────────────────


@pytest.mark.asyncio
async def test_tied_timestamps_sorted_event_id_desc(
    client: AsyncClient,
    db_session: AsyncSession,
    operator_headers: dict,
) -> None:
    """
    Events with identical occurred_at are returned in event_id DESC order.

    Uses crafted event_ids with known lexicographic ordering so the expected
    sort direction can be asserted directly.
    """
    repo = AuditRepository(db_session)
    tie_time = datetime(2025, 6, 15, 9, 0, 0, tzinfo=timezone.utc)

    # Lexicographic order: "zzz" > "mmm" > "aaa"
    events = [
        _make_event("tie-aaa-event", tie_time),
        _make_event("tie-mmm-event", tie_time),
        _make_event("tie-zzz-event", tie_time),
    ]
    await _insert_events(repo, events)

    resp = await client.get(
        "/audit/events?actor_id=test-actor",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    returned_ids = [e["event_id"] for e in resp.json()["events"]]

    # Verify all three are present
    for eid in ("tie-zzz-event", "tie-mmm-event", "tie-aaa-event"):
        assert eid in returned_ids

    # Verify the tie-break ordering: zzz > mmm > aaa (event_id DESC)
    assert returned_ids.index("tie-zzz-event") < returned_ids.index("tie-mmm-event")
    assert returned_ids.index("tie-mmm-event") < returned_ids.index("tie-aaa-event")


# ── Stability: repeated reads return the same order ───────────────────────────


@pytest.mark.asyncio
async def test_repeated_reads_stable_order_distinct_timestamps(
    client: AsyncClient,
    operator_headers: dict,
) -> None:
    """
    Two back-to-back reads with distinct timestamps return the same event_id sequence.
    """
    resp1 = await client.get("/audit/events?limit=50", headers=operator_headers)
    resp2 = await client.get("/audit/events?limit=50", headers=operator_headers)

    assert resp1.status_code == resp2.status_code == 200
    ids1 = [e["event_id"] for e in resp1.json()["events"]]
    ids2 = [e["event_id"] for e in resp2.json()["events"]]

    assert ids1 == ids2, "repeated reads must return the same event order"


@pytest.mark.asyncio
async def test_repeated_reads_stable_order_tied_timestamps(
    client: AsyncClient,
    db_session: AsyncSession,
    operator_headers: dict,
) -> None:
    """
    Two back-to-back reads with tied occurred_at timestamps return the same order (M73).

    This is the core regression test for M73: without the event_id tie-break the
    DB planner may return different row orderings on repeated reads for tied rows.
    """
    repo = AuditRepository(db_session)
    tie_time = datetime(2025, 3, 10, 8, 30, 0, tzinfo=timezone.utc)

    # Insert 8 events with identical occurred_at
    events = [
        _make_event(f"stable-tie-{i:04d}", tie_time)
        for i in range(8)
    ]
    await _insert_events(repo, events)

    resp1 = await client.get(
        "/audit/events?actor_id=test-actor&limit=8",
        headers=operator_headers,
    )
    resp2 = await client.get(
        "/audit/events?actor_id=test-actor&limit=8",
        headers=operator_headers,
    )

    assert resp1.status_code == resp2.status_code == 200
    ids1 = [e["event_id"] for e in resp1.json()["events"]]
    ids2 = [e["event_id"] for e in resp2.json()["events"]]

    assert len(ids1) == 8
    assert ids1 == ids2, "repeated reads under tied timestamps must return the same order"


# ── Stability: page boundaries under tied timestamps ─────────────────────────


@pytest.mark.asyncio
async def test_page_boundary_stable_tied_timestamps(
    client: AsyncClient,
    db_session: AsyncSession,
    operator_headers: dict,
) -> None:
    """
    Page 1 + page 2 together cover all events exactly once when occurred_at is tied.

    Without a deterministic tie-break, equal-timestamp events at a page boundary
    may appear on both pages (duplicated) or on neither page (skipped).
    """
    repo = AuditRepository(db_session)
    tie_time = datetime(2025, 4, 20, 15, 0, 0, tzinfo=timezone.utc)

    n = 6
    events = [
        _make_event(f"boundary-tie-{i:04d}", tie_time)
        for i in range(n)
    ]
    await _insert_events(repo, events)

    page1 = await client.get(
        "/audit/events?actor_id=test-actor&limit=3&offset=0",
        headers=operator_headers,
    )
    page2 = await client.get(
        "/audit/events?actor_id=test-actor&limit=3&offset=3",
        headers=operator_headers,
    )

    assert page1.status_code == page2.status_code == 200
    ids1 = {e["event_id"] for e in page1.json()["events"]}
    ids2 = {e["event_id"] for e in page2.json()["events"]}

    all_inserted_ids = {f"boundary-tie-{i:04d}" for i in range(n)}

    # No duplicates between pages
    assert ids1.isdisjoint(ids2), "pages must not overlap: same event appeared on both pages"

    # Together they cover all inserted events exactly once
    assert ids1 | ids2 == all_inserted_ids, (
        "pages must cover all events: some events were skipped or duplicated"
    )


@pytest.mark.asyncio
async def test_page_boundary_repeated_reads_consistent(
    client: AsyncClient,
    db_session: AsyncSession,
    operator_headers: dict,
) -> None:
    """
    Repeated reads of the same page return the same event_ids under tied timestamps.
    """
    repo = AuditRepository(db_session)
    tie_time = datetime(2025, 5, 5, 12, 0, 0, tzinfo=timezone.utc)

    events = [
        _make_event(f"pg-rep-{i:04d}", tie_time)
        for i in range(6)
    ]
    await _insert_events(repo, events)

    # Read page 1 twice
    p1a = await client.get(
        "/audit/events?actor_id=test-actor&limit=3&offset=0",
        headers=operator_headers,
    )
    p1b = await client.get(
        "/audit/events?actor_id=test-actor&limit=3&offset=0",
        headers=operator_headers,
    )

    assert p1a.status_code == p1b.status_code == 200
    ids_a = [e["event_id"] for e in p1a.json()["events"]]
    ids_b = [e["event_id"] for e in p1b.json()["events"]]

    assert ids_a == ids_b, "repeated reads of the same page must return the same order"


# ── Total count unaffected by ordering change ─────────────────────────────────


@pytest.mark.asyncio
async def test_total_count_unaffected_by_tie_break(
    client: AsyncClient,
    db_session: AsyncSession,
    operator_headers: dict,
) -> None:
    """
    AuditEventPage.total is unaffected by the secondary sort key (M73).

    The tie-break is ORDER BY only — it does not filter rows, so total must
    equal the number of inserted events regardless of timestamp distribution.
    """
    repo = AuditRepository(db_session)
    tie_time = datetime(2025, 7, 1, 0, 0, 0, tzinfo=timezone.utc)

    n = 5
    events = [
        _make_event(f"count-tie-{i:04d}", tie_time)
        for i in range(n)
    ]
    await _insert_events(repo, events)

    resp = await client.get(
        "/audit/events?actor_id=test-actor",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == n
    assert len(body["events"]) == n


# ── Mixed timestamps: tie + distinct in same result set ───────────────────────


@pytest.mark.asyncio
async def test_mixed_timestamps_ordering(
    client: AsyncClient,
    db_session: AsyncSession,
    operator_headers: dict,
) -> None:
    """
    Events with a mix of tied and distinct timestamps are correctly sorted:
    distinct ones first by occurred_at DESC, ties resolved by event_id DESC.
    """
    repo = AuditRepository(db_session)
    t_newer = datetime(2025, 8, 1, 10, 0, 0, tzinfo=timezone.utc)
    t_tied  = datetime(2025, 8, 1,  9, 0, 0, tzinfo=timezone.utc)
    t_older = datetime(2025, 8, 1,  8, 0, 0, tzinfo=timezone.utc)

    events = [
        _make_event("mix-newer-only", t_newer),
        _make_event("mix-tied-zzz",   t_tied),
        _make_event("mix-tied-aaa",   t_tied),
        _make_event("mix-older-only", t_older),
    ]
    await _insert_events(repo, events)

    resp = await client.get(
        "/audit/events?actor_id=test-actor",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    returned_ids = [e["event_id"] for e in resp.json()["events"]]

    for eid in ("mix-newer-only", "mix-tied-zzz", "mix-tied-aaa", "mix-older-only"):
        assert eid in returned_ids

    # Distinct timestamps: newer > tied > older
    assert returned_ids.index("mix-newer-only") < returned_ids.index("mix-tied-zzz")
    assert returned_ids.index("mix-tied-zzz") < returned_ids.index("mix-older-only")
    assert returned_ids.index("mix-tied-aaa") < returned_ids.index("mix-older-only")

    # Within the tie: zzz > aaa (event_id DESC)
    assert returned_ids.index("mix-tied-zzz") < returned_ids.index("mix-tied-aaa")
