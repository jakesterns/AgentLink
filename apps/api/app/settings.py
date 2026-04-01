"""
AgentLink API — settings

Loads configuration from environment variables and .env file.
All app code should import from here rather than reading os.environ directly.

Environment variables:
  API_SECRET_KEY            Secret for HMAC-SHA256 JWT signing (required in production)
  NODE_TOKEN_EXPIRE_DAYS    How long node tokens are valid (default: 30)
  API_ENV                   Runtime environment: development | production (default: development)
  DATABASE_URL              Async SQLAlchemy database URL (Milestone 3)
  STALE_NODE_THRESHOLD_S    Seconds without heartbeat before a node is marked offline (default: 90)
  STALE_CHECK_INTERVAL_S    How often the stale-node detector runs in seconds (default: 60)

TODO (post-MVP):
  - Add REDIS_URL once pub/sub and presence TTL is implemented
  - Add ALLOWED_ORIGINS for CORS restriction
  - Use a secrets manager in production instead of env var for API_SECRET_KEY
"""

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # JWT signing key — must be changed from default in production.
    # TODO (post-MVP): Load from a secrets manager, not a plain env var.
    api_secret_key: str = "dev-secret-change-in-production"

    # Operator API key — presented at POST /operator/login to exchange for a JWT.
    # Shared across all operators in M7 (single-key model).
    # TODO (Phase 8): Per-user credentials with RBAC roles.
    operator_api_key: str = "dev-operator-key-change-in-production"

    # How many hours an operator session JWT is valid.
    operator_token_expire_hours: int = 8

    # How many days a node enrollment token is valid.
    node_token_expire_days: int = 30

    # Runtime environment.
    api_env: str = "development"

    # Auth posture for read endpoints (Phase 4).
    # When True (production default): all resource list/detail endpoints require
    # a valid operator JWT.  Unauthenticated requests receive 401.
    # When False (demo mode): list/detail endpoints are publicly readable,
    # but org-scoping still applies when a token IS provided.
    # Set REQUIRE_AUTH_FOR_READS=false in .env for open demo setups.
    require_auth_for_reads: bool = True

    # Database (Milestone 3)
    # asyncpg driver for Postgres, aiosqlite for SQLite (tests).
    # Postgres format: postgresql+asyncpg://user:pass@host:5432/dbname
    # SQLite format:   sqlite+aiosqlite:///./agentlink.db
    database_url: str = "postgresql+asyncpg://agentlink:agentlink@localhost:5432/agentlink_dev"

    # Stale-node detection (Milestone 3)
    # A node is marked offline if its last heartbeat is older than this threshold.
    # Must be > heartbeat interval (default 30s) with some margin.
    stale_node_threshold_s: int = 90   # 3 × 30s heartbeat interval

    # How often the background stale-node detector polls the database.
    stale_check_interval_s: int = 60

    # Policy deny rules (Milestone 9)
    # Comma-separated list of task_type values that are unconditionally blocked.
    # Example: BLOCKED_TASK_TYPES=shell_exec,jailbreak
    blocked_task_types: list[str] = []

    # Artifact storage (Milestone 13)
    # Artifacts whose payload (UTF-8 bytes) is at or below this threshold are
    # stored inline in the database. Larger artifacts are written to the
    # filesystem at artifact_storage_dir and the DB record stores the path.
    # Default: 32 KB. Override with ARTIFACT_INLINE_MAX_BYTES.
    artifact_inline_max_bytes: int = 32_768  # 32 KB

    # Root directory for file-backed artifact payloads.
    # Created automatically on startup if it does not exist.
    # Override with ARTIFACT_STORAGE_DIR.
    artifact_storage_dir: str = "./artifact_data"

    # Retry backoff (Milestone 19)
    # Base delay in seconds for exponential backoff on transient task failures.
    # Formula: min(base_delay * 2^(attempt_count - 1), max_delay)
    # Examples with defaults: attempt 1 → 30s, 2 → 60s, 3 → 120s, 4 → 240s, 5+ → 300s
    # Override with RETRY_BASE_DELAY_SECONDS / RETRY_MAX_DELAY_SECONDS.
    retry_base_delay_seconds: int = 30
    retry_max_delay_seconds: int = 300

    # Artifact retention (Milestone 22)
    # How many days file-backed and inline artifact payloads are retained.
    # After this period the cleanup task removes the payload and marks the
    # artifact record as storage_mode="expired". Metadata is never deleted.
    # Set to 0 to disable automatic expiry (artifacts are kept indefinitely).
    # Overridable via ARTIFACT_DEFAULT_RETENTION_DAYS env var.
    artifact_default_retention_days: int = 30

    # How often the artifact cleanup background task runs (seconds).
    # Default: 3600 (1 hour). Lower values increase precision at the cost of
    # more frequent DB scans. Override via ARTIFACT_CLEANUP_INTERVAL_S.
    artifact_cleanup_interval_s: int = 3600


# Module-level singleton — import this everywhere config is needed.
settings = Settings()
