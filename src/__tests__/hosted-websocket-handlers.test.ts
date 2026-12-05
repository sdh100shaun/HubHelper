import { describe, expect, it, jest } from '@jest/globals';
import type { ConnectionStore } from '../hosted/connection-store.js';
import { createWebSocketHandlers } from '../hosted/websocket-handlers.js';
import type { WebhookLogger } from '../services/webhooks/types.js';

describe('createWebSocketHandlers', () => {
  function storeMock() {
    return {
      add: jest.fn(async (_id: string, _principal?: string) => {}),
      remove: jest.fn(async (_id: string) => {}),
      list: jest.fn(async () => [] as string[]),
    } satisfies ConnectionStore;
  }
  const context = (body?: string, userArn?: string | null) => ({
    requestContext: { connectionId: 'c1', routeKey: '$default', identity: { userArn } },
    body,
  });

  it('records connections with the IAM principal', async () => {
    const store = storeMock();
    const logger: WebhookLogger = { info: jest.fn(), warn: jest.fn() };
    const ws = createWebSocketHandlers(store, logger);
    await expect(ws.connect(context(undefined, 'arn:aws:iam::1:role/dev'))).resolves.toEqual({
      statusCode: 200,
    });
    expect(store.add).toHaveBeenCalledWith('c1', 'arn:aws:iam::1:role/dev');
    expect(logger.info).toHaveBeenCalledWith(
      'Relay connection c1 opened by arn:aws:iam::1:role/dev'
    );
  });

  it('records connections without a principal', async () => {
    const store = storeMock();
    await createWebSocketHandlers(store).connect(context(undefined, null));
    expect(store.add).toHaveBeenCalledWith('c1', undefined);
  });

  it('removes connections on disconnect', async () => {
    const store = storeMock();
    await createWebSocketHandlers(store).disconnect(context());
    expect(store.remove).toHaveBeenCalledWith('c1');
  });

  it('answers heartbeats and refuses anything else', async () => {
    const ws = createWebSocketHandlers(storeMock());
    await expect(ws.message(context('{"action":"ping"}'))).resolves.toEqual({
      statusCode: 200,
      body: 'pong',
    });
    expect((await ws.message(context('{"action":"send"}'))).statusCode).toBe(400);
    expect((await ws.message(context('not json'))).body).toBe('invalid message');
    expect((await ws.message(context())).statusCode).toBe(400);
  });
});
