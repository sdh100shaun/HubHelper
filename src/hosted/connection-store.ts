import {
  DeleteItemCommand,
  type DynamoDBClient,
  PutItemCommand,
  ScanCommand,
} from '@aws-sdk/client-dynamodb';

/** Open relay connections. */
export interface ConnectionStore {
  add(connectionId: string, principal?: string): Promise<void>;
  remove(connectionId: string): Promise<void>;
  list(): Promise<string[]>;
}

/** API Gateway closes WebSocket connections after two hours; keep rows a little longer. */
const CONNECTION_TTL_SECONDS = 3 * 60 * 60;

/**
 * DynamoDB-backed store keyed on `connectionId`. Rows carry an `expiresAt` TTL
 * so a missed `$disconnect` cannot leave stale connections behind for long.
 */
export class DynamoConnectionStore implements ConnectionStore {
  constructor(
    private readonly client: Pick<DynamoDBClient, 'send'>,
    private readonly tableName: string,
    private readonly now: () => number = Date.now
  ) {}

  async add(connectionId: string, principal?: string): Promise<void> {
    const nowSeconds = Math.floor(this.now() / 1000);
    await this.client.send(
      new PutItemCommand({
        TableName: this.tableName,
        Item: {
          connectionId: { S: connectionId },
          connectedAt: { N: String(nowSeconds) },
          expiresAt: { N: String(nowSeconds + CONNECTION_TTL_SECONDS) },
          ...(principal ? { principal: { S: principal } } : {}),
        },
      })
    );
  }

  async remove(connectionId: string): Promise<void> {
    await this.client.send(
      new DeleteItemCommand({
        TableName: this.tableName,
        Key: { connectionId: { S: connectionId } },
      })
    );
  }

  /** A scan is fine here: the table holds one row per listening developer. */
  async list(): Promise<string[]> {
    const ids: string[] = [];
    let startKey: Record<string, unknown> | undefined;
    const nowSeconds = Math.floor(this.now() / 1000);
    do {
      const page = await this.client.send(
        new ScanCommand({
          TableName: this.tableName,
          ProjectionExpression: 'connectionId, expiresAt',
          ExclusiveStartKey: startKey as never,
        })
      );
      for (const item of page.Items ?? []) {
        const id = item.connectionId?.S;
        const expiresAt = Number(item.expiresAt?.N ?? Number.POSITIVE_INFINITY);
        // DynamoDB deletes expired rows lazily, so filter them here too.
        if (id && expiresAt > nowSeconds) ids.push(id);
      }
      startKey = page.LastEvaluatedKey;
    } while (startKey);
    return ids;
  }
}
