import { describeVerdict } from '../alert-builder.js';
import type { ComplianceVerdict, ProtectionAlert } from '../types.js';
import { type FetchLike, postJson } from './http.js';
import type { AlertNotifier } from './types.js';

const SLACK_WEBHOOK_PREFIX = 'https://hooks.slack.com/';

const VERDICT_ICONS: Record<ComplianceVerdict['status'], string> = {
  compliant: ':white_check_mark:',
  'non-compliant': ':x:',
  'not-assessed': ':grey_question:',
};

/** Slack mrkdwn treats &, < and > as control characters. */
function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Build a Block Kit message for an alert. */
export function buildSlackMessage(alert: ProtectionAlert): Record<string, unknown> {
  const icon = alert.severity === 'high' ? ':rotating_light:' : ':warning:';
  const fields = [
    ['Organisation', alert.organisation],
    ['Repository', alert.repository ?? '(organisation-wide)'],
    ['Change', `${alert.targetLabel} ${alert.action}`],
    ['Changed by', `${alert.actor} (${alert.actorRole})`],
    ['When', alert.occurredAt],
    ['Severity', alert.severity],
  ].map(([label, value]) => ({ type: 'mrkdwn', text: `*${label}*\n${escapeMrkdwn(value)}` }));

  const links = [
    alert.links.setting ? `<${alert.links.setting}|View setting>` : undefined,
    `<${alert.links.auditLog}|Audit log>`,
  ].filter(Boolean);

  return {
    // The title holds user-controlled names, so it is escaped like the summary.
    text: `${icon} ${escapeMrkdwn(alert.title)}`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: alert.title.slice(0, 150), emoji: true },
      },
      { type: 'section', text: { type: 'mrkdwn', text: `${icon} ${escapeMrkdwn(alert.summary)}` } },
      { type: 'section', fields },
      ...(alert.compliance
        ? [
            {
              type: 'section',
              text: {
                type: 'mrkdwn',
                text: `${VERDICT_ICONS[alert.compliance.status]} *${escapeMrkdwn(describeVerdict(alert.compliance))}*`,
              },
            },
          ]
        : []),
      ...(alert.changedFields.length > 0
        ? [
            {
              type: 'context',
              elements: [
                {
                  type: 'mrkdwn',
                  text: `Changed fields: ${escapeMrkdwn(alert.changedFields.join(', '))}`,
                },
              ],
            },
          ]
        : []),
      { type: 'context', elements: [{ type: 'mrkdwn', text: links.join(' · ') }] },
    ],
  };
}

/** Posts alerts to a Slack incoming webhook. */
export class SlackNotifier implements AlertNotifier {
  readonly channel = 'slack' as const;

  constructor(
    readonly destination: string,
    private readonly webhookUrl: string,
    private readonly fetchImpl?: FetchLike,
    private readonly timeoutMs?: number
  ) {
    if (!webhookUrl.startsWith(SLACK_WEBHOOK_PREFIX)) {
      throw new Error(
        `Slack destination "${destination}" must use an incoming webhook URL (${SLACK_WEBHOOK_PREFIX}…)`
      );
    }
  }

  send(alert: ProtectionAlert): Promise<void> {
    return postJson(
      'Slack',
      this.webhookUrl,
      buildSlackMessage(alert),
      this.fetchImpl,
      this.timeoutMs
    );
  }
}
