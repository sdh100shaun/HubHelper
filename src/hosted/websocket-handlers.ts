import { silentLogger, type WebhookLogger } from '../services/webhooks/types.js';
import type { ConnectionStore } from './connection-store.js';
import type { WebSocketEvent, WebSocketResult } from './types.js';

/**
 * Handlers for the relay's WebSocket routes. `$connect` is protected by IAM
 * authorisation in API Gateway, so a request that reaches this code has
 * already been signed by an allowed principal.
 */
export function createWebSocketHandlers(
  store: ConnectionStore,
  logger: WebhookLogger = silentLogger
) {
  return {
    async connect(event: WebSocketEvent): Promise<WebSocketResult> {
      const { connectionId, identity } = event.requestContext;
      await store.add(connectionId, identity?.userArn ?? undefined);
      logger.info(`Relay connection ${connectionId} opened by ${identity?.userArn ?? 'unknown'}`);
      return { statusCode: 200 };
    },

    async disconnect(event: WebSocketEvent): Promise<WebSocketResult> {
      await store.remove(event.requestContext.connectionId);
      return { statusCode: 200 };
    },

    /**
     * Clients send `{"action":"ping"}` every few minutes so API Gateway's
     * 10-minute idle timeout never closes the socket. Nothing else is accepted.
     */
    async message(event: WebSocketEvent): Promise<WebSocketResult> {
      let action: unknown;
      try {
        action = (JSON.parse(event.body ?? '{}') as { action?: unknown }).action;
      } catch {
        return { statusCode: 400, body: 'invalid message' };
      }
      return action === 'ping'
        ? { statusCode: 200, body: 'pong' }
        : { statusCode: 400, body: 'unsupported action' };
    },
  };
}
