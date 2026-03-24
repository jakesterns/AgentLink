/**
 * apps/node — identity
 *
 * Manages the node's durable cryptographic identity.
 *
 * Storage layout in <configDir>/ (default: ~/.agentlink/):
 *   identity.json  — node_id + Ed25519 public key  (safe to read, not secret)
 *   node.key       — Ed25519 private key PEM        (secret — never share)
 *
 * The private key file is created with mode 0o600 (owner-only on Unix).
 * Identity is stable across restarts unless explicitly reset.
 *
 * TODO (post-MVP hardening):
 *   - Store private key in OS keychain (macOS Keychain, Windows DPAPI,
 *     Linux libsecret) instead of a plain file with restricted permissions.
 *   - Support hardware-backed secret storage (TPM, YubiKey).
 *   - Add key rotation: generate new pair, re-enroll, keep old key active
 *     until the API confirms the rotation is complete.
 */

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { generateId, nowIso, createLogger } from "@agentlink/utils";
import { PROTOCOL_VERSION } from "@agentlink/protocol";

const logger = createLogger("node:identity");

const IDENTITY_FILE = "identity.json";
const PRIVATE_KEY_FILE = "node.key";

/**
 * The node's stable public identity, persisted to identity.json.
 * This file is safe to inspect. Never store private key material here.
 */
export interface NodeIdentity {
  /** Stable, globally unique node identifier (UUID v4). */
  node_id: string;

  /**
   * Ed25519 public key in PEM format (SPKI encoding).
   * Sent to the control plane during enrollment.
   * In future milestones, used by the API to verify node-signed messages.
   */
  public_key: string;

  /** ISO 8601 timestamp of initial key generation. */
  created_at: string;

  /** Protocol version in use at time of identity creation. */
  protocol_version: string;
}

/**
 * Load the node's identity from disk, or generate a new Ed25519 key pair.
 *
 * First run:
 *   1. Generates Ed25519 key pair via Node.js built-in crypto
 *   2. Writes public identity to <configDir>/identity.json
 *   3. Writes private key to <configDir>/node.key (mode 0o600)
 *
 * Subsequent runs:
 *   1. Reads identity.json
 *   2. Verifies node.key exists alongside it (fails loudly if missing)
 *   3. Returns the cached identity
 *
 * @param configDir - Path to AgentLink config directory (e.g. ~/.agentlink)
 */
export function loadOrCreateIdentity(configDir: string): NodeIdentity {
  const identityPath = path.join(configDir, IDENTITY_FILE);
  const privateKeyPath = path.join(configDir, PRIVATE_KEY_FILE);

  if (fs.existsSync(identityPath)) {
    const raw = fs.readFileSync(identityPath, "utf-8");
    const identity = JSON.parse(raw) as NodeIdentity;

    // Fail loudly if private key is missing — a node without its private key
    // cannot authenticate and its identity is unusable. The user must
    // explicitly reset (delete identity.json) to generate a new pair.
    if (!fs.existsSync(privateKeyPath)) {
      throw new Error(
        `Node identity found at ${identityPath} but the private key is missing at ` +
          `${privateKeyPath}. ` +
          `To reset: delete ${identityPath} and restart. ` +
          `Note: deletion requires re-enrollment with the control plane.`
      );
    }

    logger.info("Loaded existing node identity", { node_id: identity.node_id });
    return identity;
  }

  // First run — generate new Ed25519 key pair.
  // Ed25519: compact keys, fast signing, strong security, native in Node >= 12.
  logger.info("No identity found — generating new Ed25519 key pair");

  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const identity: NodeIdentity = {
    node_id: generateId(),
    public_key: publicKey,
    created_at: nowIso(),
    protocol_version: PROTOCOL_VERSION,
  };

  // Ensure config directory exists.
  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true });
  }

  // Public identity — safe to read.
  fs.writeFileSync(identityPath, JSON.stringify(identity, null, 2), "utf-8");

  // Private key — owner-only permissions on Unix (0o600).
  // On Windows, fs.writeFileSync mode is not enforced by the OS;
  // file ACLs should be set separately via OS tooling post-MVP.
  fs.writeFileSync(privateKeyPath, privateKey, {
    encoding: "utf-8",
    mode: 0o600,
  });

  logger.info("New Ed25519 identity created and saved", {
    node_id: identity.node_id,
    identity_path: identityPath,
    private_key_path: privateKeyPath,
  });

  return identity;
}

/**
 * Load the node's Ed25519 private key PEM from disk.
 *
 * Returns null if the file does not exist.
 * Used for signing operations (Milestone 3+: request signing).
 *
 * @param configDir - Path to AgentLink config directory
 */
export function loadPrivateKey(configDir: string): string | null {
  const privateKeyPath = path.join(configDir, PRIVATE_KEY_FILE);
  if (!fs.existsSync(privateKeyPath)) return null;
  return fs.readFileSync(privateKeyPath, "utf-8");
}
