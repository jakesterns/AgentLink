"""
AgentLink API — WebSocket dispatch channel for nodes

Provides a persistent WebSocket connection per node for real-time
task-available notifications. This is a low-latency supplement to the
existing HTTP task-poll loop — the authoritative task lifecycle still
lives in HTTP (claim, result, etc.).

Endpoint:
  WS /nodes/{node_id}/ws?token=<node_jwt>

Authentication:
  Token passed as ?token= query param because WebSocket upgrade requests
  cannot carry custom headers in most environments (browsers, ws library).

Message protocol (server → node):
  {"type": "task_available", "task_id": "<id>", "node_id": "<id>"}
  {"type": "ping"}

Message protocol (node → server):
  {"type": "pong"}
  {"type": "ping"}     (node-initiated keepalive, server ignores)

Lifecycle:
  1. Client sends WS upgrade with ?token= query param.
  2. Server validates token; rejects with 4401/4403 close codes on failure.
  3. On connect, server registers the socket in ConnectionManager.
  4. Server listens for incoming frames (pong / ping) in a loop.
  5. On disconnect or any error, server removes the connection.

The stale-node detector continues to mark nodes offline based on missed
HTTP heartbeats — WebSocket connectivity is not a liveness signal.
"""

import logging

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect, status

from app.auth import decode_node_token
from app.connection_manager import ConnectionManager
from app.database import AsyncSessionLocal
from app.db.repository import AuditRepository
from app.models.enums import AuditAction
from app.services import audit as audit_svc

logger = logging.getLogger(__name__)

router = APIRouter()


def _get_manager(request: Request) -> ConnectionManager:
    return request.app.state.connection_manager


@router.websocket("/{node_id}/ws")
async def node_ws(
    node_id: str,
    websocket: WebSocket,
) -> None:
    """
    Real-time dispatch channel for a node.

    The node authenticates by passing its JWT as ?token= in the URL.
    The server keeps the connection open, sends task_available notifications,
    and responds to ping frames.
    """
    # ── Auth: validate token before accepting the handshake ────────────────
    token = websocket.query_params.get("token")
    if not token:
        await websocket.close(code=4403, reason="Missing token query param")
        return

    try:
        authenticated_node_id = decode_node_token(token)
    except Exception:
        await websocket.close(code=4401, reason="Invalid or expired token")
        return

    if authenticated_node_id != node_id:
        await websocket.close(code=4403, reason="Token node_id does not match path node_id")
        return

    # ── Accept and register ────────────────────────────────────────────────
    await websocket.accept()
    manager: ConnectionManager = websocket.app.state.connection_manager
    await manager.connect(node_id, websocket)
    logger.info("node %s connected via WebSocket", node_id)

    # Short-lived session: avoids holding an open DB connection for the full
    # duration of the WebSocket (which may last minutes or hours).
    async with AsyncSessionLocal() as _session:
        await audit_svc.emit(
            AuditRepository(_session),
            action=AuditAction.node_connected,
            actor_id=node_id,
            actor_type="node",
            node_id=node_id,
            resource_id=node_id,
            resource_type="node",
            description=f"Node {node_id!r} connected via WebSocket",
        )

    # ── Message loop ───────────────────────────────────────────────────────
    try:
        while True:
            # Receive frames; this keeps the connection alive and lets us
            # handle ping/pong from the node side.
            data = await websocket.receive_json()
            msg_type = data.get("type")

            if msg_type == "ping":
                await websocket.send_json({"type": "pong"})
            # "pong" and other messages are silently ignored

    except WebSocketDisconnect:
        logger.info("node %s WebSocket disconnected", node_id)
    except Exception as exc:
        logger.warning("node %s WebSocket error: %s", node_id, exc)
    finally:
        manager.disconnect(node_id)
        async with AsyncSessionLocal() as _session:
            await audit_svc.emit(
                AuditRepository(_session),
                action=AuditAction.node_disconnected,
                actor_id=node_id,
                actor_type="node",
                node_id=node_id,
                resource_id=node_id,
                resource_type="node",
                description=f"Node {node_id!r} disconnected from WebSocket",
            )
