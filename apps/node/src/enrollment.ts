/**
 * apps/node — enrollment
 *
 * Manages the node's enrollment state with the control plane.
 *
 * Enrollment is idempotent. On startup the node checks for a cached
 * valid token before contacting the API:
 *
 *   Has enrollment.json?  ──NO──► enroll → save token → return state
 *            │
 *           YES
 *            │
 *   node_id matches identity.json?  ──NO──► re-enroll
 *            │
 *           YES
 *            │
 *   Token not expired?  ──NO──► re-enroll
 *            │
 *           YES
 *            │
 *   Return cached state (no API call)
 *
 * Enrollment state persisted at: <configDir>/enrollment.json (mode 0o600)
 *
 * Security notes:
 *   - The enrollment token is a JWT and must be treated as a secret.
 *   - Do not log the token value.
 *   - enrollment.json is written with 0o600 permissions on Unix.
 *   - TODO (post-MVP): Move token storage to OS keychain.
 *
 * TODO (post-MVP hardening):
 *   - Implement token refresh before expiry (background timer).
 *   - Implement exponential backoff for enrollment failures.
 *   - Sign the enrollment request body with the node's private key
 *     so the API can cryptographically verify the node's identity.
 */

import * as fs from "fs";
import * as path from "path";
import { isExpired, nowIso, createLogger } from "@agentlink/utils";
import { PROTOCOL_VERSION, PrivacyClass } from "@agentlink/protocol";
import { NodeIdentity } from "./identity";

const logger = createLogger("node:enrollment");

const ENROLLMENT_FILE = "enrollment.json";

/**
 * Persisted enrollment state — saved to <configDir>/enrollment.json.
 * Contains the JWT needed for authenticated API requests.
 */
export interface EnrollmentState {
  /** The enrolled node_id (must match identity.node_id). */
  node_id: string;
  /** JWT issued by the control plane. Used as Bearer token. */
  token: string;
  /** ISO 8601 timestamp of this enrollment. */
  enrolled_at: string;
  /** ISO 8601 expiry of the token. Used to determine if re-enrollment is needed. */
  token_expires_at: string;
}

/**
 * Ensure this node is enrolled with the control plane.
 *
 * Returns a valid EnrollmentState with a non-expired token.
 * Will call the control plane API if no valid cached state is found.
 *
 * @param identity     - The node's loaded identity (node_id + public_key)
 * @param configDir    - Path to AgentLink config directory
 * @param controlPlaneUrl - Control plane API base URL
 * @param deviceName   - Human-readable device name
 *
 * @throws Error if enrollment fails (network error, API rejection, etc.)
 */
export async function ensureEnrolled(
  identity: NodeIdentity,
  configDir: string,
  controlPlaneUrl: string,
  deviceName: string
): Promise<EnrollmentState> {
  const enrollmentPath = path.join(configDir, ENROLLMENT_FILE);

  // ── Check for a cached valid enrollment ──────────────────────────────────
  if (fs.existsSync(enrollmentPath)) {
    try {
      const raw = fs.readFileSync(enrollmentPath, "utf-8");
      const cached = JSON.parse(raw) as EnrollmentState;

      if (
        cached.node_id === identity.node_id &&
        !isExpired(cached.token_expires_at)
      ) {
        logger.info("Using cached enrollment token", {
          node_id: cached.node_id,
          expires_at: cached.token_expires_at,
        });
        return cached;
      }

      logger.info("Cached enrollment invalid or expired — re-enrolling", {
        node_id_match: cached.node_id === identity.node_id,
        expired: isExpired(cached.token_expires_at),
      });
    } catch {
      logger.warn("Could not parse enrollment.json — re-enrolling");
    }
  }

  // ── Contact the control plane ─────────────────────────────────────────────
  return performEnrollment(
    identity,
    enrollmentPath,
    controlPlaneUrl,
    deviceName
  );
}

async function performEnrollment(
  identity: NodeIdentity,
  enrollmentPath: string,
  controlPlaneUrl: string,
  deviceName: string
): Promise<EnrollmentState> {
  logger.info("Enrolling with control plane", {
    url: controlPlaneUrl,
    node_id: identity.node_id,
    device: deviceName,
  });

  const requestBody = {
    node_id: identity.node_id,
    device_name: deviceName,
    platform: process.platform,
    privacy_mode: PrivacyClass.Internal,
    installed_adapters: [] as string[],
    version: PROTOCOL_VERSION,
    public_key: identity.public_key,
  };

  let response: Response;
  try {
    response = await fetch(`${controlPlaneUrl}/nodes/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Could not reach control plane at ${controlPlaneUrl}: ${msg}. ` +
        `Is the API running? Check NODE_CONTROL_PLANE_URL.`
    );
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "(no body)");
    throw new Error(
      `Enrollment rejected by control plane (HTTP ${response.status}): ${text}`
    );
  }

  const data = (await response.json()) as {
    node_id: string;
    enrollment_token: string;
    token_expires_at: string;
  };

  const state: EnrollmentState = {
    node_id: data.node_id,
    token: data.enrollment_token,
    enrolled_at: nowIso(),
    token_expires_at: data.token_expires_at,
  };

  // Persist to disk. Mode 0o600 = owner-only on Unix.
  // The token is a secret — treat it like a password.
  fs.writeFileSync(enrollmentPath, JSON.stringify(state, null, 2), {
    encoding: "utf-8",
    mode: 0o600,
  });

  logger.info("Enrollment successful — token saved", {
    node_id: state.node_id,
    expires_at: state.token_expires_at,
  });

  return state;
}
