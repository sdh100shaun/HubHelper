import { describe, expect, it, jest } from '@jest/globals';
import { WebhookEventHandler } from '../services/webhooks/event-handler.js';
import { type MembershipRole, OwnerLookup } from '../services/webhooks/owner-lookup.js';
import type { WebhookLogger } from '../services/webhooks/types.js';
import {
  loadWebhookFixture,
  signedRequest,
  TEST_WEBHOOK_SECRET,
} from './helpers/webhook-fixtures.js';

function lookupWith(roles: Record<string, MembershipRole>) {
  const getRole = jest.fn(
    async (_org: string, login: string, _installationId?: number) => roles[login] ?? null
  );
  return { lookup: new OwnerLookup({ getRole }), getRole };
}

function handlerWith(
  roles: Record<string, MembershipRole> = { 'owner-user': 'admin', 'member-user': 'member' },
  extra: Partial<ConstructorParameters<typeof WebhookEventHandler>[0]> = {}
) {
  const { lookup, getRole } = lookupWith(roles);
  const logger: WebhookLogger = { info: jest.fn(), warn: jest.fn() };
  const handler = new WebhookEventHandler({
    ownerLookup: lookup,
    secret: TEST_WEBHOOK_SECRET,
    logger,
    ...extra,
  });
  return { handler, getRole, logger };
}

describe('WebhookEventHandler', () => {
  it('requires a secret unless the source is trusted', () => {
    const { lookup } = lookupWith({});
    expect(() => new WebhookEventHandler({ ownerLookup: lookup })).toThrow(/GITHUB_WEBHOOK_SECRET/);
    expect(
      () => new WebhookEventHandler({ ownerLookup: lookup, trustedSource: true })
    ).not.toThrow();
  });

  it('alerts when an owner deletes a branch protection rule', async () => {
    const { handler, getRole } = handlerWith();
    const outcome = await handler.handle(
      signedRequest('branch_protection_rule', 'branch-protection-rule-deleted')
    );
    expect(outcome.status).toBe('alert');
    if (outcome.status !== 'alert') return;
    expect(outcome.role).toBe('owner');
    expect(outcome.alert.severity).toBe('high');
    expect(outcome.alert.id).toBe('delivery-branch-protection-rule-deleted');
    expect(getRole).toHaveBeenCalledWith('example-org', 'owner-user', 400000001);
  });

  it('logs changes by members without alerting', async () => {
    const { handler, logger } = handlerWith();
    const outcome = await handler.handle(
      signedRequest('branch_protection_rule', 'branch-protection-rule-edited')
    );
    expect(outcome).toMatchObject({ status: 'logged', role: 'member' });
    expect(logger.info).toHaveBeenCalledWith(
      'Logged branch_protection_rule.edited in example-org/api by member-user (member)'
    );
  });

  it('logs bot changes without a membership lookup', async () => {
    const { handler, getRole } = handlerWith();
    const outcome = await handler.handle(
      signedRequest('repository_ruleset', 'repository-ruleset-repo-created')
    );
    expect(outcome).toMatchObject({ status: 'logged', role: 'bot' });
    expect(getRole).not.toHaveBeenCalled();
  });

  it('alerts on every sender when alertOn is all', async () => {
    const { handler } = handlerWith(undefined, { alertOn: 'all' });
    const outcome = await handler.handle(
      signedRequest('branch_protection_rule', 'branch-protection-rule-edited')
    );
    expect(outcome.status).toBe('alert');
  });

  it('alerts when the role cannot be determined', async () => {
    const lookup = new OwnerLookup({
      getRole: async () => {
        throw new Error('rate limited');
      },
    });
    const handler = new WebhookEventHandler({ ownerLookup: lookup, secret: TEST_WEBHOOK_SECRET });
    const outcome = await handler.handle(
      signedRequest('branch_protection_configuration', 'branch-protection-configuration-disabled')
    );
    expect(outcome).toMatchObject({ status: 'alert', role: 'unknown' });
  });

  it('alerts on organisation ruleset changes by owners', async () => {
    const { handler } = handlerWith();
    const outcome = await handler.handle(
      signedRequest('repository_ruleset', 'repository-ruleset-org-edited')
    );
    expect(outcome.status === 'alert' && outcome.alert.title).toBe(
      'Organisation ruleset "Protect default branches" edited (enforcement) in organisation example-org'
    );
  });

  it('rejects a bad signature before reading the body', async () => {
    const { handler, getRole, logger } = handlerWith();
    const request = signedRequest(
      'branch_protection_rule',
      'branch-protection-rule-deleted',
      'd-bad',
      'wrong-secret'
    );
    await expect(handler.handle(request)).resolves.toEqual({
      status: 'rejected',
      reason: 'invalid signature',
    });
    expect(getRole).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('Rejected delivery d-bad: invalid signature');
  });

  it('rejects a body changed after signing', async () => {
    const { handler } = handlerWith();
    const request = signedRequest('branch_protection_rule', 'branch-protection-rule-deleted');
    request.rawBody = `${request.rawBody} `;
    await expect(handler.handle(request)).resolves.toMatchObject({ status: 'rejected' });
  });

  it('matches headers case-insensitively', async () => {
    const { handler } = handlerWith();
    const request = signedRequest('branch_protection_rule', 'branch-protection-rule-deleted');
    const lower = Object.fromEntries(
      Object.entries(request.headers).map(([key, value]) => [key.toLowerCase(), value])
    );
    const outcome = await handler.handle({ ...request, headers: lower });
    expect(outcome.status).toBe('alert');
  });

  it('rejects deliveries missing the event headers', async () => {
    const { handler } = handlerWith();
    const request = signedRequest('branch_protection_rule', 'branch-protection-rule-deleted');
    delete request.headers['X-GitHub-Event'];
    await expect(handler.handle(request)).resolves.toMatchObject({ status: 'rejected' });
  });

  it('acknowledges pings', async () => {
    const { handler } = handlerWith();
    const request = signedRequest('ping', 'branch-protection-rule-deleted');
    await expect(handler.handle(request)).resolves.toEqual({ status: 'ignored', reason: 'ping' });
  });

  it('ignores unmonitored events', async () => {
    const { handler } = handlerWith();
    const request = signedRequest('push', 'branch-protection-rule-deleted');
    await expect(handler.handle(request)).resolves.toMatchObject({ status: 'ignored' });
  });

  it('rejects a signed body that is not JSON', async () => {
    const { handler } = handlerWith(undefined, { trustedSource: true });
    const outcome = await handler.handle({
      headers: { 'x-github-event': 'branch_protection_rule', 'x-github-delivery': 'd' },
      rawBody: 'not json',
    });
    expect(outcome).toEqual({ status: 'rejected', reason: 'body is not valid JSON' });
  });

  it('skips signature checks for a trusted relay', async () => {
    const { lookup } = lookupWith({ 'owner-user': 'admin' });
    const handler = new WebhookEventHandler({ ownerLookup: lookup, trustedSource: true });
    const outcome = await handler.handle({
      headers: { 'x-github-event': 'branch_protection_rule', 'x-github-delivery': 'd-relay' },
      rawBody: Buffer.from(loadWebhookFixture('branch-protection-rule-deleted')),
    });
    expect(outcome.status).toBe('alert');
  });

  it('reports redeliveries as duplicates', async () => {
    const { handler, getRole } = handlerWith();
    const request = signedRequest(
      'branch_protection_rule',
      'branch-protection-rule-deleted',
      'same'
    );
    await handler.handle(request);
    await expect(handler.handle(request)).resolves.toEqual({
      status: 'duplicate',
      deliveryId: 'same',
    });
    expect(getRole).toHaveBeenCalledTimes(1);
  });

  it('treats a delivery another instance handled as a duplicate', async () => {
    const seen = jest.fn(async (id: string) => id === 'elsewhere');
    const { handler, getRole } = handlerWith(undefined, { ledger: { seen } });
    const result = await handler.handle(
      signedRequest('branch_protection_rule', 'branch-protection-rule-deleted', 'elsewhere')
    );
    expect(result).toEqual({ status: 'duplicate', deliveryId: 'elsewhere' });
    expect(seen).toHaveBeenCalledWith('elsewhere');
    expect(getRole).not.toHaveBeenCalled();
  });

  it('handles the delivery when the ledger cannot be read, and warns', async () => {
    const seen = jest.fn(async (): Promise<boolean> => {
      throw new Error('throttled');
    });
    const { handler, logger } = handlerWith(undefined, { ledger: { seen } });
    const result = await handler.handle(
      signedRequest('branch_protection_rule', 'branch-protection-rule-deleted', 'x')
    );
    expect(result.status).toBe('alert');
    expect(logger.warn).toHaveBeenCalledWith(
      'Could not check delivery x for duplicates: throttled'
    );
  });

  it('handles a forgotten delivery again', async () => {
    const { handler } = handlerWith();
    const request = signedRequest('branch_protection_rule', 'branch-protection-rule-deleted', 'f');
    await handler.handle(request);
    handler.forget('f');
    expect((await handler.handle(request)).status).toBe('alert');
  });

  it('forgets the oldest delivery once the window is full', async () => {
    const { handler } = handlerWith(undefined, { dedupeWindow: 1 });
    const first = signedRequest('branch_protection_rule', 'branch-protection-rule-deleted', 'a');
    const second = signedRequest('branch_protection_rule', 'branch-protection-rule-deleted', 'b');
    await handler.handle(first);
    await handler.handle(second);
    const again = await handler.handle(first);
    expect(again.status).toBe('alert');
  });
});
