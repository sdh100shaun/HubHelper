import { describe, expect, it } from '@jest/globals';
import {
  API_GATEWAY_IDLE_TIMEOUT_MS,
  API_GATEWAY_MAX_CONNECTION_SECONDS,
  DELIVERY_LEDGER_TTL_SECONDS,
  GITHUB_DELIVERY_TIMEOUT_MS,
  GITHUB_REDELIVERY_WINDOW_SECONDS,
  HOSTED_NOTIFIER_BUDGET_MS,
  HOSTED_NOTIFIER_HTTP_TIMEOUT_MS,
  HOSTED_OWNER_LOOKUP_TIMEOUT_MS,
  HOSTED_PROCESSING_HEADROOM_MS,
  HOSTED_VERDICT_TIMEOUT_MS,
  NOTIFIER_HTTP_TIMEOUT_MS,
  NOTIFIER_RETRY_BUDGET_MS,
  RELAY_CONNECTION_TTL_SECONDS,
  RELAY_HEARTBEAT_MS,
  RELAY_INITIAL_BACKOFF_MS,
  RELAY_MAX_BACKOFF_MS,
} from '../services/webhooks/defaults.js';

// These relationships keep the defaults inside platform limits. If a change
// breaks one, adjust the related values rather than the test.
describe('webhook defaults', () => {
  it('keeps hosted processing inside GitHub’s delivery timeout', () => {
    expect(
      HOSTED_PROCESSING_HEADROOM_MS + HOSTED_VERDICT_TIMEOUT_MS + HOSTED_NOTIFIER_BUDGET_MS
    ).toBeLessThanOrEqual(GITHUB_DELIVERY_TIMEOUT_MS);
  });

  it('keeps the owner lookup inside the processing headroom', () => {
    expect(HOSTED_OWNER_LOOKUP_TIMEOUT_MS).toBeLessThan(HOSTED_PROCESSING_HEADROOM_MS);
  });

  it('lets at least one hosted notifier request fit in the notifier budget', () => {
    expect(HOSTED_NOTIFIER_BUDGET_MS).toBeGreaterThan(0);
    expect(HOSTED_NOTIFIER_HTTP_TIMEOUT_MS).toBeLessThanOrEqual(HOSTED_NOTIFIER_BUDGET_MS);
  });

  it('lets a CLI notifier request fit in its retry budget', () => {
    expect(NOTIFIER_HTTP_TIMEOUT_MS).toBeLessThanOrEqual(NOTIFIER_RETRY_BUDGET_MS);
  });

  it('sends heartbeats before API Gateway drops an idle connection', () => {
    expect(RELAY_HEARTBEAT_MS).toBeLessThan(API_GATEWAY_IDLE_TIMEOUT_MS);
  });

  it('keeps connection records longer than a connection can live', () => {
    expect(RELAY_CONNECTION_TTL_SECONDS).toBeGreaterThan(API_GATEWAY_MAX_CONNECTION_SECONDS);
  });

  it('remembers handled deliveries for as long as GitHub allows redelivery', () => {
    expect(DELIVERY_LEDGER_TTL_SECONDS).toBeGreaterThan(GITHUB_REDELIVERY_WINDOW_SECONDS);
  });

  it('backs off from a short delay to a longer cap', () => {
    expect(RELAY_INITIAL_BACKOFF_MS).toBeLessThan(RELAY_MAX_BACKOFF_MS);
  });
});
