import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { RelayClient, type WebSocketLike } from '../services/webhooks/relay-client.js';
import { parseRelayUrl, presignRelayUrl } from '../services/webhooks/relay-presigner.js';
import { parseRelayMessage, RELAY_HEARTBEAT } from '../services/webhooks/relay-protocol.js';

class FakeSocket implements WebSocketLike {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  sent: string[] = [];
  closed = false;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

const relayMessage = (id: string) =>
  JSON.stringify({ type: 'webhook', deliveryId: id, event: 'repository_ruleset', body: '{}' });

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('RelayClient', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function setup(overrides: Partial<ConstructorParameters<typeof RelayClient>[0]> = {}) {
    const sockets: FakeSocket[] = [];
    const received: string[] = [];
    const statuses: string[] = [];
    let n = 0;
    const client = new RelayClient({
      connectUrl: async () => `wss://relay/${++n}`,
      onMessage: (message) => {
        received.push(message.deliveryId);
      },
      onStatus: (status, detail) => statuses.push(detail ? `${status}: ${detail}` : status),
      createSocket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
      heartbeatMs: 1000,
      ...overrides,
    });
    return { client, sockets, received, statuses };
  }

  it('connects, delivers relay messages in order and ignores other frames', async () => {
    const { client, sockets, received, statuses } = setup();
    const done = client.start();
    await flush();
    sockets[0].onopen?.({});
    sockets[0].onmessage?.({ data: relayMessage('a') });
    sockets[0].onmessage?.({ data: 'pong' });
    sockets[0].onmessage?.({ data: relayMessage('b') });
    await flush();
    expect(received).toEqual(['a', 'b']);
    expect(statuses).toEqual(['connected']);
    client.stop();
    await expect(done).resolves.toBeUndefined();
    expect(sockets[0].closed).toBe(true);
  });

  it('sends heartbeats while connected', async () => {
    const { client, sockets } = setup();
    void client.start();
    await flush();
    sockets[0].onopen?.({});
    jest.advanceTimersByTime(2500);
    expect(sockets[0].sent).toEqual([RELAY_HEARTBEAT, RELAY_HEARTBEAT]);
    client.stop();
    jest.advanceTimersByTime(5000);
    expect(sockets[0].sent).toHaveLength(2);
  });

  it('reconnects with a fresh URL and doubling backoff, reset after a good connection', async () => {
    const { client, sockets, statuses } = setup({ initialBackoffMs: 100, maxBackoffMs: 300 });
    void client.start();
    await flush();
    sockets[0].onclose?.({ code: 1001 });
    // A late error from the same socket must not schedule a second reconnect.
    sockets[0].onerror?.({});
    expect(statuses).toEqual(['reconnecting: closed with code 1001; retrying in 0s']);

    jest.advanceTimersByTime(100);
    await flush();
    expect(sockets.map((s) => s.url)).toEqual(['wss://relay/1', 'wss://relay/2']);
    sockets[1].onerror?.({});
    jest.advanceTimersByTime(199);
    await flush();
    expect(sockets).toHaveLength(2);
    jest.advanceTimersByTime(1);
    await flush();
    expect(sockets).toHaveLength(3);

    sockets[2].onopen?.({});
    sockets[2].onclose?.({});
    expect(statuses.at(-1)).toBe('reconnecting: closed; retrying in 0s');
    jest.advanceTimersByTime(100);
    await flush();
    expect(sockets).toHaveLength(4);
    client.stop();
  });

  it('caps the backoff', async () => {
    const { client, sockets, statuses } = setup({ initialBackoffMs: 1000, maxBackoffMs: 2000 });
    void client.start();
    for (let i = 0; i < 3; i++) {
      await flush();
      sockets[i].onerror?.({});
      jest.advanceTimersByTime(2000);
    }
    expect(statuses.map((s) => s.replace(/.*retrying in /, ''))).toEqual(['1s', '2s', '2s']);
    client.stop();
  });

  it('retries when the URL cannot be signed', async () => {
    let attempts = 0;
    const { client, sockets, statuses } = setup({
      connectUrl: async () => {
        attempts++;
        if (attempts === 1) throw new Error('no AWS credentials');
        return 'wss://relay/ok';
      },
      initialBackoffMs: 50,
    });
    void client.start();
    await flush();
    expect(statuses[0]).toBe(
      'reconnecting: could not sign relay URL: no AWS credentials; retrying in 0s'
    );
    jest.advanceTimersByTime(50);
    await flush();
    expect(sockets[0].url).toBe('wss://relay/ok');
    client.stop();
  });

  it('logs handler failures and keeps going', async () => {
    const warn = jest.fn();
    const { client, sockets } = setup({
      onMessage: (message) => {
        if (message.deliveryId === 'bad') throw new Error('boom');
      },
      logger: { info: jest.fn(), warn },
    });
    void client.start();
    await flush();
    sockets[0].onmessage?.({ data: relayMessage('bad') });
    await flush();
    expect(warn).toHaveBeenCalledWith('Failed to handle delivery bad: boom');
    client.stop();
  });

  it('does not connect if stopped while signing, and stop is idempotent', async () => {
    let release: (url: string) => void = () => {};
    const { client, sockets } = setup({
      connectUrl: () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    });
    const done = client.start();
    client.stop();
    client.stop();
    release('wss://relay/late');
    await flush();
    expect(sockets).toHaveLength(0);
    await expect(done).resolves.toBeUndefined();
  });

  it('does not reconnect after stop', async () => {
    const { client, sockets } = setup({ initialBackoffMs: 10 });
    void client.start();
    await flush();
    client.stop();
    sockets[0].onclose?.({ code: 1000 });
    jest.advanceTimersByTime(1000);
    await flush();
    expect(sockets).toHaveLength(1);
  });

  it('uses the global WebSocket by default', async () => {
    const original = globalThis.WebSocket;
    const created: string[] = [];
    globalThis.WebSocket = jest.fn((url: string) => {
      created.push(url);
      return new FakeSocket(url);
    }) as unknown as typeof WebSocket;
    try {
      const client = new RelayClient({ connectUrl: async () => 'wss://x/y', onMessage: () => {} });
      void client.start();
      await flush();
      expect(created).toEqual(['wss://x/y']);
      client.stop();
    } finally {
      globalThis.WebSocket = original;
    }
  });
});

describe('parseRelayMessage', () => {
  it('accepts relay messages only', () => {
    expect(parseRelayMessage(relayMessage('a'))?.deliveryId).toBe('a');
    expect(parseRelayMessage('{"type":"other"}')).toBeNull();
    expect(parseRelayMessage('not json')).toBeNull();
  });
});

describe('parseRelayUrl', () => {
  it('reads the region from an API Gateway host', () => {
    const { url, region } = parseRelayUrl('wss://abc123.execute-api.eu-west-2.amazonaws.com/prod');
    expect(region).toBe('eu-west-2');
    expect(url.pathname).toBe('/prod');
  });

  it.each([
    ['not a url', /not a valid URL/],
    ['https://abc.execute-api.eu-west-2.amazonaws.com/prod', /wss:\/\//],
    ['wss://relay.example.com/prod', /API Gateway WebSocket endpoint/],
  ])('rejects %s', (input, message) => {
    expect(() => parseRelayUrl(input)).toThrow(message);
  });
});

describe('presignRelayUrl', () => {
  const credentials = {
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'secret',
    sessionToken: 'tok',
  };

  it('produces a SigV4 query-signed wss URL for execute-api', async () => {
    const signed = new URL(
      await presignRelayUrl('wss://abc123.execute-api.eu-west-2.amazonaws.com/prod', {
        credentials,
        signingDate: new Date('2026-12-04T12:00:00Z'),
      })
    );
    expect(signed.protocol).toBe('wss:');
    expect(signed.host).toBe('abc123.execute-api.eu-west-2.amazonaws.com');
    expect(signed.pathname).toBe('/prod');
    const params = Object.fromEntries(signed.searchParams);
    expect(params).toMatchObject({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': 'AKIDEXAMPLE/20261204/eu-west-2/execute-api/aws4_request',
      'X-Amz-Date': '20261204T120000Z',
      'X-Amz-Expires': '60',
      'X-Amz-SignedHeaders': 'host',
      'X-Amz-Security-Token': 'tok',
    });
    expect(params['X-Amz-Signature']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps existing query parameters and is deterministic', async () => {
    const options = { credentials, signingDate: new Date('2026-12-04T12:00:00Z') };
    const url = 'wss://abc123.execute-api.eu-west-2.amazonaws.com/prod?client=cli';
    const first = await presignRelayUrl(url, options);
    expect(new URL(first).searchParams.get('client')).toBe('cli');
    expect(await presignRelayUrl(url, options)).toBe(first);
  });

  it('uses the default credential provider chain when none are given', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { AWS_ACCESS_KEY_ID: 'AKIDENV', AWS_SECRET_ACCESS_KEY: 'x' });
    try {
      const signed = await presignRelayUrl('wss://abc.execute-api.us-east-1.amazonaws.com/s');
      expect(new URL(signed).searchParams.get('X-Amz-Credential')).toMatch(/^AKIDENV\//);
    } finally {
      process.env = saved;
    }
  });
});
