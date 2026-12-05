import { describe, expect, it, jest } from '@jest/globals';
import { readConnectionsTable, readHostedConfig } from '../hosted/config.js';
import type { ConnectionStore } from '../hosted/connection-store.js';
import { createReceiver } from '../hosted/receiver.js';
import { createWebSocketHandlers } from '../hosted/websocket-handlers.js';
import { WebhookEventHandler } from '../services/webhooks/event-handler.js';
import type { DeliveryResult } from '../services/webhooks/notifiers/types.js';
import { OwnerLookup } from '../services/webhooks/owner-lookup.js';
import type { ProtectionAlert, WebhookLogger } from '../services/webhooks/types.js';
import { signedRequest, TEST_WEBHOOK_SECRET } from './helpers/webhook-fixtures.js';

function setup(
  options: { relay?: boolean; dispatchFails?: boolean; results?: DeliveryResult[] } = {}
) {
  const handler = new WebhookEventHandler({
    ownerLookup: new OwnerLookup({
      getRole: async (_org, login) => (login === 'owner-user' ? 'admin' : 'member'),
    }),
    secret: TEST_WEBHOOK_SECRET,
  });
  const dispatch = jest.fn(async (_alert: ProtectionAlert): Promise<DeliveryResult[]> => {
    if (options.dispatchFails) throw new Error('routing broken');
    if (options.results) return options.results;
    return [
      { destination: 's', channel: 'slack', ok: true },
      { destination: 't', channel: 'teams', ok: false, error: 'HTTP 500' },
    ];
  });
  const broadcast = jest.fn(async () => ({ sent: 1, removed: 0, failed: 0 }));
  const logger: WebhookLogger = { info: jest.fn(), warn: jest.fn() };
  const record = jest.fn(async (_id: string) => {});
  const receive = createReceiver({
    handler,
    dispatcher: { dispatch },
    relay: options.relay === false ? undefined : { broadcast },
    ledger: { record },
    logger,
  });
  return { receive, dispatch, broadcast, logger, record };
}

function httpEvent(event: string, fixture: string, base64 = false) {
  const request = signedRequest(event, fixture);
  const body = request.rawBody.toString();
  return {
    headers: Object.fromEntries(
      Object.entries(request.headers).map(([key, value]) => [key.toLowerCase(), value])
    ),
    body: base64 ? Buffer.from(body).toString('base64') : body,
    isBase64Encoded: base64,
  };
}

describe('createReceiver', () => {
  it('alerts, relays and answers 202 for an owner change', async () => {
    const { receive, dispatch, broadcast, logger } = setup();
    const event = httpEvent('branch_protection_rule', 'branch-protection-rule-deleted');
    const result = await receive(event);
    expect(result.statusCode).toBe(202);
    expect(JSON.parse(result.body)).toEqual({ message: 'alerted' });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith({
      type: 'webhook',
      deliveryId: 'delivery-branch-protection-rule-deleted',
      event: 'branch_protection_rule',
      body: event.body,
    });
    expect(logger.info).toHaveBeenCalledWith(
      'Alert delivery-branch-protection-rule-deleted sent to 1/2 destinations'
    );
  });

  it('verifies base64-encoded bodies against the decoded bytes', async () => {
    const { receive } = setup();
    const result = await receive(
      httpEvent('branch_protection_rule', 'branch-protection-rule-deleted', true)
    );
    expect(result.statusCode).toBe(202);
  });

  it('relays member changes without alerting', async () => {
    const { receive, dispatch, broadcast } = setup();
    const result = await receive(
      httpEvent('branch_protection_rule', 'branch-protection-rule-edited')
    );
    expect(JSON.parse(result.body).message).toBe('logged');
    expect(dispatch).not.toHaveBeenCalled();
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it('answers 401 for a bad signature and does nothing else', async () => {
    const { receive, dispatch, broadcast } = setup();
    const event = httpEvent('branch_protection_rule', 'branch-protection-rule-deleted');
    event.headers['x-hub-signature-256'] = 'sha256=00';
    const result = await receive(event);
    expect(result.statusCode).toBe(401);
    expect(dispatch).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('answers 400 for other rejected requests', async () => {
    const { receive } = setup();
    const event = httpEvent('branch_protection_rule', 'branch-protection-rule-deleted');
    delete event.headers['x-github-delivery'];
    expect((await receive(event)).statusCode).toBe(400);
  });

  it('acknowledges ignored events and duplicates with 202', async () => {
    const { receive, broadcast } = setup();
    const ping = await receive(httpEvent('ping', 'branch-protection-rule-deleted'));
    expect(ping.statusCode).toBe(202);
    expect(JSON.parse(ping.body).message).toBe('ignored: ping');

    const event = httpEvent('branch_protection_rule', 'branch-protection-rule-deleted');
    await receive(event);
    const again = await receive(event);
    expect(JSON.parse(again.body).message).toBe('duplicate delivery');
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it('records a delivery once an alert reaches a destination', async () => {
    const { receive, record } = setup();
    await receive(httpEvent('branch_protection_rule', 'branch-protection-rule-deleted'));
    expect(record).toHaveBeenCalledWith('delivery-branch-protection-rule-deleted');
  });

  it('records logged changes', async () => {
    const { receive, record } = setup();
    await receive(httpEvent('branch_protection_rule', 'branch-protection-rule-edited'));
    expect(record).toHaveBeenCalledWith('delivery-branch-protection-rule-edited');
  });

  it('lets a redelivery try again when every destination failed', async () => {
    const { receive, dispatch, record } = setup({
      results: [{ destination: 's', channel: 'slack', ok: false, error: 'HTTP 500' }],
    });
    const event = httpEvent('branch_protection_rule', 'branch-protection-rule-deleted');
    await receive(event);
    const again = await receive(event);
    expect(JSON.parse(again.body).message).toBe('alerted');
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(record).not.toHaveBeenCalled();
  });

  it('records a delivery for an organisation with no destinations', async () => {
    const { receive, record } = setup({ results: [] });
    await receive(httpEvent('branch_protection_rule', 'branch-protection-rule-deleted'));
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('still answers 202 when the ledger cannot be written, and logs it', async () => {
    const { receive, record, logger } = setup();
    record.mockRejectedValueOnce(new Error('throttled'));
    const result = await receive(
      httpEvent('branch_protection_rule', 'branch-protection-rule-deleted')
    );
    expect(result.statusCode).toBe(202);
    expect(logger.warn).toHaveBeenCalledWith(
      'Could not record delivery delivery-branch-protection-rule-deleted: throttled'
    );
  });

  it('still answers 202 when alerting fails, and logs it', async () => {
    const { receive, logger } = setup({ dispatchFails: true });
    const result = await receive(
      httpEvent('branch_protection_rule', 'branch-protection-rule-deleted')
    );
    expect(result.statusCode).toBe(202);
    expect(logger.warn).toHaveBeenCalledWith(
      'Delivery delivery-branch-protection-rule-deleted: routing broken'
    );
  });

  it('adds the compliance verdict before alerting', async () => {
    const { dispatch } = setup();
    const withVerdict = createReceiver({
      handler: new WebhookEventHandler({
        ownerLookup: new OwnerLookup({ getRole: async () => 'admin' }),
        secret: TEST_WEBHOOK_SECRET,
      }),
      dispatcher: { dispatch },
      verdict: { check: async () => ({ status: 'non-compliant', findings: [] }) },
    });
    await withVerdict(httpEvent('branch_protection_rule', 'branch-protection-rule-deleted'));
    expect(dispatch.mock.calls[0][0].compliance).toEqual({ status: 'non-compliant', findings: [] });
  });

  it('works without a relay and with a missing body', async () => {
    const { receive, dispatch } = setup({ relay: false });
    const ok = await receive(httpEvent('branch_protection_rule', 'branch-protection-rule-deleted'));
    expect(ok.statusCode).toBe(202);
    expect(dispatch).toHaveBeenCalled();
    expect((await receive({})).statusCode).toBe(401);
  });
});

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

describe('readHostedConfig', () => {
  const valid = {
    WEBHOOK_SECRET_ID: 'hubhelper/webhook-secret',
    GITHUB_APP_ID: '123',
    GITHUB_APP_PRIVATE_KEY_SECRET_ID: 'hubhelper/app-key',
    ALERT_ROUTING_YAML: 'version: 1',
    CONNECTIONS_TABLE: 'conns',
  };

  it('applies defaults', () => {
    expect(readHostedConfig(valid)).toEqual({
      ...valid,
      NOTIFIER_SECRET_PREFIX: 'hubhelper/',
      COMPLIANCE_PROFILE: 'policies/branch-protection.yaml',
    });
  });

  it('names every problem', () => {
    expect(() =>
      readHostedConfig({ ...valid, GITHUB_APP_ID: 'abc', RELAY_ENDPOINT: 'nope' })
    ).toThrow(/GITHUB_APP_ID: must be the numeric App ID; RELAY_ENDPOINT/);
  });

  it('reads the connections table for the WebSocket handlers', () => {
    expect(readConnectionsTable({ CONNECTIONS_TABLE: 't' })).toBe('t');
    expect(() => readConnectionsTable({})).toThrow(/CONNECTIONS_TABLE/);
  });
});
