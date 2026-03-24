/**
 * @agentlink/protocol — Artifact
 *
 * An Artifact is a produced output or referenced object related to a task.
 * Artifacts are addressable, permissioned, and must appear in the audit trail.
 *
 * Inline artifacts carry data directly in the payload field.
 * URI artifacts carry a reference to secure external storage.
 * Artifact transfer between nodes must be explicitly authorized by policy.
 *
 * Protocol version: 0.1.0
 */

import { ArtifactType, PrivacyClass } from "./enums";

/**
 * A produced or referenced artifact from a task execution.
 */
export interface Artifact {
  /** Stable identifier for this artifact. */
  artifact_id: string;

  /** The task that produced this artifact. */
  task_id: string;

  /** The node that produced this artifact. */
  produced_by_node_id: string;

  /** Type of content this artifact contains. */
  artifact_type: ArtifactType;

  /** Human-readable label. Example: "Research summary", "Error log" */
  label?: string;

  /**
   * The artifact content, for inline types (text, json, markdown).
   * For URI type, this field is absent — use the uri field instead.
   */
  payload?: string;

  /**
   * URI pointing to secure storage, used when the artifact is too large
   * for inline delivery or when the privacy class restricts relay routing.
   * Only present for ArtifactType.Uri.
   */
  uri?: string;

  /** MIME type of the payload content, if applicable. */
  mime_type?: string;

  /** Size in bytes of the artifact payload or referenced resource. */
  size_bytes?: number;

  /** Privacy classification — governs whether this artifact can leave the producing node. */
  privacy_class: PrivacyClass;

  /**
   * Checksum of the artifact content for integrity verification.
   * Format: "<algorithm>:<hex-digest>", e.g. "sha256:abc123..."
   */
  checksum?: string;

  /** ISO 8601 creation timestamp. */
  created_at: string;

  /**
   * Optional expiry timestamp (ISO 8601) after which the payload may be removed
   * by the control plane retention sweep (M22). When not supplied by the producing
   * node, the server applies ARTIFACT_DEFAULT_RETENTION_DAYS (default: 30 days).
   * Set to a far-future date to retain indefinitely (subject to server policy).
   * After expiry: storage_mode becomes "expired"; metadata is preserved.
   */
  expires_at?: string;

  /**
   * How the artifact payload is stored by the control plane (M13/M22).
   * "inline"  — payload is embedded in the database and returned directly.
   * "file"    — payload lives on the filesystem; use the uri field to retrieve it.
   * "expired" — payload removed by the retention sweep (M22). Metadata is
   *             preserved; GET /artifacts/{id}/payload returns 410 Gone.
   * Set by the server; never sent by producing nodes.
   */
  storage_mode?: "inline" | "file" | "expired";
}

/**
 * A lightweight reference to an artifact, used in task results
 * and audit events without embedding the full payload.
 */
export interface ArtifactRef {
  artifact_id: string;
  task_id: string;
  artifact_type: ArtifactType;
  label?: string;
  size_bytes?: number;
  privacy_class: PrivacyClass;
  created_at: string;
}
