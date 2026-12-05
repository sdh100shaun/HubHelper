import { describe, expect, it } from '@jest/globals';
import { buildProtectionAlert, describeRole } from '../services/webhooks/alert-builder.js';
import type { ProtectionChange } from '../services/webhooks/types.js';

const base: ProtectionChange = {
  deliveryId: 'd-1',
  event: 'branch_protection_rule',
  action: 'deleted',
  organisation: 'example-org',
  repository: 'example-org/api',
  repositoryUrl: 'https://github.com/example-org/api',
  target: { kind: 'branch-protection-rule', name: 'main', id: 1 },
  sender: { login: 'owner-user', type: 'User' },
  occurredAt: '2026-12-01T09:30:12.000Z',
  changedFields: [],
};

describe('buildProtectionAlert', () => {
  it('builds a high severity alert for a deleted rule', () => {
    expect(buildProtectionAlert(base, 'owner')).toEqual({
      id: 'd-1',
      severity: 'high',
      title: 'Branch protection rule "main" deleted in example-org/api',
      summary:
        '@owner-user (organisation owner) deleted branch protection rule "main" in example-org/api.',
      organisation: 'example-org',
      repository: 'example-org/api',
      targetLabel: 'branch protection rule "main"',
      action: 'deleted',
      actor: 'owner-user',
      actorRole: 'owner',
      occurredAt: '2026-12-01T09:30:12.000Z',
      changedFields: [],
      links: {
        setting: 'https://github.com/example-org/api/settings/branches',
        auditLog:
          'https://github.com/organizations/example-org/settings/audit-log?q=actor%3Aowner-user',
      },
    });
  });

  it('names the changed fields of an edit and rates it medium', () => {
    const alert = buildProtectionAlert(
      { ...base, action: 'edited', changedFields: ['admin_enforced'] },
      'member'
    );
    expect(alert.severity).toBe('medium');
    expect(alert.title).toBe(
      'Branch protection rule "main" edited (admin_enforced) in example-org/api'
    );
    expect(alert.summary).toContain('(organisation member)');
  });

  it('links an organisation ruleset without a repository', () => {
    const alert = buildProtectionAlert(
      {
        ...base,
        event: 'repository_ruleset',
        action: 'edited',
        repository: undefined,
        repositoryUrl: undefined,
        target: { kind: 'ruleset', name: 'Default', id: 9, scope: 'organization' },
      },
      'owner'
    );
    expect(alert.title).toBe('Organisation ruleset "Default" edited in organisation example-org');
    expect(alert.links.setting).toBe(
      'https://github.com/organizations/example-org/settings/rules/9'
    );
  });

  it('prefers the ruleset link from the payload', () => {
    const alert = buildProtectionAlert(
      {
        ...base,
        target: {
          kind: 'ruleset',
          name: 'R',
          id: 3,
          scope: 'repository',
          htmlUrl: 'https://github.com/example-org/api/rules/3?ref=x',
        },
      },
      'owner'
    );
    expect(alert.links.setting).toBe('https://github.com/example-org/api/rules/3?ref=x');
  });

  it('builds a repository ruleset link from the repository name', () => {
    const alert = buildProtectionAlert(
      {
        ...base,
        repositoryUrl: undefined,
        target: { kind: 'ruleset', name: 'R', id: 3, scope: 'repository' },
      },
      'owner'
    );
    expect(alert.title).toMatch(/^Repository ruleset "R"/);
    expect(alert.links.setting).toBe('https://github.com/example-org/api/rules/3');
  });

  it('describes protection being disabled', () => {
    const alert = buildProtectionAlert(
      {
        ...base,
        event: 'branch_protection_configuration',
        action: 'disabled',
        target: { kind: 'branch-protection-configuration' },
      },
      'unknown'
    );
    expect(alert.severity).toBe('high');
    expect(alert.title).toBe('Branch protection disabled in example-org/api');
    expect(alert.summary).toContain('(role unknown)');
  });

  it('omits the setting link when there is no repository to link to', () => {
    const alert = buildProtectionAlert(
      { ...base, repository: undefined, repositoryUrl: undefined },
      'owner'
    );
    expect(alert.links.setting).toBeUndefined();
  });
});

describe('describeRole', () => {
  it('uses UK English labels', () => {
    expect(describeRole('owner')).toBe('organisation owner');
    expect(describeRole('bot')).toBe('bot or app');
    expect(describeRole('non-member')).toBe('not an organisation member');
  });
});
