import {
  type ApiGatewayManagementApiClient,
  PostToConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi';
import { API_GATEWAY_MAX_MESSAGE_BYTES } from '../services/webhooks/defaults.js';
import { silentLogger, type WebhookLogger } from '../services/webhooks/types.js';
import type { ConnectionStore } from './connection-store.js';
import type { RelayMessage } from './types.js';

export const MAX_RELAY_MESSAGE_BYTES = API_GATEWAY_MAX_MESSAGE_BYTES;

export interface BroadcastResult {
  sent: number;
  removed: number;
  failed: number;
  skipped?: 'too-large';
}

/** Pushes verified webhook events to every open relay connection. */
export class RelayBroadcaster {
  constructor(
    private readonly client: Pick<ApiGatewayManagementApiClient, 'send'>,
    private readonly connections: ConnectionStore,
    private readonly logger: WebhookLogger = silentLogger
  ) {}

  async broadcast(message: RelayMessage): Promise<BroadcastResult> {
    const data = Buffer.from(JSON.stringify(message));
    if (data.byteLength > MAX_RELAY_MESSAGE_BYTES) {
      this.logger.warn(
        `Delivery ${message.deliveryId} is ${data.byteLength} bytes, over the relay limit; not relayed`
      );
      return { sent: 0, removed: 0, failed: 0, skipped: 'too-large' };
    }

    const ids = await this.connections.list();
    const outcomes = await Promise.all(ids.map((id) => this.post(id, data)));
    return {
      sent: outcomes.filter((o) => o === 'sent').length,
      removed: outcomes.filter((o) => o === 'removed').length,
      failed: outcomes.filter((o) => o === 'failed').length,
    };
  }

  private async post(
    connectionId: string,
    data: Uint8Array
  ): Promise<'sent' | 'removed' | 'failed'> {
    try {
      await this.client.send(
        new PostToConnectionCommand({ ConnectionId: connectionId, Data: data })
      );
      return 'sent';
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode;
      if ((error as Error).name === 'GoneException' || status === 410) {
        await this.connections.remove(connectionId).catch(() => {});
        return 'removed';
      }
      this.logger.warn(`Relay post to ${connectionId} failed: ${(error as Error).message}`);
      return 'failed';
    }
  }
}
