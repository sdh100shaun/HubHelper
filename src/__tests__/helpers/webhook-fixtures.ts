import { readFileSync } from 'node:fs';
import path from 'node:path';
import { signWebhookBody } from '../../services/webhooks/signature.js';
import type { WebhookRequest } from '../../services/webhooks/types.js';

export const TEST_WEBHOOK_SECRET = 'test-webhook-secret';

const FIXTURE_DIR = path.resolve(__dirname, '../fixtures/webhooks');
const ROUTING_FIXTURE_DIR = path.resolve(__dirname, '../fixtures/routing');

/** Raw JSON of a recorded webhook payload, exactly as GitHub would send it. */
export function loadWebhookFixture(name: string): string {
  return readFileSync(path.join(FIXTURE_DIR, `${name}.json`), 'utf8');
}

/** A valid alert-routing YAML file; invalid inputs stay inline in their tests. */
export function loadRoutingFixture(name: string): string {
  return readFileSync(path.join(ROUTING_FIXTURE_DIR, `${name}.yaml`), 'utf8');
}

/** A signed webhook request for a fixture, as the receiver would see it. */
export function signedRequest(
  event: string,
  fixture: string,
  deliveryId = `delivery-${fixture}`,
  secret = TEST_WEBHOOK_SECRET
): WebhookRequest {
  const rawBody = loadWebhookFixture(fixture);
  return {
    headers: {
      'X-GitHub-Event': event,
      'X-GitHub-Delivery': deliveryId,
      'X-Hub-Signature-256': signWebhookBody(secret, rawBody),
      'Content-Type': 'application/json',
    },
    rawBody,
  };
}
