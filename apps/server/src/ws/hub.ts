import type { WebSocket } from 'ws';
import { serverEventSchema, type ServerEvent } from '@lablens/shared';

/**
 * Broadcast hub for the dashboard's live WebSocket channel.
 *
 * Clients subscribe to a session (or a lab) and receive events and
 * annotations as they are recorded. The hub keeps no history — a client that
 * connects late reads the backlog over REST and then follows the live stream.
 */

/** A connected client and what it is subscribed to. */
interface Client {
  id: number;
  socket: WebSocket;
  /** Session ids this client follows. */
  sessions: Set<string>;
  /** Lab ids this client follows. */
  labs: Set<string>;
}

/** A message a client sends over the WebSocket. */
export type ClientMessage =
  | { type: 'session.subscribe'; sessionId: string }
  | { type: 'session.unsubscribe'; sessionId: string }
  | { type: 'lab.subscribe'; labId: string }
  | { type: 'ping' };

export class BroadcastHub {
  readonly #clients = new Map<number, Client>();
  #nextId = 1;

  /** Number of currently connected clients. */
  get clientCount(): number {
    return this.#clients.size;
  }

  /** Registers a socket and returns a disposer. */
  add(socket: WebSocket): { clientId: number; dispose: () => void } {
    const id = this.#nextId++;
    const client: Client = { id, socket, sessions: new Set(), labs: new Set() };
    this.#clients.set(id, client);

    return {
      clientId: id,
      dispose: () => {
        this.#clients.delete(id);
      },
    };
  }

  /** Subscribes a client to a session. */
  subscribeSession(clientId: number, sessionId: string): void {
    this.#clients.get(clientId)?.sessions.add(sessionId);
  }

  /** Unsubscribes a client from a session. */
  unsubscribeSession(clientId: number, sessionId: string): void {
    this.#clients.get(clientId)?.sessions.delete(sessionId);
  }

  /** Subscribes a client to a lab. */
  subscribeLab(clientId: number, labId: string): void {
    this.#clients.get(clientId)?.labs.add(labId);
  }

  /** Sends an event to every client subscribed to the given session. */
  broadcastToSession(sessionId: string, event: ServerEvent): void {
    const payload = serverEventSchema.parse(event);
    for (const client of this.#clients.values()) {
      if (client.sessions.has(sessionId)) {
        this.#send(client, payload);
      }
    }
  }

  /** Sends an event to every client subscribed to the given lab. */
  broadcastToLab(labId: string, event: ServerEvent): void {
    const payload = serverEventSchema.parse(event);
    for (const client of this.#clients.values()) {
      if (client.labs.has(labId)) {
        this.#send(client, payload);
      }
    }
  }

  /** Sends an event to every connected client. */
  broadcast(event: ServerEvent): void {
    const payload = serverEventSchema.parse(event);
    for (const client of this.#clients.values()) {
      this.#send(client, payload);
    }
  }

  #send(client: Client, event: ServerEvent): void {
    // 1 === WebSocket.OPEN. The constant is spelled out so this module does
    // not depend on the `ws` runtime shape.
    if (client.socket.readyState !== 1) return;
    try {
      client.socket.send(JSON.stringify(event));
    } catch {
      // A socket that fails mid-send is dropped; the client can reconnect and
      // re-read the backlog over REST.
      this.#clients.delete(client.id);
    }
  }
}
