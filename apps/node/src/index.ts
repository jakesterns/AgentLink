/**
 * apps/node — entry point
 *
 * AgentLink Node Daemon — Milestone 12
 *
 * Startup sequence:
 *  1. Load configuration
 *  2. Load or create Ed25519 node identity
 *  3. Ensure enrolled with control plane (idempotent, uses cached token if valid)
 *  4. Load and initialize configured adapters (non-fatal if none available)
 *  5. Discover agents and publish capability inventory to control plane
 *  6. Create shared RuntimeInventory (M12 — live routing + heartbeat state)
 *  7. Start periodic rediscovery scheduler (M11 — detects inventory drift; M12 — updates inventory)
 *  8. Start authenticated heartbeat loop (reads live agent_statuses from inventory)
 *  9. Start task polling loop (routes tasks via live inventory — no restart needed)
 * 10. Start live dispatch WebSocket client (M8 — triggers immediate poll on task_available)
 * 11. Register graceful shutdown handlers
 *
 * Failure behavior:
 *  - Steps 1-3: fatal — node cannot operate without identity and enrollment.
 *  - Steps 4-5: non-fatal — adapter failures are logged as warnings.
 *    The node continues without capabilities if adapters fail to load.
 *    Capability publication failure is also non-fatal (heartbeats still run).
 *  - Steps 6-7: non-fatal — inventory starts with whatever agents were found at
 *    step 5 (possibly empty). The scheduler will retry republishing next cycle.
 *  - Steps 8-9: heartbeat and task poll failures are logged but do not stop the daemon.
 *  - Step 10: non-fatal — WS client reconnects automatically on disconnect.
 *    If liveDispatchEnabled=false (LIVE_DISPATCH=false), step 10 is skipped entirely.
 *
 * TODO (future):
 *   - Start local policy engine before task polling
 */

import { createLogger, nowIso } from "@agentlink/utils";
import type { Agent } from "@agentlink/protocol";
import { PROTOCOL_VERSION } from "@agentlink/protocol";
import { getNodeConfig } from "./config";
import { loadOrCreateIdentity } from "./identity";
import { ensureEnrolled } from "./enrollment";
import { loadAdapters } from "./adapters/loader";
import { discoverAndPublish, type AdapterDiscoveryOutcome } from "./capabilities";
import { RuntimeInventory } from "./runtimeInventory";
import { startHeartbeat, HeartbeatHandle } from "./heartbeat";
import { startTaskPoller, TaskPollerHandle } from "./taskPoller";
import { startWsClient, WsClientHandle } from "./wsClient";
import { startDiscoveryScheduler, DiscoverySchedulerHandle } from "./discoveryScheduler";

const logger = createLogger("node");

async function main(): Promise<void> {
  logger.info("AgentLink Node Daemon starting", {
    protocol_version: PROTOCOL_VERSION,
  });

  // ── 1. Load configuration ────────────────────────────────────────────────
  const config = getNodeConfig();

  // ── 2. Load or create node identity ─────────────────────────────────────
  // First run: generates Ed25519 key pair → saves identity.json + node.key
  // Subsequent runs: reads identity.json, verifies node.key is present
  const identity = loadOrCreateIdentity(config.configDir);
  logger.info("Node identity ready", { node_id: identity.node_id });

  // ── 3. Ensure enrolled with control plane ────────────────────────────────
  // Returns immediately if a valid cached token exists in enrollment.json.
  // Contacts the API only if enrollment is missing, expired, or mismatched.
  let enrollment;
  try {
    enrollment = await ensureEnrolled(
      identity,
      config.configDir,
      config.controlPlaneUrl,
      config.deviceName
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(
      "Enrollment failed — cannot start without a valid session token",
      { error: message }
    );
    // Fail closed: no token means no authenticated operations are possible.
    process.exit(1);
  }

  logger.info("Node enrolled and authenticated", {
    node_id: enrollment.node_id,
    token_expires_at: enrollment.token_expires_at,
  });

  // ── 4. Load and initialize adapters ──────────────────────────────────────
  // Non-fatal: if an adapter package is not installed or fails to initialize,
  // a warning is logged and that adapter is skipped. The node continues with
  // whatever adapters loaded successfully.
  const adapters = await loadAdapters(config.installedAdapters ?? []);

  if (adapters.length > 0) {
    logger.info("Adapters loaded", {
      count: adapters.length,
      types: adapters.map((a) => a.type),
    });
  } else {
    logger.info("No adapters loaded — node will operate without agent discovery");
  }

  // ── 5. Discover agents and publish capabilities ───────────────────────────
  // Non-fatal: publish failure is logged but does not stop the daemon.
  // The node will still send heartbeats and can re-publish capabilities later.
  let discoveredAgents: Agent[] = [];
  let startupOutcomes: AdapterDiscoveryOutcome[] | null = null;

  try {
    const result = await discoverAndPublish(
      identity,
      enrollment,
      adapters,
      config.controlPlaneUrl
    );
    discoveredAgents = result.agents;
    startupOutcomes = result.outcomes;

    logger.info("Capability discovery complete", {
      node_id: identity.node_id,
      agents: result.agents.length,
      capabilities: result.capabilitiesCount,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(
      "Capability publication failed — node will run without published capabilities",
      { error: message }
    );
    // Continue: heartbeats and task polling still work without published capabilities.
  }

  // ── 6. Create shared RuntimeInventory (M12 + M17) ────────────────────────
  // The inventory is the single mutable source of truth for the node's current
  // agents, adapter routing map, and per-adapter health state. It is passed by
  // reference to the discovery scheduler (writer), task poller (reader), and
  // heartbeat (reader).
  // The scheduler calls inventory.updateWithOutcomes() after each successful
  // republish so newly-discovered or removed agents AND adapter health state
  // take effect without a node restart (M17).
  const inventory = new RuntimeInventory(adapters, discoveredAgents);

  // If startup discovery succeeded, initialize adapter health context immediately
  // so that the first heartbeat reports accurate per-adapter health rather than
  // "unknown" for all adapters (M17).
  if (startupOutcomes !== null) {
    inventory.updateWithOutcomes(startupOutcomes, nowIso());
  }

  // ── 7. Start periodic rediscovery scheduler (M11 + M12) ──────────────────
  // Republishes when inventory changes or forceRefreshEvery cycles elapsed.
  // Calls inventory.update() after each successful publish so all consumers
  // see the latest agent set immediately (M12).
  let discoverySchedulerHandle: DiscoverySchedulerHandle | null = null;

  if (adapters.length > 0) {
    discoverySchedulerHandle = startDiscoveryScheduler(
      identity,
      enrollment,
      adapters,
      inventory,
      config.controlPlaneUrl,
      discoveredAgents,
      config.discoveryIntervalMs,
      config.discoveryForceRefreshEvery
    );
    logger.info("Discovery scheduler started", {
      interval_ms: config.discoveryIntervalMs,
      force_refresh_every: config.discoveryForceRefreshEvery,
    });
  } else {
    logger.info("No adapters loaded — discovery scheduler not started");
  }

  // ── 8. Start authenticated heartbeat loop ────────────────────────────────
  // Reads agent_statuses from the live inventory on each emission (M12) so
  // agents added or removed after startup are reflected without a restart.
  const heartbeatHandle: HeartbeatHandle = startHeartbeat(
    identity,
    enrollment,
    config.controlPlaneUrl,
    config.heartbeatIntervalMs,
    inventory
  );

  // ── 9. Start task polling loop ────────────────────────────────────────────
  // Routes tasks via the live RuntimeInventory (M12) — adapter lookup happens
  // at claim time, not at startup, so newly-discovered agents are routable
  // without a node restart.
  // Non-fatal: individual task failures are caught and reported as failed results.
  const taskPollerHandle: TaskPollerHandle = startTaskPoller(
    identity,
    enrollment,
    inventory,
    config.controlPlaneUrl,
    config.taskPollIntervalMs ?? 15_000,
    config.maxConcurrentTasks ?? 4
  );

  // ── 10. Start live dispatch WebSocket client (M8) ────────────────────────
  // Non-fatal: reconnects automatically on disconnect.
  // Disabled by LIVE_DISPATCH=false env var.
  let wsClientHandle: WsClientHandle | null = null;

  if (config.liveDispatchEnabled) {
    wsClientHandle = startWsClient(
      identity.node_id,
      enrollment,
      config.liveDispatchWsUrl,
      taskPollerHandle,
    );
    logger.info("Live dispatch WebSocket client started", {
      ws_url: config.liveDispatchWsUrl,
    });
  } else {
    logger.info("Live dispatch disabled — relying on HTTP polling only");
  }

  logger.info("AgentLink Node Daemon running", {
    node_id: identity.node_id,
    control_plane_url: config.controlPlaneUrl,
    config_dir: config.configDir,
    device_name: config.deviceName,
    adapters: adapters.length,
    agents: inventory.size,
    live_dispatch: config.liveDispatchEnabled,
  });

  // ── 11. Graceful shutdown ─────────────────────────────────────────────────
  async function shutdown(signal: string): Promise<void> {
    logger.info("Shutdown signal received", { signal });
    wsClientHandle?.stop();
    discoverySchedulerHandle?.stop();
    heartbeatHandle.stop();
    taskPollerHandle.stop();

    // Shut down adapters cleanly so they can close connections and release resources.
    for (const adapter of adapters) {
      try {
        await adapter.shutdown();
      } catch (err) {
        logger.warn("Adapter shutdown error", {
          type: adapter.type,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    logger.info("AgentLink Node Daemon stopped");
    process.exit(0);
  }

  process.on("SIGINT", () => { void shutdown("SIGINT"); });
  process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Fatal error during node startup: ${message}\n`);
  process.exit(1);
});
