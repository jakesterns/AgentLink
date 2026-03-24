/**
 * AgentLink Protocol — WebSocket message types (M8/M10)
 *
 * Defines the message shapes exchanged over the real-time dispatch channel
 * between the control plane (apps/api) and edge nodes (apps/node).
 *
 * Channel: WS /nodes/{node_id}/ws?token=<node_jwt>
 *
 * Server → Node messages:
 *   WsTaskAvailable    — a task is waiting to be claimed by this node
 *   WsCancelRequested  — operator has requested cancellation of an executing task (M10)
 *   WsPing             — keepalive ping from server
 *
 * Node → Server messages:
 *   WsPong     — response to a WsPing
 *   WsNodePing — node-initiated keepalive (server responds with WsPong)
 */

/** Server → Node: a task has become available for this node to claim. */
export interface WsTaskAvailable {
  type: "task_available";
  task_id: string;
  node_id: string;
}

/**
 * Server → Node: operator has requested cancellation of an executing task.
 * The node should stop execution cooperatively and submit a cancelled result.
 * If the adapter implements cancelTask(), the node will call it.
 */
export interface WsCancelRequested {
  type: "cancel_requested";
  task_id: string;
  node_id: string;
}

/** Server → Node: keepalive ping. */
export interface WsPing {
  type: "ping";
}

/** Server → Node: pong response to a node-initiated ping. */
export interface WsPong {
  type: "pong";
}

/** Node → Server: acknowledge a server ping. */
export interface WsNodePong {
  type: "pong";
}

/** Node → Server: node-initiated keepalive. */
export interface WsNodePing {
  type: "ping";
}

/** Union of all messages the server may send to a node. */
export type ServerToNodeMessage = WsTaskAvailable | WsCancelRequested | WsPing | WsPong;

/** Union of all messages a node may send to the server. */
export type NodeToServerMessage = WsNodePong | WsNodePing;
