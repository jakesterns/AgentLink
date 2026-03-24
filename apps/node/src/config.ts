/**
 * apps/node — config
 *
 * Resolves the node daemon's runtime configuration.
 * Wraps @agentlink/config with node-specific concerns.
 *
 * Config resolution order:
 *  1. Environment variables
 *  2. Hardcoded defaults
 *
 * TODO (post-MVP):
 *  - Read ~/.agentlink/config/node.json for persistent user-set config
 *  - Validate with zod schema
 *  - Support hot-reload on config file changes
 */

import * as os from "os";
import { loadNodeConfig, NodeConfig } from "@agentlink/config";
import { createLogger } from "@agentlink/utils";

const logger = createLogger("node:config");

/**
 * Resolved configuration for the running node daemon.
 * This is the single source of truth for runtime config — do not read
 * env vars directly anywhere else in the node app.
 */
export interface ResolvedNodeConfig extends NodeConfig {
  /**
   * Human-readable device name shown in the dashboard and enrollment record.
   * Defaults to OS hostname. Override with DEVICE_NAME env var.
   */
  deviceName: string;

  /**
   * How often (ms) the task poller checks for new work.
   * Default: 15000. Override with TASK_POLL_INTERVAL_MS env var.
   */
  taskPollIntervalMs?: number;

  /**
   * Maximum number of tasks that may execute concurrently on this node.
   * New tasks are skipped (not claimed) until a slot opens.
   * Default: 4. Override with MAX_CONCURRENT_TASKS env var.
   */
  maxConcurrentTasks?: number;

  /**
   * WebSocket URL for the live dispatch channel.
   * Derived from controlPlaneUrl (http→ws) by default.
   * Override with WS_URL env var for custom setups (e.g. behind a proxy).
   *
   * Example: ws://localhost:8000
   */
  liveDispatchWsUrl: string;

  /**
   * Whether to connect the live dispatch WebSocket channel (M8).
   * When false, the node falls back to HTTP polling only.
   * Default: true. Set LIVE_DISPATCH=false to disable.
   */
  liveDispatchEnabled: boolean;

  /**
   * Adapter type strings to load at startup.
   * Corresponds to RuntimeType enum values: "openclaw", "generic_rest", etc.
   * Override with INSTALLED_ADAPTERS env var (comma-separated).
   * Default: [] (no adapters).
   */
  installedAdapters: string[];

  /**
   * How often (ms) the discovery scheduler reruns adapter.discoverAgents()
   * to check for inventory changes. (M11)
   * Default: 120000 (2 min). Override with DISCOVERY_INTERVAL_MS env var.
   */
  discoveryIntervalMs: number;

  /**
   * Force a republish after this many discovery cycles even if nothing changed,
   * to keep freshness timestamps alive. (M11)
   * Default: 10. Override with DISCOVERY_FORCE_REFRESH_EVERY env var.
   * Set to 0 to disable forced refreshes (only republish on actual changes).
   */
  discoveryForceRefreshEvery: number;
}

let _config: ResolvedNodeConfig | null = null;

/**
 * Load and cache the resolved node configuration.
 * Safe to call multiple times — returns cached value after first load.
 */
export function getNodeConfig(): ResolvedNodeConfig {
  if (_config) return _config;

  const base = loadNodeConfig();

  const taskPollRaw = process.env["TASK_POLL_INTERVAL_MS"];
  const maxConcurrentRaw = process.env["MAX_CONCURRENT_TASKS"];
  const discoveryIntervalRaw = process.env["DISCOVERY_INTERVAL_MS"];
  const discoveryForceRaw = process.env["DISCOVERY_FORCE_REFRESH_EVERY"];

  // Derive WS URL from control plane URL (http→ws, https→wss) unless overridden.
  const derivedWsUrl = base.controlPlaneUrl.replace(/^http/, "ws");

  const installedAdaptersRaw = process.env["INSTALLED_ADAPTERS"];
  const installedAdapters = installedAdaptersRaw
    ? installedAdaptersRaw.split(",").map((s) => s.trim()).filter(Boolean)
    : [];

  _config = {
    ...base,
    installedAdapters,
    deviceName: process.env["DEVICE_NAME"] ?? os.hostname(),
    taskPollIntervalMs: taskPollRaw ? parseInt(taskPollRaw, 10) : 15_000,
    maxConcurrentTasks: maxConcurrentRaw ? parseInt(maxConcurrentRaw, 10) : 4,
    liveDispatchWsUrl: process.env["WS_URL"] ?? derivedWsUrl,
    liveDispatchEnabled: process.env["LIVE_DISPATCH"] !== "false",
    discoveryIntervalMs: discoveryIntervalRaw ? parseInt(discoveryIntervalRaw, 10) : 120_000,
    discoveryForceRefreshEvery: discoveryForceRaw ? parseInt(discoveryForceRaw, 10) : 10,
  };

  logger.info("Configuration loaded", {
    controlPlaneUrl: _config.controlPlaneUrl,
    configDir: _config.configDir,
    deviceName: _config.deviceName,
    logLevel: _config.logLevel,
    maxConcurrentTasks: _config.maxConcurrentTasks,
    liveDispatchEnabled: _config.liveDispatchEnabled,
    liveDispatchWsUrl: _config.liveDispatchWsUrl,
  });

  return _config;
}
