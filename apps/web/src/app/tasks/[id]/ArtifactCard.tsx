"use client";

/**
 * ArtifactCard — client component for rendering a single artifact.
 *
 * Features (M15):
 *  - Human-readable size formatting
 *  - Storage mode badge (inline / file-backed)
 *  - MIME type display
 *  - Producer node ID
 *  - Inline payloads: truncated at PREVIEW_CHARS with expand/collapse toggle
 *  - Copy-to-clipboard for inline payloads
 *  - File-backed: "View" and "Download" links
 */

import { useState } from "react";
import Link from "next/link";
import type { Artifact } from "@agentlink/protocol";

// ── Constants ─────────────────────────────────────────────────────────────────

/** Characters shown before the payload is truncated. ~1 KB of text. */
const PREVIEW_CHARS = 1024;

const API_URL =
  typeof window !== "undefined"
    ? (process.env["NEXT_PUBLIC_API_URL"] ?? "http://localhost:8000")
    : "http://localhost:8000";

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatBytes(n: number | null | undefined): string {
  if (n == null) return "unknown size";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

// ── Sub-components ────────────────────────────────────────────────────────────

function StorageModeBadge({ mode }: { mode: string | null | undefined }) {
  if (!mode) return null;
  const styles: Record<string, { bg: string; color: string; label: string }> = {
    inline:  { bg: "#dbeafe", color: "#1d4ed8", label: "inline" },
    file:    { bg: "#ede9fe", color: "#6d28d9", label: "file-backed" },
    expired: { bg: "#f3f4f6", color: "#6b7280", label: "expired" },
  };
  const s = styles[mode] ?? { bg: "#f3f4f6", color: "#6b7280", label: mode };
  return (
    <span
      style={{
        display: "inline-block",
        padding: "0.1rem 0.4rem",
        fontSize: "0.65rem",
        fontWeight: 600,
        borderRadius: "3px",
        background: s.bg,
        color: s.color,
        marginLeft: "0.4rem",
      }}
    >
      {s.label}
    </span>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <button
      onClick={handleCopy}
      style={{
        padding: "0.2rem 0.5rem",
        background: "transparent",
        border: "1px solid var(--border)",
        borderRadius: "4px",
        cursor: "pointer",
        fontSize: "0.7rem",
        color: copied ? "#16a34a" : "var(--muted)",
        flexShrink: 0,
      }}
      title="Copy payload to clipboard"
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

interface ArtifactCardProps {
  artifact: Artifact;
}

export default function ArtifactCard({ artifact: art }: ArtifactCardProps) {
  const isExpired = art.storage_mode === "expired";
  const isInline = !isExpired && (art.storage_mode === "inline" || (art.payload != null && art.uri == null));
  const isFileBacked = !isExpired && (art.storage_mode === "file" || (art.uri != null && art.payload == null));

  const payloadLength = art.payload?.length ?? 0;
  const isTruncated = isInline && payloadLength > PREVIEW_CHARS;
  const [expanded, setExpanded] = useState(false);

  const displayPayload =
    isInline && art.payload != null
      ? isTruncated && !expanded
        ? art.payload.slice(0, PREVIEW_CHARS)
        : art.payload
      : null;

  const payloadHref = isFileBacked && art.uri
    ? `${API_URL}${art.uri}`
    : null;

  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: "8px",
        overflow: "hidden",
        fontSize: "0.875rem",
      }}
    >
      {/* ── Metadata row ─────────────────────────────────────────────── */}
      <div
        style={{
          padding: "0.75rem 1rem",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: "0.5rem",
        }}
      >
        <div style={{ minWidth: 0 }}>
          {/* Title + storage badge */}
          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "0.25rem" }}>
            <span style={{ fontWeight: 600 }}>
              {art.label ?? art.artifact_type}
            </span>
            <StorageModeBadge mode={art.storage_mode} />
          </div>

          {/* Secondary metadata */}
          <div
            style={{
              color: "var(--muted)",
              fontSize: "0.75rem",
              marginTop: "0.3rem",
              display: "flex",
              flexWrap: "wrap",
              gap: "0.35rem 0.75rem",
            }}
          >
            <span>{art.artifact_type}</span>
            <span>{formatBytes(art.size_bytes)}</span>
            <span>{art.privacy_class}</span>
            {art.mime_type && <span>{art.mime_type}</span>}
          </div>

          {/* Producer + timestamp */}
          <div
            style={{
              color: "var(--muted)",
              fontSize: "0.7rem",
              marginTop: "0.2rem",
              display: "flex",
              flexWrap: "wrap",
              gap: "0.35rem 0.75rem",
            }}
          >
            <span style={{ fontFamily: "monospace" }}>{art.artifact_id}</span>
          </div>
          <div
            style={{
              color: "var(--muted)",
              fontSize: "0.7rem",
              marginTop: "0.1rem",
              display: "flex",
              flexWrap: "wrap",
              gap: "0.35rem 0.75rem",
            }}
          >
            {/* M42: link to node detail page when the ID is known */}
            <span>
              by{" "}
              {art.produced_by_node_id !== "unknown" ? (
                <Link
                  href={`/nodes/${art.produced_by_node_id}`}
                  style={{ color: "#3b82f6", textDecoration: "none" }}
                >
                  {art.produced_by_node_id}
                </Link>
              ) : (
                art.produced_by_node_id
              )}
            </span>
            <span>{formatDate(art.created_at)}</span>
            {art.expires_at && !isExpired && <span>expires {formatDate(art.expires_at)}</span>}
            {art.expires_at && isExpired && <span>expired {formatDate(art.expires_at)}</span>}
          </div>
        </div>

        {/* File-backed actions */}
        {isFileBacked && payloadHref && (
          <div style={{ display: "flex", gap: "0.5rem", flexShrink: 0 }}>
            <a
              href={payloadHref}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                fontSize: "0.75rem",
                color: "#3b82f6",
                textDecoration: "none",
                padding: "0.2rem 0.5rem",
                border: "1px solid #bfdbfe",
                borderRadius: "4px",
              }}
            >
              View ↗
            </a>
            <a
              href={payloadHref}
              download
              style={{
                fontSize: "0.75rem",
                color: "#6b7280",
                textDecoration: "none",
                padding: "0.2rem 0.5rem",
                border: "1px solid var(--border)",
                borderRadius: "4px",
              }}
            >
              Download
            </a>
          </div>
        )}
      </div>

      {/* ── Expired notice (M22) ─────────────────────────────────────── */}
      {isExpired && (
        <div
          style={{
            borderTop: "1px solid var(--border)",
            padding: "0.6rem 1rem",
            background: "#f9fafb",
            fontSize: "0.8125rem",
            color: "#6b7280",
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
          }}
        >
          <span>⏱</span>
          <span>
            Payload has expired and been removed. Artifact metadata is preserved.
          </span>
        </div>
      )}

      {/* ── Inline payload block ─────────────────────────────────────── */}
      {isInline && displayPayload != null && (
        <div
          style={{
            borderTop: "1px solid var(--border)",
            background: "var(--code-bg, #f9fafb)",
          }}
        >
          {/* Payload toolbar */}
          <div
            style={{
              padding: "0.4rem 1rem",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              borderBottom: "1px solid var(--border)",
              fontSize: "0.75rem",
              color: "var(--muted)",
            }}
          >
            <span>
              {isTruncated
                ? expanded
                  ? `${payloadLength.toLocaleString()} chars (full)`
                  : `Showing first ${PREVIEW_CHARS.toLocaleString()} of ${payloadLength.toLocaleString()} chars`
                : `${payloadLength.toLocaleString()} chars`}
            </span>
            <div style={{ display: "flex", gap: "0.5rem" }}>
              {art.payload && <CopyButton text={art.payload} />}
              {isTruncated && (
                <button
                  onClick={() => setExpanded((e) => !e)}
                  style={{
                    padding: "0.2rem 0.5rem",
                    background: "transparent",
                    border: "1px solid var(--border)",
                    borderRadius: "4px",
                    cursor: "pointer",
                    fontSize: "0.7rem",
                    color: "var(--muted)",
                    flexShrink: 0,
                  }}
                >
                  {expanded ? "Collapse" : "Show full"}
                </button>
              )}
            </div>
          </div>

          {/* Payload content */}
          <pre
            style={{
              margin: 0,
              padding: "0.75rem 1rem",
              fontSize: "0.8125rem",
              overflowX: "auto",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              color: "var(--foreground)",
              maxHeight: expanded ? "none" : "16rem",
              overflowY: expanded ? "visible" : "auto",
            }}
          >
            {displayPayload}
            {isTruncated && !expanded && (
              <span style={{ color: "var(--muted)" }}>…</span>
            )}
          </pre>
        </div>
      )}
    </div>
  );
}
