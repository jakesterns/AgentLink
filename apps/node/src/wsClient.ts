/**
 * apps/node — live dispatch WebSocket client (M8)
 *
 * Maintains a persistent WebSocket connection to the control plane's live
 * dispatch channel (/nodes/{node_id}/ws). When the server pushes a
 * `task_available` notification, the client immediately triggers an HTTP
 * poll cycle via the TaskPollerHandle — getting work with sub-second latency
 * rather than waiting for the next polling interval.
 *
 * Connection model:
 *  - One connection per node daemon process.
 *  - If the connection drops for any reason (network blip, server restart,
 *    token expiry), the client reconnects with exponential backoff.
 *  - Backoff: 1s → 2s → 4s → 8s → 16s → 30s (max), reset on clean connect.
 *
 * Fallback:
 *  - The existing HTTP polling loop (taskPoller.ts) continues running
 *    independently. If the WS connection is down, tasks are still picked
 *    up on the next polling interval — no tasks are lost.
 *
 * Authentication:
 *  - Node JWT passed as ?token= query param (WS upgrade cannot set headers).
 *
 * Message protocol:
 *  Server → Node: { type: "task_available", task_id, node_id }
 *                 { type: "cancel_requested", task_id, node_id }  (M10)
 *                 { type: "ping" }
 *  Node → Server: { type: "pong" }
 *                 { type: "ping" }   (node-initiated keepalive)
 */

import WebSocket from "ws";
import type { ServerToNodeMessage } from "@agentlink/protocol";
import { createLogger } from "@agentlink/utils";
import type { TaskPollerHandle } from "./taskPoller";
import type { EnrollmentState } from "./enrollment";

const logger = createLogger("node:ws-client");

/** Backoff delays in milliseconds: 1s, 2s, 4s, 8s, 16s, then cap at 30s. */
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

const PING_INTERVAL_MS = 25_000;  // keepalive ping every 25s

/** Handle returned by startWsClient — call stop() to disconnect and stop reconnecting. */
export interface WsClientHandle {
  stop: () => void;
}

/**
 * Start the live dispatch WebSocket client.
 *
 * @param nodeId          - This node's stable identity ID
 * @param enrollment      - Current enrollment state (holds the Bearer JWT)
 * @param wsBaseUrl       - WebSocket base URL, e.g. "ws://localhost:8000"
 * @param pollerHandle    - Task poller handle; triggerImmediatePoll() is called on notification
 */
export function startWsClient(
  nodeId: string,
  enrollment: EnrollmentState,
  wsBaseUrl: string,
  pollerHandle: TaskPollerHandle,
): WsClientHandle {
  let stopped = false;
  let ws: WebSocket | null = null;
  let reconnectAttempt = 0;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  function connect() {
    if (stopped) return;

    const url = `${wsBaseUrl}/nodes/${nodeId}/ws?token=${enrollment.token}`;
    logger.info("Connecting to live dispatch channel", { url: url.replace(/token=.*/, "token=<redacted>") });

    ws = new WebSocket(url);

    ws.on("open", () => {
      if (stopped) { ws?.close(); return; }
      logger.info("Live dispatch channel connected", { node_id: nodeId });
      reconnectAttempt = 0;

      // Start keepalive pings
      pingTimer = setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, PING_INTERVAL_MS);
    });

    ws.on("message", (data) => {
      let msg: ServerToNodeMessage;
      try {
        msg = JSON.parse(data.toString()) as ServerToNodeMessage;
      } catch {
        logger.warn("Received non-JSON message from control plane", { data: data.toString() });
        return;
      }

      switch (msg.type) {
        case "task_available":
          logger.debug("task_available notification received", {
            task_id: msg.task_id,
            node_id: msg.node_id,
          });
          pollerHandle.triggerImmediatePoll();
          break;

        case "cancel_requested":
          // M10: operator has requested cancellation of an executing task.
          // Notify the poller so it can cooperatively stop execution.
          logger.info("cancel_requested notification received", {
            task_id: msg.task_id,
            node_id: msg.node_id,
          });
          pollerHandle.notifyTaskCancelled(msg.task_id);
          break;

        case "ping":
          // Server-initiated ping — respond with pong
          ws?.send(JSON.stringify({ type: "pong" }));
          break;

        case "pong":
          // Response to our keepalive ping — no action needed
          break;

        default:
          logger.debug("Unknown WS message type", { msg });
      }
    });

    ws.on("close", (code, reason) => {
      clearPingTimer();
      const reasonStr = reason.toString() || "(none)";
      logger.info("Live dispatch channel closed", { code, reason: reasonStr });
      if (!stopped) scheduleReconnect();
    });

    ws.on("error", (err) => {
      logger.warn("Live dispatch WebSocket error", {
        error: err.message,
        node_id: nodeId,
      });
      // The "close" event fires after "error", so reconnect is handled there.
    });
  }

  function clearPingTimer() {
    if (pingTimer !== null) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  }

  function scheduleReconnect() {
    if (stopped) return;
    const delayMs = BACKOFF_MS[Math.min(reconnectAttempt, BACKOFF_MS.length - 1)];
    reconnectAttempt++;
    logger.info("Scheduling reconnect", { attempt: reconnectAttempt, delayMs });
    reconnectTimer = setTimeout(connect, delayMs);
  }

  // Start the first connection attempt.
  connect();

  return {
    stop: () => {
      stopped = true;
      clearPingTimer();
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (ws !== null) {
        ws.close(1000, "Node daemon shutting down");
        ws = null;
      }
      logger.info("Live dispatch client stopped", { node_id: nodeId });
    },
  };
}
