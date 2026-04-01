"use client";

/**
 * useOperatorSession — operator authentication state (M21)
 *
 * Manages a short-lived operator session JWT with:
 *  - localStorage persistence (cross-tab, survives page refresh)
 *  - Client-side expiry enforcement on mount
 *  - Automatic token refresh scheduled before expiry
 *  - Server-side logout (POST /operator/logout) on explicit logout
 *  - handleUnauthorized() for clearing state on mid-session 401
 *
 * Session lifecycle:
 *  login()              → issues new token, persists to localStorage, schedules refresh
 *  auto-refresh timer   → fires AUTO_REFRESH_BEFORE_MS before expiry; replaces token
 *  logout()             → notifies server (fire-and-forget), clears localStorage + state
 *  handleUnauthorized() → clears state without a server call (used when 401 received)
 *
 * Storage keys (localStorage):
 *  agentlink_operator_token      — JWT string
 *  agentlink_operator_id         — operator_id embedded in the token
 *  agentlink_operator_expires_at — ISO 8601 expiry timestamp
 *
 * Why localStorage (not sessionStorage):
 *  sessionStorage is tab-scoped; reloading the page or opening the approvals
 *  queue in a new tab required re-login, interrupting operator workflows.
 *  localStorage persists across tabs and refreshes; the expiry timestamp lets
 *  us enforce hard revocation on mount without trusting stale state.
 *
 * Usage:
 *   const { token, operatorId, isLoggedIn, login, logout, handleUnauthorized } =
 *     useOperatorSession();
 *
 *   if (!isLoggedIn) return <LoginPrompt />;
 *   // protected actions: pass token to API calls
 *   // on 401 response: call handleUnauthorized()
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { operatorLogin, operatorRefresh, operatorLogout } from "../lib/api";

// ── Storage ───────────────────────────────────────────────────────────────────

const LS_TOKEN_KEY = "agentlink_operator_token";
const LS_OPERATOR_ID_KEY = "agentlink_operator_id";
const LS_EXPIRES_AT_KEY = "agentlink_operator_expires_at";
const LS_ORG_ID_KEY = "agentlink_operator_org_id";
const LS_ROLE_KEY = "agentlink_operator_role";

/** Refresh the token this many milliseconds before it expires. */
const AUTO_REFRESH_BEFORE_MS = 5 * 60 * 1000; // 5 minutes

function loadStoredSession(): {
  token: string;
  operatorId: string;
  expiresAt: string;
  orgId: string;
  role: string;
} | null {
  try {
    const token = localStorage.getItem(LS_TOKEN_KEY);
    const operatorId = localStorage.getItem(LS_OPERATOR_ID_KEY);
    const expiresAt = localStorage.getItem(LS_EXPIRES_AT_KEY);
    if (!token || !operatorId || !expiresAt) return null;
    if (new Date(expiresAt).getTime() <= Date.now()) return null;
    const orgId = localStorage.getItem(LS_ORG_ID_KEY) ?? "default";
    const role = localStorage.getItem(LS_ROLE_KEY) ?? "owner";
    return { token, operatorId, expiresAt, orgId, role };
  } catch {
    return null;
  }
}

function persistSession(
  token: string,
  operatorId: string,
  expiresAt: string,
  orgId: string = "default",
  role: string = "owner",
): void {
  try {
    localStorage.setItem(LS_TOKEN_KEY, token);
    localStorage.setItem(LS_OPERATOR_ID_KEY, operatorId);
    localStorage.setItem(LS_EXPIRES_AT_KEY, expiresAt);
    localStorage.setItem(LS_ORG_ID_KEY, orgId);
    localStorage.setItem(LS_ROLE_KEY, role);
  } catch {
    // Ignore write errors
  }
}

function clearStoredSession(): void {
  try {
    localStorage.removeItem(LS_TOKEN_KEY);
    localStorage.removeItem(LS_OPERATOR_ID_KEY);
    localStorage.removeItem(LS_EXPIRES_AT_KEY);
    localStorage.removeItem(LS_ORG_ID_KEY);
    localStorage.removeItem(LS_ROLE_KEY);
  } catch {
    // Ignore
  }
}

// ── Interface ─────────────────────────────────────────────────────────────────

export interface OperatorSession {
  /** The operator session JWT, or null if not logged in. */
  token: string | null;
  /** The operator_id embedded in the token, or null if not logged in. */
  operatorId: string | null;
  /** ISO 8601 expiry timestamp of the current token, or null if not logged in. */
  expiresAt: string | null;
  /** The org_id the operator is currently scoped to. */
  orgId: string | null;
  /** The operator's RBAC role in the current org. */
  role: string | null;
  /** True if a valid (non-expired) session token is present. */
  isLoggedIn: boolean;
  /** True while the login request is in flight. */
  loginLoading: boolean;
  /** Login error message, if the last login attempt failed. */
  loginError: string | null;
  /** Exchange credentials for a session token. */
  login: (operatorId: string, apiKey: string) => Promise<void>;
  logout: () => void;
  handleUnauthorized: () => void;
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useOperatorSession(): OperatorSession {
  const [token, setToken] = useState<string | null>(null);
  const [operatorId, setOperatorId] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Refresh scheduling ────────────────────────────────────────────────────

  /**
   * Schedule a token refresh AUTO_REFRESH_BEFORE_MS before tokenExpiresAt.
   * On success: replaces stored + state token.
   * On failure: clears the session (e.g. server restarted, token revoked).
   *
   * Uses a closure over currentToken; safe because the timer is cancelled and
   * rescheduled whenever a new token is issued.
   */
  const scheduleRefresh = useCallback(
    (currentToken: string, tokenExpiresAt: string) => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);

      const msUntilExpiry =
        new Date(tokenExpiresAt).getTime() - Date.now();
      const delay = Math.max(0, msUntilExpiry - AUTO_REFRESH_BEFORE_MS);

      refreshTimerRef.current = setTimeout(async () => {
        try {
          const result = await operatorRefresh(currentToken);
          persistSession(result.token, result.operator_id, result.expires_at, result.org_id, result.role);
          setToken(result.token);
          setOperatorId(result.operator_id);
          setExpiresAt(result.expires_at);
          setOrgId(result.org_id);
          setRole(result.role);
          scheduleRefresh(result.token, result.expires_at);
        } catch {
          clearStoredSession();
          setToken(null);
          setOperatorId(null);
          setExpiresAt(null);
          setOrgId(null);
          setRole(null);
          setLoginError("Session expired — please log in again.");
        }
      }, delay);
    },
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );

  // ── Mount: restore from localStorage ─────────────────────────────────────

  useEffect(() => {
    const stored = loadStoredSession();
    if (stored) {
      setToken(stored.token);
      setOperatorId(stored.operatorId);
      setExpiresAt(stored.expiresAt);
      setOrgId(stored.orgId);
      setRole(stored.role);
      scheduleRefresh(stored.token, stored.expiresAt);
    }

    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Actions ───────────────────────────────────────────────────────────────

  const login = useCallback(
    async (id: string, apiKey: string) => {
      setLoginLoading(true);
      setLoginError(null);
      try {
        const result = await operatorLogin(id, apiKey);
        persistSession(result.token, result.operator_id, result.expires_at, result.org_id, result.role);
        setToken(result.token);
        setOperatorId(result.operator_id);
        setExpiresAt(result.expires_at);
        setOrgId(result.org_id);
        setRole(result.role);
        scheduleRefresh(result.token, result.expires_at);
      } catch (err) {
        setLoginError(err instanceof Error ? err.message : "Login failed");
      } finally {
        setLoginLoading(false);
      }
    },
    [scheduleRefresh]
  );

  const logout = useCallback(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    const currentToken = token;
    clearStoredSession();
    setToken(null);
    setOperatorId(null);
    setExpiresAt(null);
    setOrgId(null);
    setRole(null);
    setLoginError(null);
    if (currentToken) operatorLogout(currentToken);
  }, [token]);

  const handleUnauthorized = useCallback(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    clearStoredSession();
    setToken(null);
    setOperatorId(null);
    setExpiresAt(null);
    setOrgId(null);
    setRole(null);
    setLoginError("Session expired or revoked — please log in again.");
  }, []);

  // ── Return ────────────────────────────────────────────────────────────────

  return {
    token,
    operatorId,
    expiresAt,
    orgId,
    role,
    isLoggedIn: token !== null,
    loginLoading,
    loginError,
    login,
    logout,
    handleUnauthorized,
  };
}
