/**
 * @agentlink/config
 *
 * Shared configuration loading and validation for AgentLink apps.
 *
 * This package provides:
 *  - Config file resolution (reads from ~/.agentlink/config/ by default)
 *  - Environment variable loading
 *  - Config schema validation (TODO: add zod-based validation in Phase 2)
 *
 * Node-specific config lives in:
 *   ~/.agentlink/config/node.json  (or NODE_CONFIG_DIR env override)
 *
 * IMPORTANT: This package must never read secrets directly.
 * Secrets are managed by the node's secure credential store (Phase 2).
 */

import * as path from "path";
import * as os from "os";

/**
 * The resolved configuration for the AgentLink node daemon.
 */
export interface NodeConfig {
  /** The control plane API URL this node reports to. */
  controlPlaneUrl: string;

  /** The local directory for AgentLink runtime state. Defaults to ~/.agentlink */
  configDir: string;

  /** Log level: "debug" | "info" | "warn" | "error" */
  logLevel: "debug" | "info" | "warn" | "error";

  /** Heartbeat emission interval in milliseconds. Default: 30000 */
  heartbeatIntervalMs: number;
}

/** Default AgentLink home directory. */
export const DEFAULT_AGENTLINK_DIR = path.join(os.homedir(), ".agentlink");

/**
 * Load node configuration from environment variables and defaults.
 *
 * TODO (Phase 2): Read from ~/.agentlink/config/node.json with
 * environment variable overrides and zod schema validation.
 *
 * @returns Resolved NodeConfig
 */
export function loadNodeConfig(): NodeConfig {
  return {
    controlPlaneUrl:
      process.env["NODE_CONTROL_PLANE_URL"] ?? "http://localhost:8000",
    configDir: process.env["NODE_CONFIG_DIR"] ?? DEFAULT_AGENTLINK_DIR,
    logLevel: resolveLogLevel(process.env["LOG_LEVEL"]),
    heartbeatIntervalMs: parseInt(
      process.env["HEARTBEAT_INTERVAL_MS"] ?? "30000",
      10
    ),
  };
}

function resolveLogLevel(
  value: string | undefined
): NodeConfig["logLevel"] {
  const valid = ["debug", "info", "warn", "error"] as const;
  if (value && (valid as readonly string[]).includes(value)) {
    return value as NodeConfig["logLevel"];
  }
  return "info";
}
