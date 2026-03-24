"""
AgentLink API — artifact storage abstraction (M13/M22)

Decides whether an artifact payload is stored inline in the database or
written to the local filesystem, based on a configurable size threshold.

Storage modes
─────────────
  inline  Payload stored directly in the ArtifactRecord.inline_payload column.
          Keeps the result submission atomic — no filesystem I/O required.
          Suitable for small text / JSON / markdown results (≤ 32 KB default).

  file     Payload written to ARTIFACT_STORAGE_DIR/{artifact_id}.
           The database record stores only the file path; the payload is
           retrieved on demand via GET /artifacts/{artifact_id}/payload.
           Keeps database rows small for large outputs (log bundles, datasets,
           base64-encoded images).

  expired  Payload removed by the artifact retention sweep (M22).
           Metadata row preserved; inline_payload and storage_path are null.
           GET /artifacts/{id}/payload returns 410 Gone.

Retention (M22)
───────────────
  ARTIFACT_DEFAULT_RETENTION_DAYS (default: 30): days before payload expiry.
  Set to 0 to never auto-expire artifacts.
  ARTIFACT_CLEANUP_INTERVAL_S (default: 3600): how often the cleanup task runs.

Threshold
─────────
  Size is measured as the UTF-8 byte length of the payload string.
  Binary artifacts should be base64-encoded by the producing node before
  submission, so that byte counting is consistent with text payloads.

  Default threshold: 32 KB (ARTIFACT_INLINE_MAX_BYTES setting).
  Set to 0 to force all artifacts to file storage.
  Set to a very large value to force all artifacts inline (not recommended
  for production with large payloads).

Dependency injection
────────────────────
  ArtifactStore is injected into FastAPI handlers via get_artifact_store().
  Override this dependency in tests to control the storage directory.
"""

from __future__ import annotations

from pathlib import Path
from typing import Literal

StorageMode = Literal["inline", "file", "expired"]

INLINE: StorageMode = "inline"
FILE: StorageMode = "file"
# Payload removed by retention cleanup; metadata row is preserved (M22).
EXPIRED: StorageMode = "expired"


class ArtifactStore:
    """
    Routes artifact payloads to inline DB storage or local file storage
    based on a configurable UTF-8 byte threshold.

    Thread-safe for concurrent reads. Writes use standard file I/O and
    are safe in single-process deployments; a shared filesystem or object
    store would be required for multi-process deployments.
    """

    def __init__(self, inline_max_bytes: int, storage_dir: Path) -> None:
        self.inline_max_bytes = inline_max_bytes
        self.storage_dir = storage_dir

    def storage_mode(self, payload: str | None) -> StorageMode:
        """
        Determine the appropriate storage mode for a given payload.

        Returns INLINE if:
          - payload is None or empty (nothing to store externally)
          - payload UTF-8 byte length ≤ inline_max_bytes

        Returns FILE if:
          - payload UTF-8 byte length > inline_max_bytes
        """
        if not payload:
            return INLINE
        return INLINE if len(payload.encode("utf-8")) <= self.inline_max_bytes else FILE

    async def write(self, artifact_id: str, payload: str) -> str:
        """
        Write a payload to the filesystem.

        Creates artifact_storage_dir and any parents if they do not exist.
        Returns the absolute path to the written file, which is stored in
        the ArtifactRecord.storage_path column.

        Only called for FILE-mode artifacts.
        """
        self.storage_dir.mkdir(parents=True, exist_ok=True)
        path = self.storage_dir / artifact_id
        path.write_text(payload, encoding="utf-8")
        return str(path.resolve())

    async def read(self, storage_path: str) -> str:
        """
        Read a payload from the filesystem.

        Raises FileNotFoundError if the file has been moved or deleted.
        Callers should convert this to a 404 HTTP response.
        """
        return Path(storage_path).read_text(encoding="utf-8")

    async def delete(self, storage_path: str) -> None:
        """
        Remove a payload file from the filesystem (M22 — retention cleanup).

        Silently ignores FileNotFoundError so the cleanup sweep is idempotent:
        calling delete() on an already-removed file is not an error.
        """
        try:
            Path(storage_path).unlink()
        except FileNotFoundError:
            pass


# ── FastAPI dependency ────────────────────────────────────────────────────────


def get_artifact_store() -> ArtifactStore:
    """
    FastAPI dependency: returns the configured ArtifactStore singleton.

    Reads settings on every call (not cached) so that test overrides and
    env-var changes take effect without restart. The ArtifactStore object
    itself is lightweight (no open file handles or connections).
    """
    from app.settings import settings  # deferred to avoid circular import at module load

    return ArtifactStore(
        inline_max_bytes=settings.artifact_inline_max_bytes,
        storage_dir=Path(settings.artifact_storage_dir),
    )
