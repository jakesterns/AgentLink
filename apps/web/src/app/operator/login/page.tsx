"use client";

/**
 * AgentLink Dashboard — /operator/login
 *
 * Operator login form: enter operator_id and the shared API key to
 * obtain a session JWT. The token is stored in sessionStorage and
 * used automatically by the approvals and audit pages.
 *
 * After successful login, redirects to the page in the `from` query
 * parameter (default: /approvals).
 */

import { useState, useEffect, FormEvent } from "react";
import { useOperatorSession } from "../../../hooks/useOperatorSession";

export default function OperatorLoginPage() {
  const { isLoggedIn, operatorId, orgId, role, loginLoading, loginError, login, logout } =
    useOperatorSession();

  const [operatorIdInput, setOperatorIdInput] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [redirectTarget, setRedirectTarget] = useState("/approvals");

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      setRedirectTarget(params.get("from") ?? "/approvals");
    }
  }, []);

  useEffect(() => {
    if (isLoggedIn) {
      window.location.href = redirectTarget;
    }
  }, [isLoggedIn, redirectTarget]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await login(operatorIdInput.trim(), apiKey);
  }

  if (isLoggedIn) {
    return (
      <main style={{ maxWidth: "480px", margin: "0 auto", padding: "4rem 2rem", textAlign: "center" }}>
        <p style={{ color: "var(--muted)" }}>
          Logged in as <strong>{operatorId}</strong>
          {orgId && <> in <strong>{orgId}</strong></>}
          {role && <> ({role})</>}
          . Redirecting…
        </p>
      </main>
    );
  }

  return (
    <main style={{ maxWidth: "480px", margin: "0 auto", padding: "4rem 2rem" }}>
      {/* Header */}
      <div style={{ marginBottom: "2rem" }}>
        <a href="/" style={{ fontSize: "0.875rem", color: "var(--muted)", textDecoration: "none" }}>
          ← Dashboard
        </a>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700, marginTop: "0.5rem" }}>
          Operator Login
        </h1>
        <p style={{ fontSize: "0.875rem", color: "var(--muted)", marginTop: "0.25rem" }}>
          Authenticate to access the approval queue and audit log.
        </p>
      </div>

      {/* Login form */}
      <form onSubmit={(e) => { void handleSubmit(e); }}>
        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          {/* Operator ID */}
          <div>
            <label
              htmlFor="operator-id"
              style={{ display: "block", fontSize: "0.875rem", fontWeight: 600, marginBottom: "0.35rem" }}
            >
              Operator ID
            </label>
            <input
              id="operator-id"
              type="text"
              value={operatorIdInput}
              onChange={(e) => setOperatorIdInput(e.target.value)}
              placeholder="e.g. alice"
              required
              style={{
                width: "100%",
                padding: "0.45rem 0.65rem",
                border: "1px solid var(--border)",
                borderRadius: "6px",
                fontSize: "0.875rem",
                background: "var(--background, #fff)",
                color: "var(--foreground)",
                boxSizing: "border-box",
              }}
            />
          </div>

          {/* API key */}
          <div>
            <label
              htmlFor="api-key"
              style={{ display: "block", fontSize: "0.875rem", fontWeight: 600, marginBottom: "0.35rem" }}
            >
              Operator API Key
            </label>
            <input
              id="api-key"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="OPERATOR_API_KEY value"
              required
              style={{
                width: "100%",
                padding: "0.45rem 0.65rem",
                border: "1px solid var(--border)",
                borderRadius: "6px",
                fontSize: "0.875rem",
                fontFamily: "monospace",
                background: "var(--background, #fff)",
                color: "var(--foreground)",
                boxSizing: "border-box",
              }}
            />
          </div>

          {/* Error */}
          {loginError && (
            <div
              style={{
                padding: "0.75rem",
                background: "#fef2f2",
                border: "1px solid #f87171",
                borderRadius: "6px",
                color: "#b91c1c",
                fontSize: "0.875rem",
              }}
            >
              {loginError}
            </div>
          )}

          {/* Submit */}
          <button
            type="submit"
            disabled={loginLoading || !operatorIdInput.trim() || !apiKey}
            style={{
              padding: "0.55rem 1.25rem",
              background: loginLoading ? "var(--muted)" : "#2563eb",
              color: "#fff",
              border: "none",
              borderRadius: "6px",
              fontSize: "0.875rem",
              fontWeight: 600,
              cursor: loginLoading ? "not-allowed" : "pointer",
            }}
          >
            {loginLoading ? "Logging in…" : "Log In"}
          </button>
        </div>
      </form>

      <p style={{ marginTop: "1.5rem", fontSize: "0.8125rem", color: "var(--muted)" }}>
        The API key is set via the{" "}
        <code style={{ fontSize: "0.75rem" }}>OPERATOR_API_KEY</code>{" "}
        environment variable on the control plane (default:{" "}
        <code style={{ fontSize: "0.75rem" }}>dev-operator-key-change-in-production</code>).
      </p>
    </main>
  );
}
