"""
AgentLink API — in-memory WebSocket connection manager.

Tracks one live WebSocket connection per node (keyed by node_id).
Used by the WS router to register connections and by the task router
to push real-time dispatch notifications to connected nodes.

Design notes:
  - Single-server only (no Redis pub/sub). Good enough for MVP.
  - All operations are best-effort: notify_node() swallows send errors and
    removes the stale connection so the next heartbeat/poll-cycle recovers.
  - If a node reconnects while already connected, the old socket is closed
    and replaced (prevents duplicate connections from reconnect races).
  - Thread/task safety: all callers are async; the dict is mutated only
    from the asyncio event loop, so no lock is needed for FastAPI.
"""

from __future__ import annotations

from fastapi import WebSocket


class ConnectionManager:
    """Manages active node WebSocket connections."""

    def __init__(self) -> None:
        self._connections: dict[str, WebSocket] = {}

    async def connect(self, node_id: str, ws: WebSocket) -> None:
        """Accept a new connection for node_id, closing any previous one."""
        old = self._connections.get(node_id)
        if old is not None:
            try:
                await old.close(code=1001)
            except Exception:
                pass
        self._connections[node_id] = ws

    def disconnect(self, node_id: str) -> None:
        """Remove the connection for node_id (idempotent)."""
        self._connections.pop(node_id, None)

    async def notify_node(self, node_id: str, payload: dict) -> bool:
        """
        Send a JSON payload to node_id if it is connected.

        Returns True if the message was sent, False if the node is not
        connected or the send failed (connection silently removed).
        """
        ws = self._connections.get(node_id)
        if ws is None:
            return False
        try:
            await ws.send_json(payload)
            return True
        except Exception:
            self.disconnect(node_id)
            return False

    def connected_node_ids(self) -> list[str]:
        """Return the list of currently connected node IDs."""
        return list(self._connections.keys())

    def is_connected(self, node_id: str) -> bool:
        return node_id in self._connections
