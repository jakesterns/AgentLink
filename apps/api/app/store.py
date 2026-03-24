"""
AgentLink API — In-Memory Node Store

Phase 2 ephemeral implementation.

The node registry is kept in a module-level dict keyed by node_id.
State is lost on API restart — which is acceptable for local development
and integration testing, but not for production.

TODO (Phase 3 — persistent storage migration):
  - Replace NodeStore with a SQLAlchemy async repository
  - All method signatures below should be preserved as-is to minimise
    churn in routers during the migration
  - Add database migration via Alembic
  - Add Redis for presence/heartbeat TTL tracking

Architectural note:
  This module intentionally does NOT import FastAPI or Pydantic. It is a
  pure Python data store. This keeps the migration path clean — swapping the
  implementation does not require touching router code.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from .models.enums import NodeStatus, PrivacyClass
from .models.node import CapabilitySummary, Node


def _empty_capabilities() -> CapabilitySummary:
    return CapabilitySummary(
        capabilities=[],
        last_updated=datetime.now(timezone.utc),
    )


class NodeStore:
    """
    In-memory registry of enrolled nodes.

    Thread safety: FastAPI uses async handlers; this store is accessed
    within a single-threaded event loop, so no locking is needed here.
    For a multi-worker deployment, replace with a database-backed store.
    """

    def __init__(self) -> None:
        self._nodes: dict[str, Node] = {}

    # ─────────────────────────────────────────────
    # Writes
    # ─────────────────────────────────────────────

    def upsert(self, node: Node) -> None:
        """Insert or replace a node record."""
        self._nodes[node.node_id] = node

    def update_heartbeat(self, node_id: str, timestamp: datetime) -> Optional[Node]:
        """
        Record a heartbeat for an enrolled node.

        Updates last_heartbeat, sets status to online, and bumps updated_at.
        Returns the updated node, or None if the node is not found.
        """
        node = self._nodes.get(node_id)
        if node is None:
            return None

        updated = node.model_copy(
            update={
                "last_heartbeat": timestamp,
                "status": NodeStatus.online,
                "updated_at": datetime.now(timezone.utc),
            }
        )
        self._nodes[node_id] = updated
        return updated

    # ─────────────────────────────────────────────
    # Reads
    # ─────────────────────────────────────────────

    def get(self, node_id: str) -> Optional[Node]:
        """Return a node by ID, or None if not found."""
        return self._nodes.get(node_id)

    def list_all(self) -> list[Node]:
        """Return all enrolled nodes, ordered by creation time."""
        return sorted(self._nodes.values(), key=lambda n: n.created_at)

    def count(self) -> int:
        return len(self._nodes)

    def exists(self, node_id: str) -> bool:
        return node_id in self._nodes


# Module-level singleton.
# TODO (Phase 3): Replace with dependency-injected async SQLAlchemy session.
node_store = NodeStore()
