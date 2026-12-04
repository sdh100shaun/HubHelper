import type {
  AlertSeverity,
  ComplianceVerdict,
  ProtectionAlert,
  ProtectionChange,
  ProtectionTarget,
  SenderRole,
} from './types.js';

const GITHUB_URL = 'https://github.com';

/** Actions that remove protection outright rank above ones that alter it. */
const HIGH_SEVERITY_ACTIONS = new Set(['deleted', 'disabled']);

const ROLE_LABELS: Record<SenderRole, string> = {
  owner: 'organisation owner',
  member: 'organisation member',
  'non-member': 'not an organisation member',
  bot: 'bot or app',
  unknown: 'role unknown',
};

/** Build the channel-neutral alert for a change. */
export function buildProtectionAlert(change: ProtectionChange, role: SenderRole): ProtectionAlert {
  const severity: AlertSeverity = HIGH_SEVERITY_ACTIONS.has(change.action) ? 'high' : 'medium';
  const targetLabel = describeTarget(change.target);
  const where = change.repository ?? `organisation ${change.organisation}`;
  const verb = describeAction(change);

  return {
    id: change.deliveryId,
    severity,
    title: `${capitalise(targetLabel)} ${verb} in ${where}`,
    summary: `@${change.sender.login} (${ROLE_LABELS[role]}) ${verb} ${targetLabel} in ${where}.`,
    organisation: change.organisation,
    repository: change.repository,
    targetLabel,
    action: change.action,
    actor: change.sender.login,
    actorRole: role,
    occurredAt: change.occurredAt,
    changedFields: change.changedFields,
    links: {
      setting: settingUrl(change),
      auditLog: auditLogUrl(change.organisation, change.sender.login),
    },
  };
}

export function describeRole(role: SenderRole): string {
  return ROLE_LABELS[role];
}

function describeTarget(target: ProtectionTarget): string {
  switch (target.kind) {
    case 'branch-protection-rule':
      return `branch protection rule "${target.name}"`;
    case 'ruleset':
      return `${target.scope === 'organization' ? 'organisation' : 'repository'} ruleset "${target.name}"`;
    case 'branch-protection-configuration':
      return 'branch protection';
  }
}

function describeAction(change: ProtectionChange): string {
  if (change.action === 'edited' && change.changedFields.length > 0) {
    return `edited (${change.changedFields.join(', ')})`;
  }
  return change.action;
}

function settingUrl(change: ProtectionChange): string | undefined {
  const repoUrl =
    change.repositoryUrl ?? (change.repository ? `${GITHUB_URL}/${change.repository}` : undefined);
  const { target } = change;

  if (target.kind === 'ruleset') {
    if (target.htmlUrl) return target.htmlUrl;
    if (target.scope === 'organization') {
      return `${GITHUB_URL}/organizations/${encodeURIComponent(change.organisation)}/settings/rules/${target.id}`;
    }
    return repoUrl ? `${repoUrl}/rules/${target.id}` : undefined;
  }
  return repoUrl ? `${repoUrl}/settings/branches` : undefined;
}

function auditLogUrl(org: string, actor: string): string {
  const query = encodeURIComponent(`actor:${actor}`);
  return `${GITHUB_URL}/organizations/${encodeURIComponent(org)}/settings/audit-log?q=${query}`;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A one-line description of a verdict for any channel. */
export function describeVerdict(verdict: ComplianceVerdict): string {
  switch (verdict.status) {
    case 'compliant':
      return 'Compliant: the repository still meets policy';
    case 'non-compliant':
      return `Non-compliant: ${verdict.findings.map((f) => `${f.controlId} ${f.description}`).join('; ')}`;
    case 'not-assessed':
      return `Not assessed: ${verdict.reason ?? 'no reason given'}`;
  }
}
