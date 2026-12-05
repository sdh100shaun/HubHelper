import { RELAY_HEARTBEAT_MS, RELAY_INITIAL_BACKOFF_MS, RELAY_MAX_BACKOFF_MS } from './defaults.js';
import { parseRelayMessage, RELAY_HEARTBEAT, type RelayMessage } from './relay-protocol.js';
import { silentLogger, type WebhookLogger } from './types.js';

/** The parts of the WHATWG WebSocket the client uses; Node 22+ provides it globally. */
export interface WebSocketLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface RelayClientOptions {
  /** Returns the URL to connect to; called before every (re)connect so signatures stay fresh. */
  connectUrl: () => Promise<string>;
  onMessage: (message: RelayMessage) => Promise<void> | void;
  /** Connection state changes, for status output. */
  onStatus?: (status: 'connected' | 'reconnecting', detail?: string) => void;
  createSocket?: WebSocketFactory;
  /** Default 5 minutes: half of API Gateway's 10-minute idle timeout. */
  heartbeatMs?: number;
  /** Reconnect delay starts at this and doubles up to `maxBackoffMs`. Default 1 s. */
  initialBackoffMs?: number;
  /** Default 60 s. */
  maxBackoffMs?: number;
  logger?: WebhookLogger;
}

const defaultSocketFactory: WebSocketFactory = (url) =>
  new WebSocket(url) as unknown as WebSocketLike;

/**
 * Listens on the hosted relay and keeps listening: it sends heartbeats,
 * reconnects with backoff when API Gateway closes the socket (idle timeout,
 * the two-hour limit, deploys), and re-signs the URL on each attempt.
 */
export class RelayClient {
  private readonly heartbeatMs: number;
  private readonly initialBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly createSocket: WebSocketFactory;
  private readonly logger: WebhookLogger;
  private socket?: WebSocketLike;
  private heartbeat?: ReturnType<typeof setInterval>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private backoffMs: number;
  private stopped = false;
  private resolveStopped?: () => void;
  /** Messages are handled one at a time, in arrival order. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: RelayClientOptions) {
    this.heartbeatMs = options.heartbeatMs ?? RELAY_HEARTBEAT_MS;
    this.initialBackoffMs = options.initialBackoffMs ?? RELAY_INITIAL_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? RELAY_MAX_BACKOFF_MS;
    this.backoffMs = this.initialBackoffMs;
    this.createSocket = options.createSocket ?? defaultSocketFactory;
    this.logger = options.logger ?? silentLogger;
  }

  /** Connect and resolve once {@link stop} has been called. */
  start(): Promise<void> {
    this.stopped = false;
    const done = new Promise<void>((resolve) => {
      this.resolveStopped = resolve;
    });
    void this.connect();
    return done;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    this.clearHeartbeat();
    this.socket?.close(1000, 'client stopping');
    this.socket = undefined;
    void this.queue.then(() => this.resolveStopped?.());
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    let url: string;
    try {
      url = await this.options.connectUrl();
    } catch (error) {
      this.scheduleReconnect(`could not sign relay URL: ${(error as Error).message}`);
      return;
    }
    if (this.stopped) return;

    const socket = this.createSocket(url);
    this.socket = socket;

    socket.onopen = () => {
      this.backoffMs = this.initialBackoffMs;
      this.options.onStatus?.('connected');
      this.clearHeartbeat();
      this.heartbeat = setInterval(() => socket.send(RELAY_HEARTBEAT), this.heartbeatMs);
    };

    socket.onmessage = (event) => {
      const message = parseRelayMessage(String(event.data));
      if (!message) return;
      this.queue = this.queue
        .then(() => this.options.onMessage(message))
        .catch((error: Error) =>
          this.logger.warn(`Failed to handle delivery ${message.deliveryId}: ${error.message}`)
        );
    };

    // A failed handshake may raise only an error event, so either event reconnects.
    socket.onerror = () => this.disconnected(socket, 'connection failed');
    socket.onclose = (event) =>
      this.disconnected(socket, event.code ? `closed with code ${event.code}` : 'closed');
  }

  /** Reconnect once per socket, whichever of error and close arrives first. */
  private disconnected(socket: WebSocketLike, detail: string): void {
    if (this.socket !== socket) return;
    this.clearHeartbeat();
    this.socket = undefined;
    socket.close();
    this.scheduleReconnect(detail);
  }

  private scheduleReconnect(detail: string): void {
    if (this.stopped) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, this.maxBackoffMs);
    this.options.onStatus?.('reconnecting', `${detail}; retrying in ${Math.round(delay / 1000)}s`);
    this.reconnectTimer = setTimeout(() => void this.connect(), delay);
  }

  private clearHeartbeat(): void {
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }
}
