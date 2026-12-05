import { type DynamoDBClient, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { DELIVERY_LEDGER_TTL_SECONDS } from '../services/webhooks/defaults.js';
import type { DeliveryLedger } from '../services/webhooks/types.js';

/**
 * DynamoDB-backed record of handled deliveries, keyed on GitHub's delivery ID,
 * so every Lambda instance recognises a redelivery. Rows expire through the
 * table's `expiresAt` TTL.
 */
export class DynamoDeliveryLedger implements DeliveryLedger {
  constructor(
    private readonly client: Pick<DynamoDBClient, 'send'>,
    private readonly tableName: string,
    private readonly now: () => number = Date.now
  ) {}

  async seen(deliveryId: string): Promise<boolean> {
    const { Item } = await this.client.send(
      new GetItemCommand({
        TableName: this.tableName,
        Key: { deliveryId: { S: deliveryId } },
        ConsistentRead: true,
      })
    );
    return Item !== undefined;
  }

  async record(deliveryId: string): Promise<void> {
    const nowSeconds = Math.floor(this.now() / 1000);
    await this.client.send(
      new PutItemCommand({
        TableName: this.tableName,
        Item: {
          deliveryId: { S: deliveryId },
          handledAt: { N: String(nowSeconds) },
          expiresAt: { N: String(nowSeconds + DELIVERY_LEDGER_TTL_SECONDS) },
        },
      })
    );
  }
}
