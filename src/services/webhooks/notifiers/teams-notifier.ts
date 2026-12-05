import { describeVerdict } from '../alert-builder.js';
import type { ComplianceVerdict, ProtectionAlert } from '../types.js';
import { type FetchLike, postJson } from './http.js';
import type { AlertNotifier } from './types.js';

const VERDICT_COLOURS: Record<ComplianceVerdict['status'], string> = {
  compliant: 'Good',
  'non-compliant': 'Attention',
  'not-assessed': 'Default',
};

/**
 * Build the message a Teams Workflows webhook expects: an Adaptive Card wrapped
 * in a message envelope, as the "post when a webhook request is received"
 * template reads it.
 */
export function buildTeamsMessage(alert: ProtectionAlert): Record<string, unknown> {
  const actions = [
    alert.links.setting
      ? { type: 'Action.OpenUrl', title: 'View setting', url: alert.links.setting }
      : undefined,
    { type: 'Action.OpenUrl', title: 'Audit log', url: alert.links.auditLog },
  ].filter(Boolean);

  const facts = [
    { title: 'Organisation', value: alert.organisation },
    { title: 'Repository', value: alert.repository ?? '(organisation-wide)' },
    { title: 'Change', value: `${alert.targetLabel} ${alert.action}` },
    { title: 'Changed by', value: `${alert.actor} (${alert.actorRole})` },
    { title: 'When', value: alert.occurredAt },
    { title: 'Severity', value: alert.severity },
    ...(alert.changedFields.length > 0
      ? [{ title: 'Changed fields', value: alert.changedFields.join(', ') }]
      : []),
  ];

  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            {
              type: 'TextBlock',
              text: alert.title,
              weight: 'Bolder',
              size: 'Medium',
              wrap: true,
              color: alert.severity === 'high' ? 'Attention' : 'Warning',
            },
            { type: 'TextBlock', text: alert.summary, wrap: true },
            ...(alert.compliance
              ? [
                  {
                    type: 'TextBlock',
                    text: describeVerdict(alert.compliance),
                    wrap: true,
                    weight: 'Bolder',
                    color: VERDICT_COLOURS[alert.compliance.status],
                  },
                ]
              : []),
            { type: 'FactSet', facts },
          ],
          actions,
        },
      },
    ],
  };
}

/** Posts alerts to a Microsoft Teams Workflows webhook. */
export class TeamsNotifier implements AlertNotifier {
  readonly channel = 'teams' as const;

  constructor(
    readonly destination: string,
    private readonly webhookUrl: string,
    private readonly fetchImpl?: FetchLike,
    private readonly timeoutMs?: number
  ) {
    if (!webhookUrl.startsWith('https://')) {
      throw new Error(`Teams destination "${destination}" must use an https:// Workflows URL`);
    }
  }

  send(alert: ProtectionAlert): Promise<void> {
    return postJson(
      'Teams',
      this.webhookUrl,
      buildTeamsMessage(alert),
      this.fetchImpl,
      this.timeoutMs
    );
  }
}
