import { describe, expect, it } from '@jest/globals';
import { parseProtectionEvent } from '../services/webhooks/event-parser.js';
import { isMonitoredEvent } from '../services/webhooks/types.js';
import { loadWebhookFixture } from './helpers/webhook-fixtures.js';

const RECEIVED_AT = new Date('2026-12-04T12:00:00Z');

function parseFixture(event: string, fixture: string) {
  return parseProtectionEvent(event, 'd-1', JSON.parse(loadWebhookFixture(fixture)), RECEIVED_AT);
}

describe('parseProtectionEvent', () => {
  it('normalises a deleted branch protection rule', () => {
    const result = parseFixture('branch_protection_rule', 'branch-protection-rule-deleted');
    expect(result).toEqual({
      ok: true,
      change: {
        deliveryId: 'd-1',
        event: 'branch_protection_rule',
        action: 'deleted',
        organisation: 'example-org',
        repository: 'example-org/api',
        repositoryUrl: 'https://github.com/example-org/api',
        target: { kind: 'branch-protection-rule', name: 'main', id: 21796960 },
        sender: {
          login: 'owner-user',
          type: 'User',
          htmlUrl: 'https://github.com/owner-user',
        },
        installationId: 400000001,
        occurredAt: '2026-12-01T09:30:12.000Z',
        changedFields: [],
      },
    });
  });

  it('lists the changed fields of an edit in sorted order', () => {
    const result = parseFixture('branch_protection_rule', 'branch-protection-rule-edited');
    expect(result.ok && result.change.changedFields).toEqual([
      'admin_enforced',
      'required_approving_review_count',
    ]);
  });

  it('treats a ruleset without a repository as organisation scoped', () => {
    const result = parseFixture('repository_ruleset', 'repository-ruleset-org-edited');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.change.repository).toBeUndefined();
    expect(result.change.target).toEqual({
      kind: 'ruleset',
      name: 'Protect default branches',
      id: 4242,
      scope: 'organization',
      enforcement: 'evaluate',
      htmlUrl: 'https://github.com/organizations/example-org/settings/rules/4242',
    });
  });

  it('treats a repository ruleset as repository scoped', () => {
    const result = parseFixture('repository_ruleset', 'repository-ruleset-repo-created');
    expect(result.ok && result.change.target).toMatchObject({
      kind: 'ruleset',
      scope: 'repository',
    });
    expect(result.ok && result.change.sender.type).toBe('Bot');
  });

  it('normalises branch protection being disabled for a repository', () => {
    const result = parseFixture(
      'branch_protection_configuration',
      'branch-protection-configuration-disabled'
    );
    expect(result.ok && result.change).toMatchObject({
      action: 'disabled',
      organisation: 'second-org',
      repository: 'second-org/infra',
      target: { kind: 'branch-protection-configuration' },
      installationId: 400000002,
      // No timestamp in this payload: falls back to receipt time.
      occurredAt: RECEIVED_AT.toISOString(),
    });
  });

  it('ignores events that are not monitored', () => {
    expect(parseProtectionEvent('push', 'd', {})).toEqual({
      ok: false,
      reason: 'event "push" is not monitored',
    });
  });

  it('ignores repositories owned by a user rather than an organisation', () => {
    const payload = JSON.parse(loadWebhookFixture('branch-protection-rule-deleted'));
    delete payload.organization;
    const result = parseProtectionEvent('branch_protection_rule', 'd', payload);
    expect(result).toEqual({ ok: false, reason: 'event is not from an organisation' });
  });

  it('reports where a malformed payload failed', () => {
    const payload = JSON.parse(loadWebhookFixture('branch-protection-rule-deleted'));
    delete payload.rule.name;
    const result = parseProtectionEvent('branch_protection_rule', 'd', payload);
    expect(result).toEqual({
      ok: false,
      reason: 'malformed branch_protection_rule payload at "rule.name"',
    });
  });

  it('rejects a configuration event without a repository', () => {
    const payload = JSON.parse(loadWebhookFixture('branch-protection-configuration-disabled'));
    delete payload.repository;
    const result = parseProtectionEvent('branch_protection_configuration', 'd', payload);
    expect(result.ok).toBe(false);
  });

  it('falls back to receipt time when the timestamp is not a date', () => {
    const payload = JSON.parse(loadWebhookFixture('branch-protection-rule-deleted'));
    payload.rule.updated_at = 'yesterday';
    const result = parseProtectionEvent('branch_protection_rule', 'd', payload, RECEIVED_AT);
    expect(result.ok && result.change.occurredAt).toBe(RECEIVED_AT.toISOString());
  });

  it('rejects a payload that is not an object', () => {
    expect(parseProtectionEvent('repository_ruleset', 'd', null).ok).toBe(false);
  });
});

describe('isMonitoredEvent', () => {
  it('recognises the three protection events only', () => {
    expect(isMonitoredEvent('repository_ruleset')).toBe(true);
    expect(isMonitoredEvent('branch_protection_rule')).toBe(true);
    expect(isMonitoredEvent('branch_protection_configuration')).toBe(true);
    expect(isMonitoredEvent('pull_request')).toBe(false);
  });
});
