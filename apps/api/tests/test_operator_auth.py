"""
AgentLink API — M21 operator session tests

Covers the full operator session lifecycle:
  1.  Login with correct credentials → token + expires_at
  2.  Login with wrong api_key → 401
  3.  Refresh with valid token → new token, new expiry
  4.  Refresh with expired token → 401
  5.  Refresh with a node token → 401 (type confusion guard)
  6.  Logout with valid token → 204; token subsequently rejected (401)
  7.  Denylist: logout denylists jti; same token rejected on protected route
  8.  Logout with already-expired token → 204 (graceful, no error)
  9.  Logout twice (idempotent) → 204 both times; token already gone
  10. Protected route with valid token → 200
  11. Protected route without token → 401
  12. Protected route with node-type token → 401
  13. Login emits correct operator_id in response
  14. Refresh returns same operator_id as the original token

Run: pytest apps/api/tests/test_operator_auth.py -v
"""

import pytest
from datetime import datetime, timedelta, timezone
from httpx import AsyncClient
import jwt

from app.settings import settings
from app.auth import _ALGORITHM, _OPERATOR_TOKEN_TYPE

# ── Constants ──────────────────────────────────────────────────────────────────

DEV_KEY = "dev-operator-key-change-in-production"
WRONG_KEY = "wrong-key"
OPERATOR_ID = "test-alice"

# ── Helpers ────────────────────────────────────────────────────────────────────


def _make_expired_operator_token(operator_id: str = OPERATOR_ID) -> str:
    """Mint an operator token that is already expired (exp in the past)."""
    import uuid
    now = datetime.now(timezone.utc)
    payload = {
        "sub": operator_id,
        "type": _OPERATOR_TOKEN_TYPE,
        "iat": now - timedelta(hours=10),
        "exp": now - timedelta(hours=2),
        "jti": uuid.uuid4().hex,
    }
    return jwt.encode(payload, settings.api_secret_key, algorithm=_ALGORITHM)


def _make_node_token(node_id: str = "test-node-001") -> str:
    """Mint a node-type token (should NOT be accepted on operator endpoints)."""
    now = datetime.now(timezone.utc)
    payload = {
        "sub": node_id,
        "type": "node_session",
        "iat": now,
        "exp": now + timedelta(days=30),
    }
    return jwt.encode(payload, settings.api_secret_key, algorithm=_ALGORITHM)


async def _login(client: AsyncClient, operator_id: str = OPERATOR_ID) -> dict:
    """Perform a login and return the parsed response JSON."""
    resp = await client.post(
        "/operator/login",
        json={"operator_id": operator_id, "api_key": DEV_KEY},
    )
    assert resp.status_code == 200, f"login failed: {resp.text}"
    return resp.json()


# ── 1. Login success ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_login_success(client: AsyncClient) -> None:
    data = await _login(client)
    assert data["operator_id"] == OPERATOR_ID
    assert "token" in data
    assert "expires_at" in data
    # Token should be decodable and carry the right claims
    payload = jwt.decode(
        data["token"], settings.api_secret_key, algorithms=[_ALGORITHM]
    )
    assert payload["sub"] == OPERATOR_ID
    assert payload["type"] == _OPERATOR_TOKEN_TYPE
    assert "jti" in payload  # M21: unique token ID present


# ── 2. Login with wrong api_key ───────────────────────────────────────────────


@pytest.mark.asyncio
async def test_login_wrong_key(client: AsyncClient) -> None:
    resp = await client.post(
        "/operator/login",
        json={"operator_id": OPERATOR_ID, "api_key": WRONG_KEY},
    )
    assert resp.status_code == 401


# ── 3. Refresh with valid token ───────────────────────────────────────────────


@pytest.mark.asyncio
async def test_refresh_success(client: AsyncClient) -> None:
    login_data = await _login(client)
    original_token = login_data["token"]
    original_exp = login_data["expires_at"]

    resp = await client.post(
        "/operator/refresh",
        headers={"Authorization": f"Bearer {original_token}"},
    )
    assert resp.status_code == 200
    data = resp.json()

    # Returns same shape as login
    assert data["operator_id"] == OPERATOR_ID
    assert "token" in data
    assert "expires_at" in data

    # New token is different from the old one
    assert data["token"] != original_token

    # New token has a fresh expiry (≥ original expiry)
    new_exp = datetime.fromisoformat(data["expires_at"].replace("Z", "+00:00"))
    orig_exp = datetime.fromisoformat(original_exp.replace("Z", "+00:00"))
    assert new_exp >= orig_exp

    # New token carries a different jti
    old_payload = jwt.decode(original_token, settings.api_secret_key, algorithms=[_ALGORITHM])
    new_payload = jwt.decode(data["token"], settings.api_secret_key, algorithms=[_ALGORITHM])
    assert new_payload["jti"] != old_payload["jti"]


# ── 4. Refresh with expired token ────────────────────────────────────────────


@pytest.mark.asyncio
async def test_refresh_with_expired_token(client: AsyncClient) -> None:
    expired_token = _make_expired_operator_token()
    resp = await client.post(
        "/operator/refresh",
        headers={"Authorization": f"Bearer {expired_token}"},
    )
    assert resp.status_code == 401


# ── 5. Refresh with node token ────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_refresh_with_node_token(client: AsyncClient) -> None:
    node_token = _make_node_token()
    resp = await client.post(
        "/operator/refresh",
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert resp.status_code == 401


# ── 6. Logout → token rejected ───────────────────────────────────────────────


@pytest.mark.asyncio
async def test_logout_token_subsequently_rejected(client: AsyncClient) -> None:
    login_data = await _login(client)
    token = login_data["token"]

    # Token works before logout
    pre_resp = await client.get(
        "/audit/events", headers={"Authorization": f"Bearer {token}"}
    )
    assert pre_resp.status_code == 200

    # Logout
    logout_resp = await client.post(
        "/operator/logout",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert logout_resp.status_code == 204

    # Token rejected after logout
    post_resp = await client.get(
        "/audit/events", headers={"Authorization": f"Bearer {token}"}
    )
    assert post_resp.status_code == 401
    assert "revoked" in post_resp.json()["detail"].lower()


# ── 7. Denylist: jti check on protected route ─────────────────────────────────


@pytest.mark.asyncio
async def test_logout_denylists_jti(client: AsyncClient) -> None:
    login_data = await _login(client)
    token = login_data["token"]

    await client.post(
        "/operator/logout",
        headers={"Authorization": f"Bearer {token}"},
    )

    # Any protected endpoint should reject the denylisted token
    for endpoint in [
        "/audit/events",
        "/operator/refresh",
    ]:
        resp = await client.get(
            endpoint, headers={"Authorization": f"Bearer {token}"}
        ) if endpoint == "/audit/events" else await client.post(
            endpoint, headers={"Authorization": f"Bearer {token}"}
        )
        assert resp.status_code == 401, f"{endpoint} should return 401 after logout"


# ── 8. Logout with expired token is graceful ─────────────────────────────────


@pytest.mark.asyncio
async def test_logout_with_expired_token_is_graceful(client: AsyncClient) -> None:
    expired_token = _make_expired_operator_token()
    resp = await client.post(
        "/operator/logout",
        headers={"Authorization": f"Bearer {expired_token}"},
    )
    # Graceful 204 — nothing to denylist (already expired), but not an error
    assert resp.status_code == 204


# ── 9. Logout is idempotent ───────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_logout_idempotent(client: AsyncClient) -> None:
    login_data = await _login(client)
    token = login_data["token"]

    resp1 = await client.post(
        "/operator/logout",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp1.status_code == 204

    # Second logout: jti already in denylist; endpoint should NOT return 401
    # (the token is still structurally valid for the purpose of logout)
    # But because require_operator_auth checks denylist, /logout which uses
    # extract_operator_token_claims (lenient) returns 204 again.
    resp2 = await client.post(
        "/operator/logout",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp2.status_code == 204


# ── 10. Protected route with valid token ──────────────────────────────────────


@pytest.mark.asyncio
async def test_protected_route_valid_token(client: AsyncClient) -> None:
    login_data = await _login(client)
    resp = await client.get(
        "/audit/events",
        headers={"Authorization": f"Bearer {login_data['token']}"},
    )
    assert resp.status_code == 200


# ── 11. Protected route without token ────────────────────────────────────────


@pytest.mark.asyncio
async def test_protected_route_no_token(client: AsyncClient) -> None:
    resp = await client.get("/audit/events")
    assert resp.status_code == 403  # HTTPBearer raises 403 when no credentials


# ── 12. Protected route with node token ──────────────────────────────────────


@pytest.mark.asyncio
async def test_protected_route_node_token_rejected(client: AsyncClient) -> None:
    node_token = _make_node_token()
    resp = await client.get(
        "/audit/events",
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert resp.status_code == 401


# ── 13. Login returns correct operator_id ────────────────────────────────────


@pytest.mark.asyncio
async def test_login_operator_id_in_response(client: AsyncClient) -> None:
    custom_id = "ops-team-charlie"
    resp = await client.post(
        "/operator/login",
        json={"operator_id": custom_id, "api_key": DEV_KEY},
    )
    assert resp.status_code == 200
    assert resp.json()["operator_id"] == custom_id


# ── 14. Refresh preserves operator_id ────────────────────────────────────────


@pytest.mark.asyncio
async def test_refresh_preserves_operator_id(client: AsyncClient) -> None:
    custom_id = "ops-team-delta"
    login_resp = await client.post(
        "/operator/login",
        json={"operator_id": custom_id, "api_key": DEV_KEY},
    )
    token = login_resp.json()["token"]

    refresh_resp = await client.post(
        "/operator/refresh",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert refresh_resp.status_code == 200
    assert refresh_resp.json()["operator_id"] == custom_id
