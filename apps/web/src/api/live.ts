import { serverEventSchema, type ServerEvent } from '@lablens/shared';

/**
 * The live channel.
 *
 * The server's WebSocket hub keeps no history, so the dashboard loads the
 * backlog over REST and then follows the live stream. This client owns the
 * socket, the subscriptions and the reconnect policy; the pages subscribe to
 * it through {@link useLiveSession}.
 */

/** The status of the live connection. */
export type ConnectionStatus = 'connecting' | 'open' | 'closed' | 'error';

/** A handler for a server event. */
export type ServerEventHandler = (event: ServerEvent) => void;

/** Options for {@link LiveChannel}. */
export interface LiveChannelOptions {
  /** The base URL of the API server. */
  baseUrl: string;
  /** The bearer token. Browsers cannot set headers on a WebSocket handshake,
   *  so the server also accepts the token as a `token` query parameter. */
  token: string;
  /** Called when the connection status changes. */
  onStatusChange?: (status: ConnectionStatus) => void;
  /** Called for every server event. */
  onEvent?: ServerEventHandler;
}

/** How long to wait before reconnecting, in milliseconds. */
const RECONNECT_DELAY_MS = 2000;

export class LiveChannel {
  readonly #options: LiveChannelOptions;
  readonly #handlers = new Set<ServerEventHandler>();
  readonly #sessions = new Set<string>();
  #socket: WebSocket | null = null;
  #status: ConnectionStatus = 'closed';
  #closedByUser = false;

  constructor(options: LiveChannelOptions) {
    this.#options = options;
  }

  /** The current connection status. */
  get status(): ConnectionStatus {
    return this.#status;
  }

  /** The sessions this channel follows. */
  get sessions(): readonly string[] {
    return [...this.#sessions];
  }

  /** Opens the socket, if it is not already open. */
  connect(): void {
    if (
      this.#socket !== null &&
      (this.#socket.readyState === WebSocket.OPEN ||
        this.#socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.#closedByUser = false;
    this.#setStatus('connecting');

    const url = new URL('/api/ws', this.#options.baseUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('token', this.#options.token);

    const socket = new WebSocket(url.toString());
    this.#socket = socket;

    socket.addEventListener('open', () => {
      this.#setStatus('open');
      // Re-subscribe on every (re)connect: the server holds no state for us.
      for (const sessionId of this.#sessions) {
        this.#send({ type: 'session.subscribe', sessionId });
      }
    });

    socket.addEventListener('message', (message: MessageEvent<string>) => {
      let decoded: unknown;
      try {
        decoded = JSON.parse(message.data);
      } catch {
        return;
      }
      const parsed = serverEventSchema.safeParse(decoded);
      if (!parsed.success) return;
      this.#dispatch(parsed.data);
    });

    socket.addEventListener('error', () => {
      this.#setStatus('error');
    });

    socket.addEventListener('close', () => {
      this.#socket = null;
      this.#setStatus('closed');
      if (this.#closedByUser) return;
      // Reconnect so a server restart does not permanently silence the page.
      window.setTimeout(() => {
        if (!this.#closedByUser) this.connect();
      }, RECONNECT_DELAY_MS);
    });
  }

  /** Closes the socket and stops reconnecting. */
  close(): void {
    this.#closedByUser = true;
    this.#socket?.close();
    this.#socket = null;
    this.#setStatus('closed');
  }

  /** Follows a session's live events. */
  subscribeSession(sessionId: string): void {
    if (this.#sessions.has(sessionId)) return;
    this.#sessions.add(sessionId);
    this.#send({ type: 'session.subscribe', sessionId });
  }

  /** Stops following a session. */
  unsubscribeSession(sessionId: string): void {
    if (!this.#sessions.has(sessionId)) return;
    this.#sessions.delete(sessionId);
    this.#send({ type: 'session.unsubscribe', sessionId });
  }

  /** Registers an event handler and returns its disposer. */
  addHandler(handler: ServerEventHandler): () => void {
    this.#handlers.add(handler);
    return () => {
      this.#handlers.delete(handler);
    };
  }

  /** Sends a raw message to the server. */
  #send(message: { type: string; sessionId?: string }): void {
    if (this.#socket === null || this.#socket.readyState !== WebSocket.OPEN) return;
    this.#socket.send(JSON.stringify(message));
  }

  /** Delivers an event to every handler. */
  #dispatch(event: ServerEvent): void {
    this.#options.onEvent?.(event);
    for (const handler of this.#handlers) handler(event);
  }

  /** Records a status change and tells the owner. */
  #setStatus(status: ConnectionStatus): void {
    if (this.#status === status) return;
    this.#status = status;
    this.#options.onStatusChange?.(status);
  }
}
