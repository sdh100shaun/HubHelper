import { PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import {
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  ScanCommand,
} from '@aws-sdk/client-dynamodb';
import { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { describe, expect, it, jest } from '@jest/globals';
import { type ConnectionStore, DynamoConnectionStore } from '../hosted/connection-store.js';
import { DynamoDeliveryLedger } from '../hosted/delivery-ledger.js';
import { MAX_RELAY_MESSAGE_BYTES, RelayBroadcaster } from '../hosted/relay-broadcaster.js';
import { SecretsManagerResolver } from '../hosted/secrets-manager-resolver.js';
import type { WebhookLogger } from '../services/webhooks/types.js';

type Sent = { input: Record<string, unknown> };

function fakeClient(respond: (command: Sent) => unknown = () => ({})) {
  const send = jest.fn(async (command: Sent) => respond(command));
  return { client: { send } as never, send };
}

describe('DynamoConnectionStore', () => {
  const NOW = 1_700_000_000_000;

  it('stores a connection with its principal and a TTL', async () => {
    const { client, send } = fakeClient();
    await new DynamoConnectionStore(client, 'conns', () => NOW).add(
      'abc=',
      'arn:aws:iam::1:user/dev'
    );
    const command = send.mock.calls[0][0];
    expect(command).toBeInstanceOf(PutItemCommand);
    expect(command.input).toEqual({
      TableName: 'conns',
      Item: {
        connectionId: { S: 'abc=' },
        connectedAt: { N: '1700000000' },
        expiresAt: { N: String(1700000000 + 3 * 3600) },
        principal: { S: 'arn:aws:iam::1:user/dev' },
      },
    });
  });

  it('omits the principal when there is none', async () => {
    const { client, send } = fakeClient();
    await new DynamoConnectionStore(client, 'conns').add('abc=');
    expect((send.mock.calls[0][0].input.Item as Record<string, unknown>).principal).toBeUndefined();
  });

  it('deletes a connection by ID', async () => {
    const { client, send } = fakeClient();
    await new DynamoConnectionStore(client, 'conns').remove('abc=');
    const command = send.mock.calls[0][0];
    expect(command).toBeInstanceOf(DeleteItemCommand);
    expect(command.input).toEqual({ TableName: 'conns', Key: { connectionId: { S: 'abc=' } } });
  });

  it('lists live connections across pages and skips expired rows', async () => {
    const pages = [
      {
        Items: [
          { connectionId: { S: 'a' }, expiresAt: { N: '2000000000' } },
          { connectionId: { S: 'expired' }, expiresAt: { N: '1' } },
        ],
        LastEvaluatedKey: { connectionId: { S: 'expired' } },
      },
      { Items: [{ connectionId: { S: 'b' } }, { expiresAt: { N: '2000000000' } }] },
    ];
    const { client, send } = fakeClient(() => pages.shift());
    const ids = await new DynamoConnectionStore(client, 'conns', () => NOW).list();
    expect(ids).toEqual(['a', 'b']);
    expect(send.mock.calls[0][0]).toBeInstanceOf(ScanCommand);
    expect(send.mock.calls[1][0].input.ExclusiveStartKey).toEqual({
      connectionId: { S: 'expired' },
    });
  });

  it('handles an empty table', async () => {
    const { client } = fakeClient(() => ({}));
    await expect(new DynamoConnectionStore(client, 'conns').list()).resolves.toEqual([]);
  });
});

describe('DynamoDeliveryLedger', () => {
  const NOW = 1_700_000_000_000;

  it('reads a delivery with a consistent read', async () => {
    const { client, send } = fakeClient(() => ({ Item: { deliveryId: { S: 'd1' } } }));
    await expect(new DynamoDeliveryLedger(client, 'deliveries').seen('d1')).resolves.toBe(true);
    const command = send.mock.calls[0][0];
    expect(command).toBeInstanceOf(GetItemCommand);
    expect(command.input).toEqual({
      TableName: 'deliveries',
      Key: { deliveryId: { S: 'd1' } },
      ConsistentRead: true,
    });
  });

  it('reports an unknown delivery as unseen', async () => {
    const { client } = fakeClient(() => ({}));
    await expect(new DynamoDeliveryLedger(client, 'deliveries').seen('d2')).resolves.toBe(false);
  });

  it('records a delivery with a four-day TTL', async () => {
    const { client, send } = fakeClient();
    await new DynamoDeliveryLedger(client, 'deliveries', () => NOW).record('d1');
    const command = send.mock.calls[0][0];
    expect(command).toBeInstanceOf(PutItemCommand);
    expect(command.input).toEqual({
      TableName: 'deliveries',
      Item: {
        deliveryId: { S: 'd1' },
        handledAt: { N: '1700000000' },
        expiresAt: { N: String(1_700_000_000 + 4 * 24 * 60 * 60) },
      },
    });
  });
});

describe('RelayBroadcaster', () => {
  const message = { type: 'webhook' as const, deliveryId: 'd', event: 'e', body: '{}' };

  function store(ids: string[]) {
    return {
      add: jest.fn(async () => {}),
      remove: jest.fn(async (_id: string) => {}),
      list: jest.fn(async () => ids),
    } satisfies ConnectionStore;
  }

  it('posts the message to every connection', async () => {
    const { client, send } = fakeClient();
    const result = await new RelayBroadcaster(client, store(['a', 'b'])).broadcast(message);
    expect(result).toEqual({ sent: 2, removed: 0, failed: 0 });
    const command = send.mock.calls[0][0];
    expect(command).toBeInstanceOf(PostToConnectionCommand);
    expect(JSON.parse(Buffer.from(command.input.Data as Uint8Array).toString())).toEqual(message);
  });

  it('removes connections that are gone and logs other failures', async () => {
    const connections = store(['gone', 'status-gone', 'broken', 'ok']);
    const { client } = fakeClient((command) => {
      const id = command.input.ConnectionId;
      if (id === 'gone') throw Object.assign(new Error('gone'), { name: 'GoneException' });
      if (id === 'status-gone') {
        throw Object.assign(new Error('x'), { $metadata: { httpStatusCode: 410 } });
      }
      if (id === 'broken') throw new Error('throttled');
      return {};
    });
    const logger: WebhookLogger = { info: jest.fn(), warn: jest.fn() };
    const result = await new RelayBroadcaster(client, connections, logger).broadcast(message);
    expect(result).toEqual({ sent: 1, removed: 2, failed: 1 });
    expect(connections.remove.mock.calls.map((c) => c[0])).toEqual(['gone', 'status-gone']);
    expect(logger.warn).toHaveBeenCalledWith('Relay post to broken failed: throttled');
  });

  it('survives a failure to remove a gone connection', async () => {
    const connections = store(['gone']);
    connections.remove.mockRejectedValue(new Error('ddb down'));
    const { client } = fakeClient(() => {
      throw Object.assign(new Error('gone'), { name: 'GoneException' });
    });
    await expect(new RelayBroadcaster(client, connections).broadcast(message)).resolves.toEqual({
      sent: 0,
      removed: 1,
      failed: 0,
    });
  });

  it('skips messages over the API Gateway size limit', async () => {
    const connections = store(['a']);
    const { client, send } = fakeClient();
    const logger: WebhookLogger = { info: jest.fn(), warn: jest.fn() };
    const result = await new RelayBroadcaster(client, connections, logger).broadcast({
      ...message,
      body: 'x'.repeat(MAX_RELAY_MESSAGE_BYTES),
    });
    expect(result.skipped).toBe('too-large');
    expect(send).not.toHaveBeenCalled();
    expect(connections.list).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('SecretsManagerResolver', () => {
  it('reads a prefixed secret and caches it', async () => {
    let now = 0;
    const { client, send } = fakeClient(() => ({ SecretString: 'https://hooks.slack.com/x' }));
    const resolver = new SecretsManagerResolver(client, {
      prefix: 'hubhelper/',
      ttlMs: 100,
      now: () => now,
    });
    await expect(resolver.resolve('SLACK')).resolves.toBe('https://hooks.slack.com/x');
    await resolver.resolve('SLACK');
    expect(send).toHaveBeenCalledTimes(1);
    const command = send.mock.calls[0][0];
    expect(command).toBeInstanceOf(GetSecretValueCommand);
    expect(command.input).toEqual({ SecretId: 'hubhelper/SLACK' });

    now = 101;
    await resolver.resolve('SLACK');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('fails for binary-only secrets', async () => {
    const { client } = fakeClient(() => ({ SecretBinary: new Uint8Array([1]) }));
    await expect(new SecretsManagerResolver(client).resolve('bin')).rejects.toThrow(
      'Secret "bin" has no string value'
    );
  });
});
