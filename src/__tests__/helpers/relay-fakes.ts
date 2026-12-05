import type { WebSocketLike } from '../../services/webhooks/relay-client.js';
import type { RelayMessage } from '../../services/webhooks/relay-protocol.js';
import { loadWebhookFixture } from './webhook-fixtures.js';

/** An in-memory WebSocket that records what was sent and whether it was closed. */
export class FakeSocket implements WebSocketLike {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  sent: string[] = [];
  closed = false;
  constructor(readonly url = 'wss://relay.test') {}
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

/** A relay message with an empty body, serialised as the relay sends it. */
export function relayMessageJson(deliveryId: string, event = 'repository_ruleset'): string {
  return JSON.stringify({ type: 'webhook', deliveryId, event, body: '{}' });
}

/** A relay message carrying a webhook fixture as its body. */
export function relayFixtureMessage(
  event: string,
  fixture: string,
  deliveryId = fixture
): RelayMessage {
  return { type: 'webhook', deliveryId, event, body: loadWebhookFixture(fixture) };
}
