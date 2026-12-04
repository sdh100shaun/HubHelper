import type { ProtectionAlert } from '../../services/webhooks/types.js';

export function sampleAlert(overrides: Partial<ProtectionAlert> = {}): ProtectionAlert {
  return {
    id: 'delivery-1',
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
    ...overrides,
  };
}
