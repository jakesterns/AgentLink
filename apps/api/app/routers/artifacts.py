"""
AgentLink API — /artifacts router (M13/M15/M22)

Provides artifact metadata and payload retrieval endpoints.

Endpoint summary:
  GET /artifacts/{artifact_id}          → artifact metadata (no payload content)
  GET /artifacts/{artifact_id}/payload  → raw payload content

Storage modes:
  inline   — payload stored in the database; returned directly by
             GET /tasks/{id}/artifacts without visiting this router.
  file     — payload stored on the filesystem; clients must call
             GET /artifacts/{id}/payload to retrieve it.
  expired  — payload has been cleaned up by the retention sweep (M22).
             Metadata row is preserved. GET /payload returns 410 Gone.

The /payload endpoint honours the artifact's mime_type when setting the
Content-Type response header, allowing browsers to render or download the
content correctly (e.g. application/json, text/markdown, image/png).

Auth:
  Currently unauthenticated — same posture as GET /tasks/{id}/artifacts.
  TODO (Phase 16): Require node or operator JWT; apply privacy_class checks.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import OperatorContext, require_auth_or_demo
from app.database import get_db
from app.db.repository import ArtifactRepository, TaskRepository
from app.models.task import Artifact
from app.services.artifact_store import ArtifactStore, get_artifact_store, FILE, EXPIRED

router = APIRouter()


def get_artifact_repo(
    session: Annotated[AsyncSession, Depends(get_db)],
) -> ArtifactRepository:
    return ArtifactRepository(session)


def get_task_repo(
    session: Annotated[AsyncSession, Depends(get_db)],
) -> TaskRepository:
    return TaskRepository(session)


# ── Metadata ──────────────────────────────────────────────────────────────────


@router.get("/{artifact_id}", response_model=Artifact)
async def get_artifact(
    artifact_id: str,
    artifact_repo: Annotated[ArtifactRepository, Depends(get_artifact_repo)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    auth: Annotated[OperatorContext | None, Depends(require_auth_or_demo)] = None,
) -> Artifact:
    """
    Return full artifact metadata for a given artifact ID.

    Returns all fields including storage_mode, mime_type, size_bytes,
    produced_by_node_id, and timestamps. The payload field follows the
    same rules as GET /tasks/{id}/artifacts:
      - Inline artifacts:   payload is populated.
      - File-backed:        payload is null; uri points to /payload endpoint.
      - Expired (M22):      payload is null, uri is null; storage_mode="expired".

    Returns 404 if the artifact does not exist.
    """
    artifact = await artifact_repo.get_artifact_model(artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail=f"Artifact {artifact_id!r} not found")
    # Org scoping through parent task
    if auth and artifact.task_id:
        task = await task_repo.get(artifact.task_id)
        if task and task.org_id and task.org_id != auth.org_id:
            raise HTTPException(status_code=404, detail=f"Artifact {artifact_id!r} not found")
    return artifact


# ── Payload ───────────────────────────────────────────────────────────────────


@router.get("/{artifact_id}/payload")
async def get_artifact_payload(
    artifact_id: str,
    artifact_repo: Annotated[ArtifactRepository, Depends(get_artifact_repo)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    artifact_store: Annotated[ArtifactStore, Depends(get_artifact_store)],
    auth: Annotated[OperatorContext | None, Depends(require_auth_or_demo)] = None,
) -> Response:
    """
    Retrieve the raw payload for an artifact.

    For inline artifacts, the payload is returned directly from the database.
    For file-backed artifacts, the payload is read from the filesystem path
    stored in the artifact record.

    Returns 410 Gone for artifacts whose payload has been cleaned up by the
    retention sweep (storage_mode="expired"). The artifact metadata row is
    still accessible via GET /artifacts/{id} — only the payload content has
    been removed.

    The response Content-Type is derived from the artifact's mime_type field
    when present (e.g. application/json, text/markdown), falling back to
    text/plain; charset=utf-8.

    Returns 404 if the artifact does not exist.
    Returns 410 if the artifact payload has been expired (M22).
    Returns 500 if a file-backed artifact has no storage_path (data error).
    """
    record = await artifact_repo.get(artifact_id)
    if record is None:
        raise HTTPException(status_code=404, detail=f"Artifact {artifact_id!r} not found")

    # M22: payload has been cleaned up by the retention sweep
    if record.storage_mode == EXPIRED:
        raise HTTPException(
            status_code=410,
            detail=(
                f"Artifact {artifact_id!r} payload has expired and is no longer available. "
                "Artifact metadata is preserved; use GET /artifacts/{id} to retrieve it."
            ),
        )

    if record.storage_mode == FILE:
        if not record.storage_path:
            raise HTTPException(
                status_code=500,
                detail=f"Artifact {artifact_id!r} is file-backed but has no storage path.",
            )
        try:
            content = await artifact_store.read(record.storage_path)
        except FileNotFoundError:
            raise HTTPException(
                status_code=404,
                detail=(
                    f"Artifact {artifact_id!r} payload file not found at "
                    f"{record.storage_path!r}. The file may have been moved or deleted."
                ),
            )
    else:
        content = record.inline_payload or ""

    media_type = record.mime_type or "text/plain; charset=utf-8"
    return Response(content=content, media_type=media_type)
